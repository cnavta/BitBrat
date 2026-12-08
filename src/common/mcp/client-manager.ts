import { Client, StreamableHTTPClientTransport, type FetchLike } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { McpBridge } from './bridge';
import { BitBratPrompt, BitBratResource, BitBratTool, IToolRegistry } from '../../types/tools';
import { Bit } from '../base-server';
import { McpStatsCollector } from './stats-collector';
import { McpServerConfig } from './types';
import { ProxyInvoker } from './proxy-invoker';
import { interpolateEnvArray, interpolateEnvRecord } from '../env-interpolation';

// ---------------------------------------------------------------------------------------------
// Sprint 72 (BL-006): external MCP servers (kind 'external'; planning/sprint-72-5vrcoa D3, D5, D8)
// ---------------------------------------------------------------------------------------------

/**
 * Network check run before EVERY connect to an external server (import, watcher reconnect, probe
 * reconnect). tool-orchestrator supplies the D3 policy (import-policy checkConnectTarget). Without a
 * guard, external servers are never connected (fail closed).
 */
export type ExternalConnectGuard = (url: string) => Promise<{ ok: true } | { ok: false; code?: string; message: string }>;

export type McpConnectErrorKind = 'connection' | 'timeout' | 'protocol' | 'url-not-allowed';

/** Classified failure of connectAndDiscover (and of external connects). */
export class McpConnectError extends Error {
  constructor(
    public readonly kind: McpConnectErrorKind,
    message: string,
    /** Policy error code when the guard rejected the target (e.g. URL_NOT_ALLOWED, CONNECTION_FAILED). */
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'McpConnectError';
  }
}

/** A tool as an external server lists it (unvalidated; the import policy validates per tool). */
export interface DiscoveredMcpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/**
 * fetch for external servers: follows no redirect. A 3xx answer is refused, because the redirect target
 * never passed the D3 address check (an allowlisted host could otherwise send the client to
 * 169.254.169.254 or a Bit).
 */
export function createNoRedirectFetch(base: FetchLike = (url, init) => fetch(url, init)): FetchLike {
  return async (url, init) => {
    const res = await base(url, { ...init, redirect: 'manual' });
    if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      throw new McpConnectError('url-not-allowed', `HTTP ${res.status} redirect refused: external MCP servers may not redirect`);
    }
    return res;
  };
}

/** Accepts any result; the SDK's own tools/list schema rejects the whole list for one bad tool schema. */
const LENIENT_RESULT_SCHEMA = {
  '~standard': { version: 1 as const, vendor: 'bitbrat-lenient', validate: (value: unknown) => ({ value }) },
};
const MAX_TOOL_LIST_PAGES = 20;

/**
 * tools/list without the SDK's strict result validation (Sprint 72, BL-005 finding): returns every
 * entry with a string name, following pagination. Per-tool validation is the import policy's job (D6).
 */
export async function listToolsLenient(client: Client, options?: { signal?: AbortSignal }): Promise<DiscoveredMcpTool[]> {
  const tools: DiscoveredMcpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_LIST_PAGES; page++) {
    const result = await client.request(
      { method: 'tools/list', params: cursor ? { cursor } : {} } as any,
      LENIENT_RESULT_SCHEMA as any,
      options as any,
    ) as { tools?: unknown; nextCursor?: unknown };
    if (!result || typeof result !== 'object' || !Array.isArray(result.tools)) {
      throw new McpConnectError('protocol', 'tools/list returned no tools array');
    }
    for (const t of result.tools as any[]) {
      if (t && typeof t === 'object' && typeof t.name === 'string') {
        tools.push({ name: t.name, description: typeof t.description === 'string' ? t.description : undefined, inputSchema: t.inputSchema });
      }
    }
    if (typeof result.nextCursor !== 'string' || result.nextCursor === '') break;
    cursor = result.nextCursor;
  }
  return tools;
}

const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);

/** Maps any connect/discover failure to an McpConnectError. */
export function classifyConnectError(err: unknown): McpConnectError {
  if (err instanceof McpConnectError) return err;
  const e = err as any;
  const message = e instanceof Error ? e.message : String(err);
  const causeCode = e?.cause?.code ?? e?.code;
  if (/time(d)? ?out/i.test(message) || causeCode === 'RequestTimeout') return new McpConnectError('timeout', message);
  if (CONNECTION_ERROR_CODES.has(String(causeCode)) || /fetch failed|ECONNREFUSED|ENOTFOUND|socket hang up/i.test(message)) {
    return new McpConnectError('connection', `${message}${e?.cause?.code ? ` (${e.cause.code})` : ''}`);
  }
  if (/\b(401|403|404|405|5\d\d)\b|HTTP|status|Unauthorized|Forbidden/i.test(message)) return new McpConnectError('connection', message);
  return new McpConnectError('protocol', message);
}

/** Sprint 73 (D8): the kinds of registry item a server can share with other servers. */
type OwnedKind = 'tool' | 'resource' | 'prompt';

export class McpClientManager {
  private clients: Map<string, Client> = new Map();
  private bridges: Map<string, McpBridge> = new Map();
  private serverTools: Map<string, string[]> = new Map();
  private serverResources: Map<string, string[]> = new Map();
  private serverPrompts: Map<string, string[]> = new Map();
  // Sprint 73 (D8): the translated item each server registered, by id (tool id, resource URI, prompt id).
  // serverTools/serverResources/serverPrompts above say WHICH servers list an id; these keep each
  // server's own copy, whose execute/read/get goes through that server's client. When one server drops
  // an id that another server still lists, the registry entry is re-pointed at a remaining owner's copy
  // instead of being removed. Overlap is normal for namespace connections to tool-orchestrator.
  private serverToolDefs: Map<string, Map<string, BitBratTool>> = new Map();
  private serverResourceDefs: Map<string, Map<string, BitBratResource>> = new Map();
  private serverPromptDefs: Map<string, Map<string, BitBratPrompt>> = new Map();
  private stats = new McpStatsCollector();
  private invoker: ProxyInvoker;
  private reconnectTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private reconnectAttempts: Map<string, number> = new Map();
  private serverConfigs: Map<string, McpServerConfig> = new Map();
  // Resolved connection signature captured at the last successful connect. Used to decide whether a
  // (re)invocation of connectServer must tear down and rebuild the transport. Because the signature is
  // computed over the *resolved* env/args, a rotated underlying ${VAR} value yields a new signature and
  // triggers exactly one reconnect, while benign Firestore metadata rewrites do not churn the connection.
  private connectedSignatures: Map<string, string> = new Map();
  // Debounce timers for notification-triggered re-discovery. When tool/resource/prompt list change
  // notifications arrive from tool-gateway, we debounce the re-discovery to avoid rapid successive
  // calls if multiple Bits register simultaneously. Key is server name, value is the pending timer.
  private notificationDebounceTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  // Sprint 72: D3 check before every connect to a kind 'external' server (unset = never connect them).
  private externalConnectGuard?: ExternalConnectGuard;

  constructor(
    private server: Bit,
    private registry: IToolRegistry
  ) {
    this.invoker = new ProxyInvoker({ logger: (this.server as any).getLogger() });
    // Lightweight monitor to re-attempt connections if not connected
    // In Jest/test environments, disable the monitor by default unless explicitly enabled via env
    const isJest = Boolean((global as any)?.jest || process.env.JEST_WORKER_ID);
    const rawMs = process.env.MCP_RECONNECT_MONITOR_MS;
    const monitorMs = Number(rawMs !== undefined ? rawMs : (isJest ? 0 : 5000));
    if (monitorMs > 0 && isFinite(monitorMs)) {
      const logger = (this.server as any).getLogger();
      const timer = setInterval(() => {
        try {
          for (const [name, cfg] of this.serverConfigs.entries()) {
            const st = this.stats.getServerStats(name)?.status;
            const hasClient = this.clients.has(name);
            if ((st !== 'connected' || !hasClient) && !this.reconnectTimers.has(name) && cfg.status !== 'inactive' && cfg.transport !== 'inactive') {
              logger.debug('mcp.client_manager.monitor_trigger', { name, status: st, hasClient });
              this.scheduleReconnect(name);
            }
          }
        } catch {}
      }, monitorMs);
      // Store as any to avoid NodeJS typings issues across environments
      (this as any)._monitorTimer = timer;
    }
  }

  getStats(): McpStatsCollector {
    return this.stats;
  }

  /** Sprint 72: configs of the servers this manager knows (connected or retrying). */
  getServerConfigs(): McpServerConfig[] {
    return Array.from(this.serverConfigs.values()).map((c) => ({ ...c }));
  }

  /** Sprint 72 (BL-006): installs the D3 network check for external servers. */
  setExternalConnectGuard(guard: ExternalConnectGuard): void {
    this.externalConnectGuard = guard;
  }

  /** Runs the external guard (fails closed when none is installed). */
  private async checkExternalTarget(config: McpServerConfig): Promise<{ ok: true } | { ok: false; code?: string; message: string }> {
    if (!config.url) return { ok: false, code: 'INVALID_REQUEST', message: 'external server has no url' };
    if (!this.externalConnectGuard) return { ok: false, code: 'URL_NOT_ALLOWED', message: 'no external connect guard installed' };
    try {
      return await this.externalConnectGuard(config.url);
    } catch (err) {
      return { ok: false, code: 'URL_NOT_ALLOWED', message: `external connect guard failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /**
   * Sprint 72 (BL-006, D8): connect to a server once, list its tools leniently, close the connection.
   * Resolves with the listed tools or rejects with an McpConnectError ('connection' | 'timeout' |
   * 'protocol' | 'url-not-allowed'). Bounded by `timeoutMs`. Touches no client/bridge/reconnect state,
   * so a first-time failure leaves no reconnect timer. Streamable HTTP ('sse') only.
   * External servers get the D3 guard first and the no-redirect fetch.
   */
  async connectAndDiscover(config: McpServerConfig, timeoutMs: number): Promise<DiscoveredMcpTool[]> {
    const logger = (this.server as any).getLogger();
    if (config.transport !== 'sse' || !config.url) {
      throw new McpConnectError('protocol', 'connectAndDiscover supports Streamable HTTP servers with a url only');
    }
    const external = config.kind === 'external';
    const client = new Client({ name: 'bitbrat-tool-orchestrator', version: '1.0.0' }, { capabilities: {} });
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = (async () => {
      if (external) {
        const verdict = await this.checkExternalTarget(config);
        if (!verdict.ok) throw new McpConnectError('url-not-allowed', verdict.message, verdict.code);
      }
      const resolved = this.resolveConfig(config);
      const transport = new StreamableHTTPClientTransport(new URL(config.url!), {
        requestInit: { headers: resolved.env, signal: abort.signal },
        ...(external && { fetch: createNoRedirectFetch() }),
      });
      await client.connect(transport);
      return listToolsLenient(client, { signal: abort.signal });
    })();
    work.catch(() => undefined); // the race below reports the failure
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new McpConnectError('timeout', `connect and discover timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
    } catch (err) {
      const classified = classifyConnectError(err);
      logger.warn('mcp.client_manager.connect_and_discover_failed', { name: config.name, kind: classified.kind, code: classified.code, error: classified.message });
      throw classified;
    } finally {
      if (timer) clearTimeout(timer);
      abort.abort();
      try { await client.close(); } catch { /* ignore */ }
    }
  }

  private scheduleReconnect(name: string) {
    const logger = (this.server as any).getLogger();
    const cfg = this.serverConfigs.get(name);
    if (!cfg) return;
    if (cfg.transport === 'inactive' || cfg.status === 'inactive') return;
    if (this.reconnectTimers.has(name)) return; // already scheduled

    const attempt = (this.reconnectAttempts.get(name) || 0) + 1;
    this.reconnectAttempts.set(name, attempt);

    const baseMs = Number(process.env.MCP_RECONNECT_BASE_MS || 1000);
    const maxMs = Number(process.env.MCP_RECONNECT_MAX_MS || 15000);
    const jitterFrac = Number(process.env.MCP_RECONNECT_JITTER || 0.2);

    let delay = Math.min(baseMs * Math.pow(2, attempt - 1), maxMs);
    const jitter = delay * jitterFrac * (Math.random() * 2 - 1);
    delay = Math.max(100, Math.floor(delay + jitter));

    logger.warn('mcp.client_manager.reconnect_scheduled', { name, attempt, delayMs: delay });

    const timer = setTimeout(async () => {
      try { this.reconnectTimers.delete(name); } catch {}
      await this.connectServer(cfg);
    }, delay);

    this.reconnectTimers.set(name, timer);
  }

  getInvoker(): ProxyInvoker {
    return this.invoker;
  }

  /**
   * Get MCP client for a specific server
   * @param serverName Server name/identifier
   * @returns MCP client instance or undefined if not connected
   */
  getClient(serverName: string): Client | undefined {
    return this.clients.get(serverName);
  }

  /**
   * Sprint 73: the tool ids a server listed at its last discovery or refresh, or undefined when it has
   * not listed tools (not connected, listing failed, or no tools capability). Returns a copy.
   */
  getServerToolIds(serverName: string): string[] | undefined {
    const ids = this.serverTools.get(serverName);
    return ids ? [...ids] : undefined;
  }

  /**
   * Build a stable signature from the connection-relevant fields of a config.
   * Volatile registry metadata (e.g. updatedAt, correlationId, discoverySource)
   * is intentionally excluded so that benign Firestore document rewrites do not
   * churn an otherwise-healthy connection.
   */
  /**
   * Sprint 73 (D8): `server` no longer serves `ids` (disconnect, or a refresh that dropped them). An id
   * that another server still lists stays registered and is re-pointed at that server's copy, so its
   * execute/read/get never goes through a closed client. Any other id is unregistered. Call this before
   * or after updating `server`'s own list; `server` itself is never considered an owner here.
   */
  private async releaseItems(kind: OwnedKind, server: string, ids: Iterable<string>): Promise<{ removed: number; kept: number }> {
    const owners = kind === 'tool' ? this.serverTools : kind === 'resource' ? this.serverResources : this.serverPrompts;
    const defs: Map<string, Map<string, BitBratTool | BitBratResource | BitBratPrompt>> =
      kind === 'tool' ? this.serverToolDefs : kind === 'resource' ? this.serverResourceDefs : this.serverPromptDefs;
    let others: Array<[string, Set<string>]> | undefined;
    let removed = 0;
    let kept = 0;
    for (const id of ids) {
      others ??= Array.from(owners.entries())
        .filter(([name]) => name !== server)
        .map(([name, list]) => [name, new Set(list)] as [string, Set<string>]);
      const owner = others.find(([, set]) => set.has(id))?.[0];
      if (!owner) {
        if (kind === 'tool') this.registry.unregisterTool(id);
        else if (kind === 'resource') this.registry.unregisterResource(id);
        else this.registry.unregisterPrompt(id);
        removed++;
        continue;
      }
      const def = defs.get(owner)?.get(id);
      if (def) {
        if (kind === 'tool') await this.registry.registerTool(def as BitBratTool);
        else if (kind === 'resource') await this.registry.registerResource(def as BitBratResource);
        else await this.registry.registerPrompt(def as BitBratPrompt);
      }
      kept++;
      (this.server as any).getLogger().debug('mcp.client_manager.shared_item_kept', { kind, id, releasedBy: server, owner, repointed: !!def });
    }
    return { removed, kept };
  }

  private connectionSignature(c: McpServerConfig): string {
    return JSON.stringify({
      transport: c.transport || 'stdio',
      url: c.url,
      command: c.command,
      args: c.args || [],
      env: c.env || {},
      requiredRoles: c.requiredRoles || [],
      // Sprint 72: undefined for Bits, so their signatures are unchanged.
      kind: c.kind,
      toolFilter: c.toolFilter,
      toolPrefix: c.toolPrefix,
      status: c.status,
      timeoutMs: c.timeoutMs,
      failureThreshold: c.failureThreshold,
      resetTimeoutMs: c.resetTimeoutMs,
    });
  }

  /**
   * Build a resolved view of a config by interpolating environment-variable references
   * (`${VAR}` / `${VAR:-default}`) in `env` values and `args` elements against the
   * tool-gateway's own process.env. The returned object is a shallow clone; the input
   * (and therefore the cached/persisted, safe-to-store form) is never mutated.
   *
   * Security: only the NAMES of referenced and unresolved variables are logged — never values.
   * Unresolved references (no value, no default) are substituted with an empty string and
   * surfaced via a single `mcp.config.env_ref.unresolved` warning.
   */
  private resolveConfig(config: McpServerConfig): McpServerConfig {
    const logger = (this.server as any).getLogger();
    const refsUsed = new Set<string>();
    const unresolved = new Set<string>();
    let env = config.env;
    let args = config.args;

    if (config.env && Object.keys(config.env).length > 0) {
      const r = interpolateEnvRecord(config.env, process.env);
      env = r.value;
      r.refsUsed.forEach((n) => refsUsed.add(n));
      r.unresolved.forEach((n) => unresolved.add(n));
    }
    if (config.args && config.args.length > 0) {
      const r = interpolateEnvArray(config.args, process.env);
      args = r.value;
      r.refsUsed.forEach((n) => refsUsed.add(n));
      r.unresolved.forEach((n) => unresolved.add(n));
    }

    if (refsUsed.size > 0) {
      logger.info('mcp.config.env_ref.resolved', {
        name: config.name,
        refsUsed: [...refsUsed],
        unresolved: [...unresolved],
      });
    }
    if (unresolved.size > 0) {
      logger.warn('mcp.config.env_ref.unresolved', {
        name: config.name,
        unresolved: [...unresolved],
      });
    }

    return { ...config, env, args };
  }

  async connectServer(config: McpServerConfig): Promise<void> {
    const logger = (this.server as any).getLogger();

    // Resolve ${VAR} references in env/args against process.env BEFORE computing the
    // connection signature so that a rotated underlying value triggers a reconnect
    // (idempotency vs. rotation decision: sign the RESOLVED env/args). The persisted/cached
    // McpServerConfig (serverConfigs) and the Firestore document keep the UNRESOLVED form.
    const resolved = this.resolveConfig(config);
    const signature = this.connectionSignature(resolved);

    // Idempotency guard: if we already have a healthy connection whose resolved
    // connection-relevant config is unchanged, do NOT tear it down and
    // reconnect. The RegistryWatcher invokes connectServer for every Firestore
    // snapshot change, including writes that only touch volatile metadata
    // (updatedAt, correlationId, etc.), which would otherwise churn every
    // live (SSE) connection on a tight loop. The signature excludes that volatile
    // metadata, and is computed over resolved env/args so secret rotation still reconnects.
    const isHealthy =
      this.clients.has(config.name) &&
      this.stats.getServerStats(config.name)?.status === 'connected';
    if (
      isHealthy &&
      this.connectedSignatures.get(config.name) === signature &&
      config.transport !== 'inactive' &&
      config.status !== 'inactive'
    ) {
      logger.trace?.('mcp.client_manager.skip_reconnect_unchanged', { name: config.name });
      // Refresh cached config so volatile metadata stays current.
      this.serverConfigs.set(config.name, { ...config });
      return;
    }

    // cache latest config for reconnects
    this.serverConfigs.set(config.name, { ...config });

    if (this.clients.has(config.name)) {
      logger.info('mcp.client_manager.restarting', { name: config.name });
      await this.disconnectServer(config.name);
      // disconnectServer clears the cached config; restore it so reconnect
      // scheduling and the connection monitor still know about this server.
      this.serverConfigs.set(config.name, { ...config });
    }

    logger.info('mcp.client_manager.connecting', { 
      name: config.name, 
      transport: config.transport || 'stdio',
      url: config.url,
      command: config.command 
    });

    const transportType = config.transport || 'stdio';
    this.stats.updateServerStatus(config.name, 'connecting', transportType);

    try {
      if (config.transport === 'inactive' || config.status === 'inactive') {
        // Clear any pending reconnects when explicitly inactive
        const t = this.reconnectTimers.get(config.name);
        if (t) { clearTimeout(t); this.reconnectTimers.delete(config.name); }
        this.reconnectAttempts.delete(config.name);
        logger.info('mcp.client_manager.skipping_inactive', { name: config.name });
        return;
      }

      const external = config.kind === 'external';
      if (external) {
        // Sprint 72 (D3): address check before EVERY connect. A denied target is not retried (no
        // reconnect loop); the watcher retries when the record changes.
        if (config.transport !== 'sse') {
          throw new McpConnectError('protocol', `external server ${config.name} must use Streamable HTTP`);
        }
        const verdict = await this.checkExternalTarget(config);
        if (!verdict.ok) throw new McpConnectError('url-not-allowed', verdict.message, verdict.code);
      }

      let transport;
      if (config.transport === 'sse') {
        if (!config.url) {
          throw new Error(`SSE transport requires a URL for server ${config.name}`);
        }

        // Sprint 27: Use StreamableHTTPClientTransport instead of deprecated SSEClientTransport
        // Sprint 28: MCP SDK 2.0 - Still using StreamableHTTPClientTransport (compatible API)
        // Sprint 72: external servers use a fetch that refuses redirects (D3).
        transport = new StreamableHTTPClientTransport(new URL(config.url), {
          requestInit: {
            headers: resolved.env
          },
          ...(external && { fetch: createNoRedirectFetch() }),
        });
      } else {
        if (!config.command) {
          throw new Error(`Stdio transport requires a command for server ${config.name}. Config: ${JSON.stringify(config)}`);
        }
        // Sprint 28: MCP SDK 2.0 - StdioClientTransport from @modelcontextprotocol/client/stdio
        transport = new StdioClientTransport({
          command: config.command,
          args: resolved.args || [],
          env: Object.fromEntries(
            Object.entries({ ...process.env, ...resolved.env })
              .filter(([_, v]) => v !== undefined)
          ) as Record<string, string>,
        });
      }

      // Sprint 28: MCP SDK 2.0 - Client constructor signature updated
      const client = new Client({
        name: 'bitbrat-llm-bot',
        version: '1.0.0',
      }, {
        capabilities: {},
      });

      await client.connect(transport);
      this.clients.set(config.name, client);
      // Record the resolved signature for this live connection so future connectServer
      // calls can distinguish benign metadata rewrites from real (incl. rotated) changes.
      this.connectedSignatures.set(config.name, signature);
      this.stats.updateServerStatus(config.name, 'connected');
      // Clear any scheduled reconnects/attempts upon successful connection
      const t = this.reconnectTimers.get(config.name);
      if (t) { clearTimeout(t); this.reconnectTimers.delete(config.name); }
      this.reconnectAttempts.delete(config.name);

      const bridge = new McpBridge(client, config.name, this.stats, this.invoker, {
        timeoutMs: config.timeoutMs,
        failureThreshold: config.failureThreshold,
        resetTimeoutMs: config.resetTimeoutMs
      });
      this.bridges.set(config.name, bridge);

      // Initial discovery
      await this.discoverTools(config.name, config.requiredRoles);
      // Sprint 72: only tools are imported from external servers (no resources, prompts or
      // list_changed refreshes: the imported set changes only through a re-import).
      if (!external) {
        await this.discoverResources(config.name, config.requiredRoles);
        await this.discoverPrompts(config.name, config.requiredRoles);

        // Set up notification handlers to refresh tools/resources/prompts when the server notifies us
        // of list changes (e.g., when tool-gateway discovers new Bits). This solves the startup race
        // condition where llm-bot connects before tool-gateway has discovered all Bits.
        this.setupNotificationHandlers(client, config.name, config.requiredRoles);
      }

      logger.info('mcp.client_manager.connected', { name: config.name });
    } catch (e) {
      this.stats.updateServerStatus(config.name, 'error');
      if (e instanceof McpConnectError && e.kind === 'url-not-allowed') {
        // Sprint 72: a denied or redirecting external target is a policy failure, not a transient one.
        // Forget the config so neither the backoff nor the monitor retries it.
        logger.error('mcp.client_manager.external_target_denied', { name: config.name, code: e.code, error: e.message });
        this.serverConfigs.delete(config.name);
        const pending = this.clients.get(config.name);
        if (pending) { try { await pending.close(); } catch { /* ignore */ } this.clients.delete(config.name); }
        this.bridges.delete(config.name);
        this.connectedSignatures.delete(config.name);
        return;
      }
      logger.error('mcp.client_manager.connect_error', { name: config.name, error: e });
      // Schedule reconnect for transient failures
      this.scheduleReconnect(config.name);
    }
  }

  async disconnectServer(name: string): Promise<void> {
    // Cancel any pending reconnects
    const t = this.reconnectTimers.get(name);
    if (t) { clearTimeout(t); this.reconnectTimers.delete(name); }
    this.reconnectAttempts.delete(name);
    this.serverConfigs.delete(name);
    this.connectedSignatures.delete(name);
    const logger = (this.server as any).getLogger();
    const client = this.clients.get(name);
    
    this.stats.updateServerStatus(name, 'disconnected');

    if (client) {
      try {
        await client.close();
      } catch (e) {
        // Ignore close errors
      }
      this.clients.delete(name);
    }
    this.bridges.delete(name);

    // Remove tools associated with this server
    const toolIds = this.serverTools.get(name) || [];
    logger.debug('mcp.client_manager.unregistering_tools', { name, count: toolIds.length, toolIds });

    // Sprint 27: TRACE logging for tool unregistration
    logger.trace?.('mcp.client_manager.unregister_tools.start', {
      server: name,
      toolCount: toolIds.length,
      toolIds,
      allServers: Array.from(this.serverTools.keys()),
      stack: new Error().stack?.split('\n').slice(2, 5).join(' | ')
    });

    // Sprint 73 (D8): a tool another server still serves stays registered (re-pointed at that server).
    const toolRelease = await this.releaseItems('tool', name, toolIds);
    this.serverTools.delete(name);
    this.serverToolDefs.delete(name);

    logger.trace?.('mcp.client_manager.unregister_tools.complete', {
      server: name,
      removed: toolRelease.removed,
      keptForOtherServers: toolRelease.kept,
      remainingServers: Array.from(this.serverTools.keys())
    });

    // Remove resources (Sprint 73, D8: shared ones stay, re-pointed at a remaining server)
    const resourceUris = this.serverResources.get(name) || [];
    await this.releaseItems('resource', name, resourceUris);
    this.serverResources.delete(name);
    this.serverResourceDefs.delete(name);

    // Remove prompts (Sprint 73, D8: shared ones stay, re-pointed at a remaining server)
    const promptIds = this.serverPrompts.get(name) || [];
    await this.releaseItems('prompt', name, promptIds);
    this.serverPrompts.delete(name);
    this.serverPromptDefs.delete(name);

    logger.info('mcp.client_manager.disconnected', { name });
  }

  async discoverTools(serverName: string, requiredRoles?: string[]): Promise<void> {
    const client = this.clients.get(serverName);
    const bridge = this.bridges.get(serverName);
    const logger = (this.server as any).getLogger();

    if (!client || !bridge) {
      // Sprint 27: CRITICAL - Log why discovery is skipped
      logger.error('mcp.client_manager.discover_tools.skipped', {
        server: serverName,
        hasClient: !!client,
        hasBridge: !!bridge,
        clientsSize: this.clients.size,
        bridgesSize: this.bridges.size,
        allClients: Array.from(this.clients.keys()),
        allBridges: Array.from(this.bridges.keys())
      });
      return;
    }

    // Sprint 27: TRACE logging for discovery start
    const existingTools = this.serverTools.get(serverName) || [];
    logger.trace?.('mcp.client_manager.discover_tools.start', {
      server: serverName,
      existingToolCount: existingTools.length,
      existingTools,
      allServers: Array.from(this.serverTools.keys()),
      stack: new Error().stack?.split('\n').slice(2, 5).join(' | ')
    });

    // Check capabilities if available
    const capabilities = (client as any).getServerCapabilities?.();
    if (capabilities && capabilities.tools === false) {
      logger.debug('mcp.client_manager.skipping_tools_discovery', { server: serverName, reason: 'Server does not declare tools capability' });
      return;
    }

    const toolIds: string[] = [];
    const toolDefs = new Map<string, BitBratTool>(); // Sprint 73 (D8)
    const start = Date.now();

    // Sprint 27: CRITICAL - Log before listTools call
    logger.error('mcp.client_manager.list_tools.calling', {
      server: serverName,
      hasClient: !!client,
      clientType: client.constructor?.name
    });

    // Sprint 72 (BL-006): external servers list leniently, apply toolFilter, and their tools carry the
    // server's requiredRoles and import info (the registry adapter writes the D5 identity).
    const cfg = this.serverConfigs.get(serverName);
    if (cfg?.kind === 'external') {
      try {
        const listed = await listToolsLenient(client);
        const wanted = cfg.toolFilter ? new Set(cfg.toolFilter) : undefined;
        const selected = wanted ? listed.filter((t) => wanted.has(t.name)) : listed;
        this.stats.recordDiscovery(serverName, selected.length, Date.now() - start);
        for (const tool of selected) {
          const translated = bridge.translateTool(tool as any, cfg.requiredRoles, { lastImport: cfg.lastImport });
          await this.registry.registerTool(translated);
          toolIds.push(translated.id);
          toolDefs.set(translated.id, translated);
        }
        this.serverTools.set(serverName, toolIds);
        this.serverToolDefs.set(serverName, toolDefs);
        this.stats.updateServerTools(serverName, toolIds);
        logger.info('mcp.client_manager.external_tools_discovered', {
          server: serverName, listed: listed.length, selected: selected.length, filtered: !!wanted,
        });
      } catch (e: any) {
        logger.error('mcp.client_manager.discovery_error', { name: serverName, type: 'tools', external: true, error: e?.message ?? e });
      }
      return;
    }

    try {
      const result = await client.listTools();
      const duration = Date.now() - start;

      // Sprint 27: CRITICAL - Log after listTools completes
      logger.error('mcp.client_manager.list_tools.completed', {
        server: serverName,
        toolCount: result.tools?.length || 0,
        duration
      });

      this.stats.recordDiscovery(serverName, result.tools.length, duration);

      logger.debug('mcp.client_manager.tools_discovered', {
        server: serverName,
        count: result.tools.length,
        toolNames: result.tools.map(t => t.name)
      });

      // Sprint 27: TRACE before registration loop
      logger.trace?.('mcp.client_manager.discover_tools.registering', {
        server: serverName,
        discoveredCount: result.tools.length,
        willRemoveExisting: existingTools.length > 0
      });

      // Sprint 66 FIX: Batch tool registration to prevent PostgreSQL pool exhaustion
      // Previously, all tools registered concurrently (no await), causing 500+ database
      // queries to fire simultaneously and exhaust connection pool.
      // Now registering in batches of 20 to balance speed with resource usage.
      const BATCH_SIZE = 20;
      for (let i = 0; i < result.tools.length; i += BATCH_SIZE) {
        const batch = result.tools.slice(i, i + BATCH_SIZE);
        await Promise.all(
          batch.map(async (tool) => {
            // Sprint 27: Don't copy server-level requiredRoles to individual tools
            // RBAC evaluator already checks server-level roles separately
            const translated = bridge.translateTool(tool);
            await this.registry.registerTool(translated);
            toolIds.push(translated.id);
            toolDefs.set(translated.id, translated);
            logger.debug('mcp.client_manager.tool_registered', { server: serverName, tool: tool.name });
          })
        );
      }
      this.serverTools.set(serverName, toolIds);
      this.serverToolDefs.set(serverName, toolDefs);
      this.stats.updateServerTools(serverName, toolIds);

      // Sprint 27: TRACE after registration complete
      logger.trace?.('mcp.client_manager.discover_tools.complete', {
        server: serverName,
        registeredCount: toolIds.length,
        allServers: Array.from(this.serverTools.keys()),
        totalToolsAcrossServers: Array.from(this.serverTools.values()).reduce((sum, tools) => sum + tools.length, 0)
      });
    } catch (e: any) {
      if (e?.code === -32601) {
        logger.info('mcp.client_manager.tools_not_supported', { name: serverName });
      } else {
        logger.error('mcp.client_manager.discovery_error', { name: serverName, type: 'tools', error: e });
      }
    }
  }

  /**
   * Sprint 72 (BL-013): re-list one connected server's tools and bring the registry in line: register
   * every listed tool, unregister tools this server no longer lists. On any listing failure nothing
   * changes (the previous tool list stays) and the result says why. Tools registered by the Bit itself
   * are never touched. Sprint 73 (D8): a dropped tool that another server still lists stays registered,
   * re-pointed at that server; `removed` counts the tools this server dropped from its own list.
   */
  async refreshTools(serverName: string): Promise<{ ok: boolean; total?: number; added?: number; removed?: number; error?: string }> {
    const logger = (this.server as any).getLogger();
    const client = this.clients.get(serverName);
    const bridge = this.bridges.get(serverName);
    if (!client || !bridge) return { ok: false, error: `${serverName} is not connected` };
    const cfg = this.serverConfigs.get(serverName);
    const external = cfg?.kind === 'external';
    let listed: Array<{ name: string; description?: string; inputSchema?: any }>;
    try {
      if (external) {
        const all = await listToolsLenient(client);
        const wanted = cfg?.toolFilter ? new Set(cfg.toolFilter) : undefined;
        listed = wanted ? all.filter((t) => wanted.has(t.name)) : all;
      } else {
        listed = (await client.listTools()).tools;
      }
    } catch (e: any) {
      if (e?.code === -32601 && !external) {
        // Sprint 73 (D9): the server has no tools capability (e.g. a namespace that matches no tools):
        // that is a successful listing of zero tools, consistent with discoverTools.
        logger.warn('mcp.client_manager.refresh_no_tools_capability', { server: serverName });
        listed = [];
      } else {
        logger.warn('mcp.client_manager.refresh_failed', { server: serverName, error: e?.message ?? String(e) });
        return { ok: false, error: e?.message ?? String(e) };
      }
    }
    const previous = new Set(this.serverTools.get(serverName) ?? []);
    const previousDefs = this.serverToolDefs.get(serverName);
    const ids: string[] = [];
    const defs = new Map<string, BitBratTool>();
    for (const tool of listed) {
      try {
        const translated = external
          ? bridge.translateTool(tool as any, cfg?.requiredRoles, { lastImport: cfg?.lastImport })
          : bridge.translateTool(tool as any);
        await this.registry.registerTool(translated);
        ids.push(translated.id);
        defs.set(translated.id, translated);
      } catch (e: any) {
        logger.warn('mcp.client_manager.refresh_register_failed', { server: serverName, tool: tool.name, error: e?.message ?? String(e) });
        // Keep a previously known tool rather than dropping it because one registration failed.
        const id = bridge.qualifyToolId(tool.name);
        if (previous.has(id)) {
          ids.push(id);
          const def = previousDefs?.get(id);
          if (def) defs.set(id, def);
        }
      }
    }
    const next = new Set(ids);
    const removed = [...previous].filter((id) => !next.has(id));
    this.serverTools.set(serverName, ids);
    this.serverToolDefs.set(serverName, defs);
    // Sprint 73 (D8): a dropped tool that another server still lists stays registered, re-pointed there.
    await this.releaseItems('tool', serverName, removed);
    this.stats.updateServerTools(serverName, ids);
    const result = { ok: true, total: ids.length, added: ids.filter((id) => !previous.has(id)).length, removed: removed.length };
    logger.info('mcp.client_manager.tools_refreshed', { server: serverName, ...result });
    return result;
  }

  async discoverResources(serverName: string, requiredRoles?: string[]): Promise<void> {
    const client = this.clients.get(serverName);
    const bridge = this.bridges.get(serverName);
    const logger = (this.server as any).getLogger();

    if (!client || !bridge) {
      // Sprint 27: CRITICAL - Log why discovery is skipped
      logger.error('mcp.client_manager.discover_resources.skipped', {
        server: serverName,
        hasClient: !!client,
        hasBridge: !!bridge
      });
      return;
    }

    // Check capabilities if available
    const capabilities = (client as any).getServerCapabilities?.();
    if (capabilities && capabilities.resources === false) {
      logger.debug('mcp.client_manager.skipping_resources_discovery', { server: serverName, reason: 'Server does not declare resources capability' });
      return;
    }

    const uris: string[] = [];
    const defs = new Map<string, BitBratResource>(); // Sprint 73 (D8)
    try {
      const result = await client.listResources();
      for (const resource of result.resources) {
        const translated = bridge.translateResource(resource, requiredRoles);
        this.registry.registerResource(translated);
        uris.push(translated.uri);
        defs.set(translated.uri, translated);
      }
      this.serverResources.set(serverName, uris);
      this.serverResourceDefs.set(serverName, defs);
    } catch (e: any) {
      if (e?.code === -32601) {
        logger.info('mcp.client_manager.resources_not_supported', { name: serverName });
      } else {
        logger.error('mcp.client_manager.discovery_error', { name: serverName, type: 'resources', error: e });
      }
    }
  }

  async discoverPrompts(serverName: string, requiredRoles?: string[]): Promise<void> {
    const client = this.clients.get(serverName);
    const bridge = this.bridges.get(serverName);
    const logger = (this.server as any).getLogger();

    if (!client || !bridge) {
      // Sprint 27: CRITICAL - Log why discovery is skipped
      logger.error('mcp.client_manager.discover_prompts.skipped', {
        server: serverName,
        hasClient: !!client,
        hasBridge: !!bridge
      });
      return;
    }

    // Check capabilities if available
    const capabilities = (client as any).getServerCapabilities?.();
    if (capabilities && capabilities.prompts === false) {
      logger.debug('mcp.client_manager.skipping_prompts_discovery', { server: serverName, reason: 'Server does not declare prompts capability' });
      return;
    }

    const ids: string[] = [];
    const defs = new Map<string, BitBratPrompt>(); // Sprint 73 (D8)
    try {
      const result = await client.listPrompts();
      for (const prompt of result.prompts) {
        const translated = bridge.translatePrompt(prompt, requiredRoles);
        this.registry.registerPrompt(translated);
        ids.push(translated.id);
        defs.set(translated.id, translated);
      }
      this.serverPrompts.set(serverName, ids);
      this.serverPromptDefs.set(serverName, defs);
    } catch (e: any) {
      if (e?.code === -32601) {
        logger.info('mcp.client_manager.prompts_not_supported', { name: serverName });
      } else {
        logger.error('mcp.client_manager.discovery_error', { name: serverName, type: 'prompts', error: e });
      }
    }
  }

  /**
   * Set up notification handlers on an MCP client to listen for tool/resource/prompt list changes.
   * When the server (e.g., tool-gateway) broadcasts a list change notification, we re-discover the
   * relevant items after a short debounce delay. This solves the startup race condition where clients
   * connect before the gateway has discovered all Bits, and also handles runtime tool additions.
   *
   * @param client - The MCP client to attach handlers to
   * @param serverName - Name of the server (for logging and lookup)
   * @param requiredRoles - RBAC roles required for discovered items
   */
  private setupNotificationHandlers(client: Client, serverName: string, requiredRoles?: string[]): void {
    const logger = (this.server as any).getLogger();

    // Debounce delay in milliseconds - configurable via environment variable
    const debounceMs = parseInt(process.env.MCP_NOTIFICATION_DEBOUNCE_MS || '500', 10);

    // Helper to schedule debounced re-discovery
    const scheduleRefresh = async (type: 'tools' | 'resources' | 'prompts') => {
      // Clear any pending timer for this server
      const existingTimer = this.notificationDebounceTimers.get(serverName);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }

      logger.info('mcp.client_manager.notification_received', {
        server: serverName,
        type,
        debounceMs
      });

      // Schedule debounced refresh
      const timer = setTimeout(async () => {
        this.notificationDebounceTimers.delete(serverName);
        logger.info('mcp.client_manager.notification_refresh', {
          server: serverName,
          type
        });

        try {
          // Re-discover all types (tools, resources, prompts) when any notification arrives
          // This is simpler than tracking each type separately and ensures consistency
          await this.discoverTools(serverName, requiredRoles);
          await this.discoverResources(serverName, requiredRoles);
          await this.discoverPrompts(serverName, requiredRoles);

          logger.info('mcp.client_manager.notification_refresh_complete', {
            server: serverName,
            toolCount: (this.serverTools.get(serverName) || []).length,
            resourceCount: (this.serverResources.get(serverName) || []).length,
            promptCount: (this.serverPrompts.get(serverName) || []).length
          });
        } catch (error: any) {
          logger.error('mcp.client_manager.notification_refresh_error', {
            server: serverName,
            error: error.message
          });
        }
      }, debounceMs);

      this.notificationDebounceTimers.set(serverName, timer);
    };

    // Register handlers for each notification type
    try {
      client.setNotificationHandler('notifications/tools/list_changed', async () => {
        await scheduleRefresh('tools');
      });

      client.setNotificationHandler('notifications/resources/list_changed', async () => {
        await scheduleRefresh('resources');
      });

      client.setNotificationHandler('notifications/prompts/list_changed', async () => {
        await scheduleRefresh('prompts');
      });

      logger.debug('mcp.client_manager.notification_handlers_registered', {
        server: serverName,
        types: ['tools', 'resources', 'prompts']
      });
    } catch (error: any) {
      logger.warn('mcp.client_manager.notification_handlers_failed', {
        server: serverName,
        error: error.message
      });
    }
  }

  async shutdown(): Promise<void> {
    // Stop monitor
    try {
      const t = (this as any)._monitorTimer as ReturnType<typeof setInterval> | undefined;
      if (t) clearInterval(t);
    } catch {}
    // Clear any scheduled reconnects
    for (const t of this.reconnectTimers.values()) { try { clearTimeout(t); } catch {} }
    this.reconnectTimers.clear();
    this.reconnectAttempts.clear();
    // Clear any pending notification debounce timers
    for (const t of this.notificationDebounceTimers.values()) { try { clearTimeout(t); } catch {} }
    this.notificationDebounceTimers.clear();
    for (const name of Array.from(this.clients.keys())) {
      await this.disconnectServer(name);
    }
  }
}
