import type { Bit } from '../base-server';
import { BitProfile } from './types';
import { IToolRegistry } from '../../types/tools';
import { McpClientManager } from '../mcp/client-manager';
import { RegistryWatcher } from '../mcp/registry-watcher';
import { McpServerConfig } from '../mcp/types';
import { createMcpServerStore } from '../mcp/mcp-server-store';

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
   */
  refreshTools(): Promise<{ ok: boolean; total?: number; added?: number; removed?: number; error?: string }>;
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
      // Sprint 72 (BL-013): the provider connected through the gateway URL path (for refreshTools).
      let providerName: string | undefined;

      const connect = async (): Promise<void> => {
        // Sprint 61: Check ENABLE_TOOL_ORCHESTRATOR to determine which service to connect to
        const useToolOrchestrator = process.env.ENABLE_TOOL_ORCHESTRATOR === 'true';
        const toolProvider = useToolOrchestrator ? 'tool-orchestrator' : 'tool-gateway';

        // Sprint 65 FIX: Respect feature flag for URL selection
        // When ENABLE_TOOL_ORCHESTRATOR=true, use TOOL_ORCHESTRATOR_URL
        // When false, use MCP_GATEWAY_URL (legacy)
        let gatewayUrl: string | undefined;

        if (useToolOrchestrator) {
          // Try TOOL_ORCHESTRATOR_URL from env or config, with default fallback
          gatewayUrl = process.env.TOOL_ORCHESTRATOR_URL ||
                       bit.getConfig<string>('TOOL_ORCHESTRATOR_URL', { required: false }) ||
                       'http://tool-orchestrator:3000/mcp';

          // Sprint 65: Ensure /mcp path is present (reflex uses base URL, MCP clients need /mcp)
          if (gatewayUrl && !gatewayUrl.endsWith('/mcp')) {
            gatewayUrl = `${gatewayUrl}/mcp`;
          }
        } else {
          // Legacy: Use MCP_GATEWAY_URL when feature flag is disabled
          gatewayUrl = bit.getConfig<string>(gatewayUrlEnv, { required: false });
        }

        if (gatewayUrl) {
          providerName = toolProvider;
          bit.getLogger().info('bit.mcp_client.connecting_gateway', {
            url: gatewayUrl,
            provider: toolProvider,
            featureFlagEnabled: useToolOrchestrator
          });
          const cfg: McpServerConfig = {
            name: toolProvider, // Sprint 61: Use dynamic name based on provider
            transport: 'sse',
            url: gatewayUrl,
            env: {
              // Sprint 65 FIX: tool-orchestrator expects standard Authorization header
              'Authorization': `Bearer ${process.env.MCP_AUTH_TOKEN || ''}`,
              'x-agent-name': (bit as any).serviceName,
            },
          };

          // Retry loop to handle race conditions where the gateway container isn't ready yet.
          const maxAttempts = parseInt(process.env.MCP_GATEWAY_CONNECT_RETRIES || '10', 10);
          const initialBackoffMs = parseInt(process.env.MCP_GATEWAY_CONNECT_BACKOFF_MS || '1000', 10);
          let backoff = isFinite(initialBackoffMs) ? Math.max(100, initialBackoffMs) : 1000;
          for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt++) {
            await manager.connectServer(cfg);
            const status = manager.getStats().getServerStats(toolProvider)?.status;
            if (status === 'connected') {
              bit.getLogger().info('bit.mcp_client.gateway_connected', { attempt });
              break;
            }
            if (attempt === maxAttempts) {
              bit.getLogger().error('bit.mcp_client.gateway_connect_failed', { attempts: maxAttempts, url: gatewayUrl });
              break;
            }
            bit.getLogger().warn('bit.mcp_client.gateway_connect_retry', { attempt, backoffMs: backoff });
            await new Promise((r) => setTimeout(r, backoff));
            backoff = Math.min(backoff * 2, 15000);
          }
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

      const refreshTools: McpClientCapability['refreshTools'] = async () => {
        if (!providerName) return { ok: false, error: 'no tool provider connected through a gateway URL' };
        return manager.refreshTools(providerName);
      };

      const capability: McpClientCapability = { registry, manager, connect, shutdown, refreshTools };
      anyBit.mcpClient = capability;

      bit.onStartup(async () => { await connect(); });
      bit.onShutdown(async () => { await shutdown(); });

      bit.getLogger().debug('bit.mcp_client.installed');
    },
  };
}
