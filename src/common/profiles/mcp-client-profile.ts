import type { Bit } from '../base-server';
import { BitProfile } from './types';
import { IToolRegistry } from '../../types/tools';
import { McpClientManager } from '../mcp/client-manager';
import { RegistryWatcher } from '../mcp/registry-watcher';
import { McpServerConfig } from '../mcp/types';
import { createMcpServerStore } from '../mcp/mcp-server-store';
import {
  TOOL_ORCHESTRATOR_NAMESPACES_ENV,
  isNamespaceListSet,
  namespaceEndpointUrl,
  namespaceServerName,
  orchestratorBase,
  parseNamespaceList,
} from '../mcp/namespace-endpoints';

/** Result of one tool-provider refresh (the McpClientManager.refreshTools shape). */
export type ToolRefreshResult = {
  ok: boolean;
  total?: number;
  added?: number;
  removed?: number;
  error?: string;
};

/**
 * Sprint 73 (D9): refresh result over several namespace providers. `ok` is true only when every provider
 * refreshed; `total`, `added` and `removed` count distinct tool ids across providers; `servers` holds
 * each provider's own result.
 */
export type AggregateToolRefreshResult = ToolRefreshResult & {
  servers?: Record<string, ToolRefreshResult>;
};

/**
 * The MCP-client capability attached to a Bit by {@link McpClientProfile}, exposed as `bit.mcpClient`.
 */
export interface McpClientCapability {
  /** The shared tool registry (used both by the manager to register discovered tools and by the loop). */
  readonly registry: IToolRegistry;
  /** The MCP client manager wiring discovered MCP servers' tools into the registry. */
  readonly manager: McpClientManager;
  /** Connect to the tool-gateway fabric (with retry) or, absent a gateway URL, watch the registry. */
  connect(): Promise<void>;
  /** Tear down the registry watcher and client manager. */
  shutdown(): Promise<void>;
  /**
   * Sprint 72 (BL-013): re-list the tool provider's tools (tool-orchestrator or tool-gateway) so tools
   * imported or removed since connect become visible without a restart. Keeps the previous list on failure.
   * Sprint 73 (D9): with namespace connections, refreshes every namespace provider in parallel and adds
   * per-server results; a provider that fails keeps its previous list while the others update.
   */
  refreshTools(): Promise<AggregateToolRefreshResult>;
  /**
   * Sprint 73: names of the tool-provider servers configured through the gateway URL path: one
   * `tool-orchestrator` or `tool-gateway` server, or one `tool-orchestrator:<namespace>` server per
   * namespace in TOOL_ORCHESTRATOR_NAMESPACES. Empty before connect, in registry-watcher mode, and when
   * the namespace list is set but has no valid entry.
   */
  readonly providers: readonly string[];
}

export interface McpClientProfileOptions {
  /**
   * Factory for the per-instance tool registry. The same instance is shared with the manager (tool
   * registration) and the consuming Bit (tool execution loop). Injected so this common profile stays
   * decoupled from any domain-specific registry implementation.
   */
  createRegistry: () => IToolRegistry;
  /** Env var holding the tool-gateway SSE URL. Default: 'MCP_GATEWAY_URL'. */
  gatewayUrlEnv?: string;
}

/**
 * McpClientProfile (Bit model, sprint-324, Phase 2).
 *
 * Absorbs the `McpClientManager` + `RegistryWatcher` choreography previously hand-rolled in `llm-bot`:
 *  - on startup, connect to the tool-gateway fabric (with bounded retry/backoff) when `MCP_GATEWAY_URL`
 *    is set, otherwise watch the Firestore MCP registry and connect/disconnect servers as they change;
 *  - on shutdown, stop the watcher and shut the manager down.
 *
 * The capability is exposed as `bit.mcpClient` so the Bit can register internal tools into the shared
 * registry and inspect connection stats. Behavior is preserved across deployment targets: the gateway
 * URL / bus backend are read from config, with no GCP-only or Compose-only assumptions.
 */
export function McpClientProfile(opts: McpClientProfileOptions): BitProfile {
  const gatewayUrlEnv = opts.gatewayUrlEnv || 'MCP_GATEWAY_URL';

  return {
    name: 'mcp-client',
    install(bit: Bit): void {
      const anyBit = bit as any;
      const registry = opts.createRegistry();
      const manager = new McpClientManager(bit as any, registry);
      let watcher: RegistryWatcher | undefined;
      // Sprint 72 (BL-013) / Sprint 73: the providers connected through the gateway URL path.
      let providers: string[] = [];
      // Sprint 73: true when providers are tool-orchestrator namespace connections (aggregate refresh).
      let namespaceMode = false;

      const providerConfig = (name: string, url: string): McpServerConfig => ({
        name,
        transport: 'sse',
        url,
        env: {
          // Sprint 65 FIX: tool-orchestrator expects standard Authorization header
          'Authorization': `Bearer ${process.env.MCP_AUTH_TOKEN || ''}`,
          'x-agent-name': (bit as any).serviceName,
        },
      });

      // Retry loop to handle race conditions where the provider container isn't ready yet. A server that
      // still fails stays configured in the manager, whose backoff and reconnect monitor keep retrying it.
      const connectWithRetry = async (cfg: McpServerConfig, logFields: Record<string, unknown>): Promise<boolean> => {
        const logger = bit.getLogger();
        const maxAttempts = parseInt(process.env.MCP_GATEWAY_CONNECT_RETRIES || '10', 10);
        const initialBackoffMs = parseInt(process.env.MCP_GATEWAY_CONNECT_BACKOFF_MS || '1000', 10);
        let backoff = isFinite(initialBackoffMs) ? Math.max(100, initialBackoffMs) : 1000;
        for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt++) {
          await manager.connectServer(cfg);
          const status = manager.getStats().getServerStats(cfg.name)?.status;
          if (status === 'connected') {
            logger.info('bit.mcp_client.gateway_connected', { attempt, ...logFields });
            return true;
          }
          if (attempt >= maxAttempts) {
            logger.error('bit.mcp_client.gateway_connect_failed', { attempts: maxAttempts, url: cfg.url, ...logFields });
            return false;
          }
          logger.warn('bit.mcp_client.gateway_connect_retry', { attempt, backoffMs: backoff, ...logFields });
          await new Promise((r) => setTimeout(r, backoff));
          backoff = Math.min(backoff * 2, 15000);
        }
        return false;
      };

      /**
       * Sprint 73 (D3-D7): one connection per namespace endpoint, in parallel. Returns after every
       * namespace connected or gave up; failed ones are retried by the manager.
       */
      const connectNamespaces = async (configuredUrl: string, raw: string): Promise<void> => {
        const logger = bit.getLogger();
        const parsed = parseNamespaceList(raw);
        for (const r of parsed.rejected) {
          logger.error('bit.mcp_client.namespace_rejected', { variable: TOOL_ORCHESTRATOR_NAMESPACES_ENV, entry: r.entry, reason: r.reason });
        }
        for (const c of parsed.collapsed) {
          logger.info('bit.mcp_client.namespace_collapsed', { namespace: c.namespace, coveredBy: c.coveredBy });
        }
        if (parsed.duplicates.length > 0) {
          logger.info('bit.mcp_client.namespace_duplicates_ignored', { duplicates: parsed.duplicates });
        }
        if (parsed.namespaces.length === 0) {
          // D5: fail closed. Never widen to root /mcp; llm-bot keeps answering with its internal tools.
          logger.error('bit.mcp_client.namespaces_invalid', {
            variable: TOOL_ORCHESTRATOR_NAMESPACES_ENV,
            value: raw,
            rejected: parsed.rejected.map((r) => r.entry),
            action: 'no tool-orchestrator connection opened',
          });
          return;
        }

        const targets = parsed.namespaces.map((namespace) => ({
          namespace,
          cfg: providerConfig(namespaceServerName(namespace), namespaceEndpointUrl(configuredUrl, namespace)),
        }));
        providers = targets.map((t) => t.cfg.name);
        namespaceMode = true;
        logger.info('bit.mcp_client.connecting_namespaces', {
          provider: 'tool-orchestrator',
          namespaces: parsed.namespaces,
          urls: targets.map((t) => t.cfg.url),
        });

        const outcomes = await Promise.all(targets.map(async (t) => ({
          ...t,
          connected: await connectWithRetry(t.cfg, { server: t.cfg.name, namespace: t.namespace }),
        })));

        const toolIds = new Set<string>();
        for (const o of outcomes) {
          if (!o.connected) continue;
          const ids = manager.getServerToolIds(o.cfg.name) ?? [];
          ids.forEach((id) => toolIds.add(id));
          if (ids.length === 0) {
            // A typo in a namespace is valid syntax but matches nothing (empty list or -32601).
            logger.warn('bit.mcp_client.namespace_no_tools', { server: o.cfg.name, namespace: o.namespace, url: o.cfg.url });
          }
        }
        logger.info('bit.mcp_client.namespaces_connected', {
          connected: outcomes.filter((o) => o.connected).map((o) => o.namespace),
          failed: outcomes.filter((o) => !o.connected).map((o) => o.namespace),
          totalTools: toolIds.size,
        });
      };

      const connect = async (): Promise<void> => {
        // Sprint 61: Check ENABLE_TOOL_ORCHESTRATOR to determine which service to connect to
        const useToolOrchestrator = process.env.ENABLE_TOOL_ORCHESTRATOR === 'true';
        const toolProvider = useToolOrchestrator ? 'tool-orchestrator' : 'tool-gateway';
        const namespacesRaw = process.env[TOOL_ORCHESTRATOR_NAMESPACES_ENV] ||
          bit.getConfig<string>(TOOL_ORCHESTRATOR_NAMESPACES_ENV, { required: false });
        providers = [];
        namespaceMode = false;

        // Sprint 65 FIX: Respect feature flag for URL selection
        // When ENABLE_TOOL_ORCHESTRATOR=true, use TOOL_ORCHESTRATOR_URL
        // When false, use MCP_GATEWAY_URL (legacy)
        let gatewayUrl: string | undefined;

        if (useToolOrchestrator) {
          // Try TOOL_ORCHESTRATOR_URL from env or config, with default fallback
          const configuredUrl = process.env.TOOL_ORCHESTRATOR_URL ||
                       bit.getConfig<string>('TOOL_ORCHESTRATOR_URL', { required: false }) ||
                       'http://tool-orchestrator:3000/mcp';

          // Sprint 73 (D6): one normalization for both modes. The base drops trailing slashes and anything
          // from the first /mcp segment on (reflex uses the base URL form, MCP clients need /mcp).
          const { droppedPath } = orchestratorBase(configuredUrl);
          if (droppedPath) {
            bit.getLogger().warn('bit.mcp_client.orchestrator_url_path_dropped', {
              variable: 'TOOL_ORCHESTRATOR_URL',
              droppedPath,
              hint: `list namespaces in ${TOOL_ORCHESTRATOR_NAMESPACES_ENV} instead`,
            });
          }

          if (isNamespaceListSet(namespacesRaw)) {
            await connectNamespaces(configuredUrl, namespacesRaw as string);
            return;
          }
          gatewayUrl = namespaceEndpointUrl(configuredUrl);
        } else {
          if (isNamespaceListSet(namespacesRaw)) {
            bit.getLogger().warn('bit.mcp_client.namespaces_ignored', {
              variable: TOOL_ORCHESTRATOR_NAMESPACES_ENV,
              reason: 'ENABLE_TOOL_ORCHESTRATOR is not true; namespaces apply to tool-orchestrator only',
            });
          }
          // Legacy: Use MCP_GATEWAY_URL when feature flag is disabled
          gatewayUrl = bit.getConfig<string>(gatewayUrlEnv, { required: false });
        }

        if (gatewayUrl) {
          providers = [toolProvider];
          bit.getLogger().info('bit.mcp_client.connecting_gateway', {
            url: gatewayUrl,
            provider: toolProvider,
            featureFlagEnabled: useToolOrchestrator
          });
          // Sprint 61: server name is the provider name (tool-orchestrator or tool-gateway)
          await connectWithRetry(providerConfig(toolProvider, gatewayUrl), {});
        } else {
          // Create store from Bit's available resources
          const documentStore = (bit as any).getResource?.('documentStore');
          const firestore = (bit as any).getResource?.('firestore');
          let dbOrStore = documentStore || firestore;

          // If no resources available, try getFirestore() for test environments
          if (!dbOrStore) {
            try {
              const { getFirestore } = require('../firebase');
              dbOrStore = getFirestore();
            } catch (err) {
              bit.getLogger().error('bit.mcp_client.no_store', {
                error: 'No store available for MCP registry watching'
              });
              throw new Error('McpClientProfile requires a store (documentStore or firestore resource)');
            }
          }

          // Create appropriate MCP store based on backend type
          const mcpStore = createMcpServerStore(dbOrStore);

          watcher = new RegistryWatcher(bit as any, {
            store: mcpStore,
            onServerActive: async (config) => {
              await manager.connectServer(config);
            },
            onServerInactive: async (name) => {
              await manager.disconnectServer(name);
            },
          });
          watcher.start();
        }
      };

      const shutdown = async (): Promise<void> => {
        if (watcher) {
          watcher.stop();
          watcher = undefined;
        }
        await manager.shutdown();
      };

      const providerToolIds = (names: readonly string[]): Set<string> => {
        const ids = new Set<string>();
        for (const name of names) (manager.getServerToolIds(name) ?? []).forEach((id) => ids.add(id));
        return ids;
      };

      const refreshTools: McpClientCapability['refreshTools'] = async () => {
        if (providers.length === 0) return { ok: false, error: 'no tool provider connected through a gateway URL' };
        // Legacy single provider: unchanged result shape.
        if (!namespaceMode) return manager.refreshTools(providers[0]);

        // Sprint 73 (D9): every namespace provider, in parallel.
        const names = [...providers];
        const before = providerToolIds(names);
        const results = await Promise.all(names.map(async (name) => {
          try {
            return [name, await manager.refreshTools(name)] as const;
          } catch (e: any) {
            return [name, { ok: false, error: e?.message ?? String(e) }] as const;
          }
        }));
        const after = providerToolIds(names);
        const servers: Record<string, ToolRefreshResult> = Object.fromEntries(results);
        const failed = results.filter(([, r]) => !r.ok);
        const result: AggregateToolRefreshResult = {
          ok: failed.length === 0,
          total: after.size,
          added: [...after].filter((id) => !before.has(id)).length,
          removed: [...before].filter((id) => !after.has(id)).length,
          ...(failed.length > 0 && { error: failed.map(([name, r]) => `${name}: ${r.error ?? 'refresh failed'}`).join('; ') }),
          servers,
        };
        bit.getLogger().info('bit.mcp_client.namespaces_refreshed', {
          ok: result.ok,
          total: result.total,
          added: result.added,
          removed: result.removed,
          failed: failed.map(([name]) => name),
        });
        return result;
      };

      const capability: McpClientCapability = {
        registry,
        manager,
        connect,
        shutdown,
        refreshTools,
        get providers() { return [...providers]; },
      };
      anyBit.mcpClient = capability;

      bit.onStartup(async () => { await connect(); });
      bit.onShutdown(async () => { await shutdown(); });

      bit.getLogger().debug('bit.mcp_client.installed');
    },
  };
}
