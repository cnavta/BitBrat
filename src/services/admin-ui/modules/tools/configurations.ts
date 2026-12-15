/**
 * Configuration resolution (Sprint 75, technical-architecture.md 4.2): turns `root`, `ns:<list>` or
 * `consumer:llm-bot` into the endpoints that configuration reads.
 *
 * `consumer:llm-bot` is "llm-bot as deployed": llm-bot's own `GET /_debug/mcp` lists the MCP servers it is connected
 * to, keyed by server name. A server named `tool-orchestrator` is the root endpoint and `tool-orchestrator:<ns>` is a
 * namespace endpoint (`NAMESPACE_SERVER_PREFIX`); other servers are not tool-orchestrator and are ignored.
 * An llm-bot that cannot be read gives `unavailable` on that configuration, never an error for the whole request.
 */
import { NAMESPACE_PATTERN, NAMESPACE_SERVER_PREFIX } from '../../../../common/mcp/namespace-endpoints';
import { formatConfigRef, namespaceEndpoint, parseConfigRef, ROOT_ENDPOINT, type ConfigRef } from '../../../../common/tool-discovery/references';
import type { ResolvedConfiguration } from '../../../../types/tool-workbench';

/** Per TA 4.2. */
export const CONSUMER_TIMEOUT_MS = 5000;
/** A `/_debug/mcp` body larger than this is not read. */
const MAX_BODY_CHARS = 1_000_000;
const ORCHESTRATOR_SERVER = NAMESPACE_SERVER_PREFIX.replace(/:$/, '');

export interface ConfigurationResolverOptions {
  /** `LLM_BOT_URL`. Fixed by configuration; no request value ever reaches it. */
  llmBotUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  logger?: { warn(event: string, fields?: Record<string, unknown>): void };
}

const EMPTY_NOTES = (): ResolvedConfiguration['notes'] => ({ rejected: [], collapsed: [], duplicates: [] });

export class ConfigurationResolver {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly options: ConfigurationResolverOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /** The two presets of the workbench, in display order. */
  async presets(): Promise<ResolvedConfiguration[]> {
    return Promise.all([this.resolve({ kind: 'root' }), this.resolve({ kind: 'consumer', id: 'llm-bot' })]);
  }

  /** Parses and resolves a reference as given in a query. Throws `ConfigurationRefError` for an invalid one. */
  async resolveRef(raw: string): Promise<ResolvedConfiguration> {
    const parsed = parseConfigRef(raw);
    if (!parsed.ok) throw new ConfigurationRefError(parsed.error);
    return this.resolve(parsed.value);
  }

  async resolve(ref: ConfigRef): Promise<ResolvedConfiguration> {
    const resolvedAt = new Date(this.now()).toISOString();
    switch (ref.kind) {
      case 'root':
        return { ref: 'root', label: 'Root', source: 'inline', endpoints: [ROOT_ENDPOINT], resolvedAt, notes: EMPTY_NOTES() };
      case 'namespaces': {
        const { namespaces, rejected, collapsed, duplicates } = ref.parsed;
        return {
          ref: formatConfigRef(ref),
          label: `Namespaces: ${namespaces.join(', ')}`,
          source: 'inline',
          endpoints: namespaces.map(namespaceEndpoint),
          resolvedAt,
          notes: { rejected, collapsed, duplicates },
        };
      }
      case 'consumer':
        return this.resolveConsumer(resolvedAt);
    }
  }

  private async resolveConsumer(resolvedAt: string): Promise<ResolvedConfiguration> {
    const base: ResolvedConfiguration = {
      ref: 'consumer:llm-bot',
      label: 'llm-bot as deployed',
      source: 'consumer',
      endpoints: [],
      resolvedAt,
      notes: EMPTY_NOTES(),
    };
    const servers = await this.readServers();
    if ('unavailable' in servers) return { ...base, unavailable: servers.unavailable };

    const connections: NonNullable<ResolvedConfiguration['consumer']>['connections'] = [];
    const endpoints: string[] = [];
    const notes = EMPTY_NOTES();
    for (const [serverName, stats] of Object.entries(servers.servers)) {
      let endpoint: string;
      if (serverName === ORCHESTRATOR_SERVER) {
        endpoint = ROOT_ENDPOINT;
      } else if (serverName.startsWith(NAMESPACE_SERVER_PREFIX)) {
        const path = serverName.slice(NAMESPACE_SERVER_PREFIX.length);
        if (!NAMESPACE_PATTERN.test(path)) {
          notes.rejected.push({ entry: serverName, reason: 'the server name does not carry a valid namespace' });
          continue;
        }
        endpoint = namespaceEndpoint(path);
      } else {
        continue; // not a tool-orchestrator connection
      }
      const status = typeof stats?.status === 'string' ? stats.status : 'unknown';
      connections.push({ serverName, endpoint, status });
      endpoints.push(endpoint); // server names are unique and the mapping is one-to-one, so no endpoint repeats
    }
    return {
      ...base,
      label: endpoints.length === 0 ? 'llm-bot as deployed (no tool-orchestrator connection)' : base.label,
      endpoints,
      notes,
      consumer: { id: 'llm-bot', connections },
    };
  }

  private async readServers(): Promise<{ servers: Record<string, { status?: unknown } | null> } | { unavailable: NonNullable<ResolvedConfiguration['unavailable']> }> {
    const unreachable = (message: string) => ({ unavailable: { code: 'consumer_unreachable' as const, message } });
    const invalid = (message: string) => ({ unavailable: { code: 'consumer_response_invalid' as const, message } });
    const url = `${this.options.llmBotUrl.trim().replace(/\/+$/, '')}/_debug/mcp`;

    let text: string;
    try {
      const response = await this.fetchImpl(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? CONSUMER_TIMEOUT_MS),
      });
      if (!response.ok) return unreachable(`llm-bot answered HTTP ${response.status}`);
      text = await response.text();
    } catch (err) {
      // The message of a network error names the host; keep it for the log, not for the response.
      this.options.logger?.warn('admin_ui.consumer_unreachable', { consumer: 'llm-bot', error: err instanceof Error ? err.name : 'error' });
      return unreachable('llm-bot could not be reached');
    }
    if (text.length > MAX_BODY_CHARS) return invalid('llm-bot answered with a body that is too large');
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return invalid('llm-bot did not answer with JSON');
    }
    const servers = (body as { servers?: unknown } | null)?.servers;
    if (servers === null || typeof servers !== 'object' || Array.isArray(servers)) {
      return invalid('llm-bot answered without a list of servers');
    }
    return { servers: servers as Record<string, { status?: unknown } | null> };
  }
}

/** A configuration reference that does not parse; the route turns it into `invalid_request`. */
export class ConfigurationRefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationRefError';
  }
}
