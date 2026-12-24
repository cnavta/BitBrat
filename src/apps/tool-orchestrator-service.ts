import { Bit } from '../common/base-server';
import { registryToolInputSchema } from './tool-orchestrator-service/modules/registry/registry-tool-schema';
import { ToolRegistry } from './tool-orchestrator-service/modules/registry/tool-registry';
import { ModelRegistry } from './tool-orchestrator-service/modules/models/model-registry';
import { ToolObserver } from './tool-orchestrator-service/modules/observer/tool-observer';
import { HealthUpdater } from './tool-orchestrator-service/modules/observer/health-updater';
import { ToolGateway } from './tool-orchestrator-service/modules/gateway/tool-gateway';
import { createCompositionRunner } from './tool-orchestrator-service/modules/gateway/composition-runner';
import { createDocumentStore } from '../common/persistence/factory';
import { ToolRegistryDocument } from './tool-orchestrator-service/modules/types';
import { explainAdvertisement } from './tool-orchestrator-service/modules/advertisement/explain';
import { buildRegistryMeta } from '../common/mcp/registry-meta';
import { OWN_SERVICE, ownToolAdvertisedName, planAdvertisements, summariseRootCap, type AdvertisementPlan, type EndpointScope } from './tool-orchestrator-service/modules/advertisement/advertisement-builder';
import { McpServer, ServerContext, createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { McpClientManager } from '../common/mcp/client-manager';
import { CompositionRegistry } from '../common/composition/registry';
import { PostgresCompositionStore } from '../common/composition/postgres-composition-store';
import { z } from 'zod';
// Sprint 65: MCP server automatic registration
import { INTERNAL_MCP_REGISTRATION_V1, INTERNAL_BIT_STARTED_V1, INTERNAL_BIT_STOPPED_V1, INTERNAL_BIT_HEARTBEAT_V1, INTERNAL_MCP_IMPORT_REQUESTED_V1, InternalEventV2 } from '../types/events';
import { features, FF_TOOL_LIFECYCLE_DISCOVERY, FF_TOOL_HEARTBEAT_MONITOR, FF_TOOL_LIFECYCLE_EVENTS, FF_TOOL_EXECUTION_METRICS, FF_EXTERNAL_MCP_IMPORT } from '../common/feature-flags';
import { ToolMetricsTracker } from './tool-orchestrator-service/modules/metrics/tool-metrics-tracker';
import {
  selectTopTools,
  summarizeAggregate,
  TOP_TOOLS_DEFAULTS,
  TOP_TOOLS_MAX_LIMIT,
} from './tool-orchestrator-service/modules/metrics/metrics-query';
import { createMessagePublisher } from '../services/message-bus';
import { ToolEventPublisher } from './tool-orchestrator-service/modules/registry/tool-event-publisher';
import { selectTools } from './tool-orchestrator-service/modules/import/import-policy';
import { createExternalConnectGuard, createConnectTargetOptionsProvider } from './tool-orchestrator-service/modules/import/connect-guard';
import { McpImportHandler } from './tool-orchestrator-service/modules/import/mcp-import-handler';
import { ExternalServerProbe } from './tool-orchestrator-service/modules/import/external-server-probe';
import type { ConnectTargetOptions } from './tool-orchestrator-service/modules/import/import-policy';
import { busAttrsFromEvent } from '../common/events/attributes';
import * as os from 'os';
import { promises as dnsPromises } from 'dns';
import { upsertExternalToolRow } from './tool-orchestrator-service/modules/import/external-tool-rows';
import {
  BIT_HEARTBEAT_TIMEOUT_MS,
  HEARTBEAT_CHECK_INTERVAL_MS,
  TOOL_METRICS_AGGREGATE_INTERVAL_MS,
  TOOL_METRICS_RETENTION_DAYS,
  MCP_IMPORT_TIMEOUT_MS,
  MCP_IMPORT_MAX_TOOLS,
  MCP_IMPORT_REQUEST_MAX_AGE_MS,
  EXTERNAL_MCP_PROBE_INTERVAL_MS,
  EXTERNAL_MCP_PROBE_FAILURES,
  readNumericSetting,
  readAllowedHosts,
} from '../common/tool-lifecycle-config';
import { IntervalWarner, MCP_NAMESPACE_TOOL_COUNT_WARN } from '../common/tool-count-warning';
import { HeartbeatMonitor } from './tool-orchestrator-service/modules/lifecycle/heartbeat-monitor';
import type { IDocumentStore } from '../common/persistence/interfaces';
import { BitLifecycleCoordinator, TOOL_REGISTRY_COLLECTION, type ToolTransitionBatch } from './tool-orchestrator-service/modules/lifecycle/bit-lifecycle-coordinator';
import { isToolUnavailableError } from './tool-orchestrator-service/modules/gateway/tool-unavailable-error';
import { isServableTool } from './tool-orchestrator-service/modules/lifecycle/tool-status-policy';
import { loadToolNamespaces, type LoadedToolNamespaces } from '../common/tool-namespaces/load';
import { sameJson } from './tool-orchestrator-service/modules/import/external-tool-rows';
import { isUnassigned } from '../common/tool-namespaces/resolver';
import { DEFAULT_NAMESPACE_SYNC_MODE, MANUAL_NAMESPACE_ASSIGNMENT, parseNamespaceSyncMode, TOOL_NAMESPACE_SYNC_ENV, type NamespaceSyncMode, type NamespaceSyncObserver } from './tool-orchestrator-service/modules/registry/namespace-sync';
import { ownToolGatewayHandler, ownToolRowId, rootPlanInputs, syncOwnToolRows, isOwnToolRow } from './tool-orchestrator-service/modules/registry/own-tool-rows';
import { RegistryWatcher } from '../common/mcp/registry-watcher';
import {
  createMcpServerStore,
  type IMcpServerStore,
  type McpServerDocument
} from '../common/mcp/mcp-server-store';

/**
 * Sprint 65 Task 1.3: Composition Admin Tool Schemas
 * Ported from tool-gateway.ts for composition management
 */

// composition.register schema
const CompositionRegisterSchema = z.object({
  definition: z.object({
    apiVersion: z.string().describe('API version (e.g., "mcp-compose/v1")'),
    kind: z.literal('Composition').describe('Resource kind (must be "Composition")'),
    metadata: z.object({
      name: z.string().describe('Composition name (unique identifier)'),
      description: z.string().optional().describe('Human-readable description'),
      version: z.number().optional().describe('Version number (auto-assigned if omitted)'),
    }).passthrough().describe('Composition metadata'),
    spec: z.object({
      inputSchema: z.any().describe('JSON Schema for composition inputs'),
      steps: z.array(z.any()).optional().describe('Execution steps (call, ifValue, etc.)'),
      return: z.any().describe('Return value definition'),
    }).passthrough().describe('Composition specification'),
  }).passthrough().describe('Composition definition (YAML/JSON)'),
});

type CompositionRegisterArgs = z.infer<typeof CompositionRegisterSchema>;

// composition.list schema
const CompositionListSchema = z.object({
  filter: z.object({
    name: z.string().optional().describe('Filter by composition name'),
    status: z.enum(['active', 'draft', 'archived']).optional().describe('Filter by status'),
  }).optional().describe('Optional filters for composition list'),
  limit: z.number().optional().describe('Maximum number of results to return'),
  offset: z.number().optional().describe('Number of results to skip (pagination)'),
});

type CompositionListArgs = z.infer<typeof CompositionListSchema>;

// composition.get schema
const CompositionGetSchema = z.object({
  name: z.string().describe('Composition name to retrieve'),
  version: z.number().optional().describe('Specific version to retrieve (omit for latest)'),
});

type CompositionGetArgs = z.infer<typeof CompositionGetSchema>;

// composition.delete schema
const CompositionDeleteSchema = z.object({
  name: z.string().describe('Composition name to delete'),
  version: z.number().describe('Specific version to delete'),
});

type CompositionDeleteArgs = z.infer<typeof CompositionDeleteSchema>;

// composition.stats schema (no parameters)
const CompositionStatsSchema = z.object({});

type CompositionStatsArgs = z.infer<typeof CompositionStatsSchema>;

// composition.list_tools schema - Helper for discovering canonical tool IDs (Sprint 41 remediation)
const CompositionListToolsSchema = z.object({
  filter: z.string().optional().describe('Optional filter pattern (e.g., "state", "image") to search tool names'),
  limit: z.number().optional().describe('Maximum number of tools to return (default: 100)'),
});

type CompositionListToolsArgs = z.infer<typeof CompositionListToolsSchema>;

/**
 * ToolOrchestratorServer
 * Generated by brat bit create (Sprint 331)
 * Profile: core
 * MCP Exposure: platform-only
 * Kind: pipeline-service
 *
 * Sprint 57: Foundation - tool-orchestrator with Persistent Registries
 */


export class ToolOrchestratorServer extends Bit {
  private toolRegistry?: ToolRegistry;
  /** Sprint 381 (plan P-1): TOOL_NAMESPACE_SYNC, read once at startup. */
  private namespaceSyncMode: NamespaceSyncMode = DEFAULT_NAMESPACE_SYNC_MODE;
  /** Sprint 381: the loaded toolNamespaces section (BL-008 rebuilds platform_tool_namespaces from it). */
  private toolNamespaces?: LoadedToolNamespaces;
  private modelRegistry?: ModelRegistry;
  private toolObserver?: ToolObserver;
  private healthUpdater?: HealthUpdater;
  private toolGateway?: ToolGateway;
  private mcpClientManager?: McpClientManager;
  private compositionRegistry?: CompositionRegistry;
  private compositionsEnabled: boolean = false;

  // Sprint 62: In-memory tool cache for MCP aggregation
  // Loaded from PostgreSQL during startup to serve tools via MCP endpoint
  private toolCache: ToolRegistryDocument[] = [];

  // Sprint 65: MCP server automatic registration infrastructure
  private mcpServerStore!: IMcpServerStore;
  private registryWatcher?: RegistryWatcher;
  // Sprint 72 (BL-007): document store (service_registry reads), D3 options, and the import handler.
  private documentStore?: any;
  private connectTargetOptions?: () => Promise<ConnectTargetOptions>;
  private mcpImportHandler?: McpImportHandler;
  private externalProbe?: ExternalServerProbe;
  private registrationSignatures: Map<string, string> = new Map();

  // Sprint 70: Bit lifecycle-driven discovery (runs alongside internal.mcp.registration.v1)
  private bitLifecycle?: BitLifecycleCoordinator;
  // Sprint 71 (BL-007): degrades Bits that stop heartbeating (tool.heartbeat.monitor.enabled)
  private heartbeatMonitor?: HeartbeatMonitor;

  // Sprint 74 (BL-012): limits the namespace tool-count warning to once per namespace per interval.
  private namespaceToolCountWarner?: IntervalWarner;
  // Sprint 75 (BL-027): limits the root cap warning to once per interval. Threshold 1 because IntervalWarner is off at 0:
  // it is asked with "omitted + 1", so any omission (omitted >= 1) is above the threshold.
  private readonly rootCapWarner = new IntervalWarner(1);
  // Sprint 71 (BL-009): tool lifecycle events (tool.lifecycle.events.enabled, checked per publish); internal.tool.*.v2 since Sprint 72
  private toolEvents?: ToolEventPublisher;
  // Sprint 71 (BL-010/011): per-execution metrics (tool.execution.metrics.enabled, checked per execution)
  private metricsTracker?: ToolMetricsTracker;
  // 60 s registry cache refresh; stored so close() can clear it (was leaked before Sprint 71)
  private cacheRefreshInterval?: NodeJS.Timeout;

  constructor() {
    super({ mcpExposure: 'platform-only' });

    // Register setup to run on startup
    this.onStartup(async () => {
      await this.setup();
    });
  }

  public async setup(): Promise<void> {
    this.getLogger().info('tool_orchestrator.setup.start', {
      service: 'tool-orchestrator',
      mcpExposure: 'platform-only',
    });

    try {
      // Initialize PostgreSQL DocumentStore
      const store = await createDocumentStore();
      this.getLogger().info('tool_orchestrator.document_store_initialized');

      // Sprint 65: Initialize MCP Server Store for registration discovery
      this.mcpServerStore = createMcpServerStore(store);
      this.documentStore = store;
      this.getLogger().info('tool_orchestrator.mcp_server_store_initialized');

      // Initialize ToolRegistry module
      this.toolRegistry = new ToolRegistry(store, this.getLogger());

      // Sprint 71 (BL-009): tool lifecycle events. Constructed unconditionally; the flag is checked on
      // every publish, so `bit.flags.set` can turn events on or off at runtime.
      this.toolEvents = this.createToolEventPublisher();
      this.toolRegistry.setRemovalObserver((removed, ctx) => this.handleToolRemoved(removed, ctx));
      this.configureToolNamespaces(this.toolRegistry);
      this.getLogger().info('tool_orchestrator.tool_registry_initialized');

      // Initialize ModelRegistry module
      this.modelRegistry = new ModelRegistry(store, this.getLogger());
      this.getLogger().info('tool_orchestrator.model_registry_initialized');

      // Sprint 65 Task 1.2: Initialize MCP Client Manager
      // Create an adapter for ToolRegistry to match McpClientManager's expected interface
      const toolRegistryAdapter = this.createToolRegistryAdapter();

      this.mcpClientManager = new McpClientManager(this as any, toolRegistryAdapter as any);
      // Sprint 72 (BL-006, D3): every connect to an imported external server is checked first.
      this.mcpClientManager.setExternalConnectGuard(this.createExternalConnectGuard());
      this.getLogger().info('tool_orchestrator.mcp_client_manager_initialized', {
        service: 'tool-orchestrator',
      });

      // Sprint 65 Task 1.3: Initialize Composition Subsystem
      // Feature flag: ENABLE_COMPOSITIONS (default: true)
      this.compositionsEnabled = process.env.ENABLE_COMPOSITIONS !== 'false';

      if (this.compositionsEnabled) {
        try {
          const connectionString = process.env.DATABASE_URL;
          if (!connectionString) {
            throw new Error('DATABASE_URL required for composition subsystem');
          }

          const { Pool } = require('pg');
          const pool = new Pool({
            connectionString,
            // Sprint 66: Increased pool size from 10 to 30 for batched tool registration
            // Tool registration now batched (20 per batch) instead of all 505 firing concurrently
            max: parseInt(process.env.POSTGRES_POOL_SIZE || '30', 10),
            ssl: process.env.POSTGRES_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
            // Sprint 66: Add connection timeouts to prevent hanging connections
            idleTimeoutMillis: 30000,        // Close idle clients after 30s
            connectionTimeoutMillis: 60000,  // Timeout on connection acquisition (60s for heavy tool registration load)
            allowExitOnIdle: false,          // Don't exit if pool is idle
          });

          // Sprint 66 FIX: Handle pool errors gracefully to prevent crash-loops
          pool.on('error', (err: Error, client: any) => {
            this.getLogger().error('composition_pool.idle_client_error', {
              error: err.message,
              stack: err.stack,
              hasClient: !!client,
            });
            // Don't crash - pool will recover by removing bad connection
          });

          const compositionStore = new PostgresCompositionStore(pool);

          // Create adapter for ToolRegistry to match CompositionRegistry's expected interface
          const toolRegistryAdapterForCompositions = {
            getTool: async (toolId: string) => {
              const tool = await this.toolRegistry!.getTool(toolId);
              if (!tool) return null;
              return {
                id: tool.id,
                inputSchema: tool.inputSchema,
                source: tool.source,
                execute: async (args: any, context: any) => {
                  // Composition executor needs to execute tools
                  // This will route through ToolGateway
                  if (!this.toolGateway) {
                    throw new Error('ToolGateway not initialized');
                  }
                  return await this.toolGateway.execute(tool.id, args, context);
                },
              };
            },
          };

          this.compositionRegistry = new CompositionRegistry(
            compositionStore as any,
            toolRegistryAdapterForCompositions as any,
            this.getLogger()
          );

          this.getLogger().info('tool_orchestrator.composition_subsystem_initialized', {
            storeType: 'PostgresCompositionStore',
            connectionString: connectionString.replace(/:[^:@]+@/, ':***@'), // Mask password
          });
        } catch (err) {
          this.getLogger().warn('tool_orchestrator.composition.init_failed', {
            error: err instanceof Error ? err.message : String(err),
          });
          this.compositionsEnabled = false;
        }
      }

      // Initialize ToolGateway module (Sprint 62)
      // Sprint 65 Task 1.2: Pass mcpClientManager instead of undefined
      this.toolGateway = new ToolGateway(
        this.toolRegistry,
        this.modelRegistry,
        {
          defaultTimeoutMs: 30000,
          cacheMaxSize: 1000,
          cacheTtlMs: 300000,
          enableLogging: true
        },
        this.mcpClientManager, // ✅ FIX: Pass initialized McpClientManager
        this.getLogger() as any
      );
      this.getLogger().info('tool_orchestrator.tool_gateway_initialized');

      // Sprint 381: run compositions from their compiled spec (steps, with, if, return). Each step goes
      // back through the gateway with the caller's context.
      if (this.compositionRegistry) {
        const compositionRegistry = this.compositionRegistry;
        const gateway = this.toolGateway;
        this.toolGateway.setCompositionRunner(createCompositionRunner({
          getCompiled: (name) => compositionRegistry.get(name),
          executeTool: (toolId, args, context) => gateway.execute(this.stepToolId(toolId), args, context),
          logger: this.getLogger(),
        }));
      }

      // Sprint 71 (BL-011): execution metrics. The gateway checks the flag on every execution; the
      // background aggregation/retention timers start only when the flag is on at startup (they need
      // migration 035). Turned on at runtime, rows are recorded and aggregates computed on read.
      this.metricsTracker = this.createMetricsTracker(store);
      this.toolGateway.setMetricsRecorder(this.metricsTracker);
      if (features.enabled(FF_TOOL_EXECUTION_METRICS)) this.metricsTracker.start();

      // Initialize ToolObserver module (Sprint 59)
      const lokiUrl = process.env.LOKI_URL || 'http://localhost:3100';
      const lokiTimeoutMs = parseInt(process.env.LOKI_TIMEOUT_MS || '10000', 10);
      const healthyErrorThreshold = parseFloat(process.env.HEALTHY_ERROR_THRESHOLD || '0.05');
      const degradedErrorThreshold = parseFloat(process.env.DEGRADED_ERROR_THRESHOLD || '0.20');

      this.toolObserver = new ToolObserver(
        {
          url: lokiUrl,
          timeoutMs: lokiTimeoutMs,
          healthyErrorThreshold,
          degradedErrorThreshold,
        },
        this.getLogger()
      );
      this.getLogger().info('tool_orchestrator.tool_observer_initialized', {
        lokiUrl,
        lokiTimeoutMs,
        healthyErrorThreshold,
        degradedErrorThreshold,
      });

      // Initialize HealthUpdater module (Sprint 59)
      const healthUpdateIntervalMs = parseInt(
        process.env.HEALTH_UPDATE_INTERVAL_MS || '300000',
        10
      ); // Default: 5 minutes
      const healthStaleThresholdMs = parseInt(
        process.env.HEALTH_STALE_THRESHOLD_MS || '3600000',
        10
      ); // Default: 1 hour

      this.healthUpdater = new HealthUpdater(
        this.toolObserver,
        this.toolRegistry,
        {
          updateIntervalMs: healthUpdateIntervalMs,
          staleThresholdMs: healthStaleThresholdMs,
          healthyErrorThreshold,
          degradedErrorThreshold,
        },
        this.getLogger()
      );

      // Start background health updates
      this.healthUpdater.start();
      this.getLogger().info('tool_orchestrator.health_updater_started', {
        updateIntervalMs: healthUpdateIntervalMs,
        staleThresholdMs: healthStaleThresholdMs,
      });

      // Sprint 65: Initialize RegistryWatcher for automatic MCP server discovery
      this.registryWatcher = new RegistryWatcher(this as any, {
        store: this.mcpServerStore,
        onServerActive: (config) => this.handleRegistryServerActive(config),
        onServerInactive: (name) => this.handleRegistryServerInactive(name),
      });

      this.registryWatcher.start();
      this.getLogger().info('tool_orchestrator.registry_watcher_started');

      // Sprint 65: Subscribe to MCP registration events
      await this.subscribeMcpRegistration();

      this.getLogger().info('tool_orchestrator.registration_listener_started');

      // Sprint 70 (BL-005/BL-006): Bit lifecycle events, gated by tool.lifecycle.discovery.enabled
      this.bitLifecycle = new BitLifecycleCoordinator({
        store,
        mcpServerStore: this.mcpServerStore,
        logger: this.getLogger() as any,
        isSelf: (name, path, ctx) => this.isSelfImport(name, path, ctx),
        selfName: this.serviceName,
        reloadTools: () => this.loadToolsFromRegistry(),
        onToolTransitions: (batch) => this.handleToolTransitions(batch),
      });
      const lifecycleSubscribed = await this.subscribeBitLifecycle();
      if (lifecycleSubscribed) this.startHeartbeatMonitor(store);

      // Sprint 72 (BL-007): external MCP import requests, gated by tool.external.import.enabled.
      // Sprint 72 (BL-009): the liveness probe for imported servers runs under the same flag.
      if (await this.subscribeMcpImport()) this.startExternalProbe();

      // Register MCP tools
      this.registerMcpTools();
      this.getLogger().info('tool_orchestrator.mcp_tools_registered');

      // Sprint 75 (BL-029, TA 5.4): every own tool gets a registry row (and a gateway handler under that row's ID).
      // After the tools are registered and before the first cache load, so the first tools/list already sees them.
      await this.syncOwnToolRowsAtStartup();

      // Sprint 381 (BL-007, plan P-1): bring existing rows' namespaces in line with architecture.yaml (by mode).
      const announceNamespaceChanges = await this.syncToolNamespacesAtStartup();

      // Sprint 62: Task 1.4 - Load tools from PostgreSQL BEFORE starting MCP server
      // CRITICAL: This must happen before MCP server initialization so aggregated tools
      // are available when getMcpServer() is called
      await this.loadToolsFromRegistry();

      // Sprint 65 Task 1.3: Load compositions from PostgreSQL and register as tools
      await this.loadCompositions();

      // Sprint 62: Task 3.1 - Periodic cache refresh (every 60 seconds)
      // Keeps tool registry changes synchronized without requiring service restart
      this.cacheRefreshInterval = setInterval(async () => {
        try {
          await this.loadToolsFromRegistry();
        } catch (err) {
          this.getLogger().warn('tool_orchestrator.periodic_refresh_failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }, 60000); // 60 seconds
      this.cacheRefreshInterval.unref?.();

      this.getLogger().info('tool_orchestrator.periodic_cache_refresh_enabled', {
        intervalMs: 60000,
      });

      // Sprint 65 Task 3.3: REST API endpoint for HTTP-based tool execution (reflex pattern)
      // Implements POST /v1/tools/:tool endpoint to support reflex's HTTP POST pattern
      this.setupRestApiEndpoint();
      this.getLogger().info('tool_orchestrator.rest_api_endpoint_registered', {
        endpoint: '/v1/tools/:tool',
        method: 'POST',
      });

      // Sprint 68 Task 2.2: Wildcard route for namespace-based MCP endpoints
      // Pattern: /mcp/<namespace-path> → filtered tool list
      // Examples:
      //   /mcp/platform → tools in 'platform' and sub-namespaces
      //   /mcp/domain/creative → tools in 'domain/creative'
      //   /mcp/platform/admin/config → tools in deep hierarchy
      this.setupNamespaceMcpRoutes();
      this.getLogger().info('tool_orchestrator.namespace_mcp_routes_registered', {
        endpoints: ['/mcp/*', '/mcp'],
      });

      // Only now: a client that reacts by listing its tools must find the endpoints and the new namespaces.
      announceNamespaceChanges();

      // TODO: Seed model registry (Task 3.1) - run scripts/seed-model-registry.ts
      // TODO: Import tools from tool-gateway (Task 3.2) - to be done in integration testing

      this.getLogger().info('tool_orchestrator.setup.complete', {
        service: 'tool-orchestrator',
      });
    } catch (err) {
      this.getLogger().error('tool_orchestrator.setup_failed', {
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
      throw err;
    }
  }

  public async close(reason: string = 'manual'): Promise<void> {
    this.getLogger().info('tool_orchestrator.shutdown', { reason });

    // Stop health updater
    if (this.healthUpdater) {
      this.healthUpdater.stop();
      this.getLogger().info('tool_orchestrator.health_updater_stopped');
    }

    // Sprint 71: stop timers owned by this service
    this.heartbeatMonitor?.stop();
    // Sprint 72 (BL-009)
    this.externalProbe?.stop();
    this.metricsTracker?.stop();
    if (this.cacheRefreshInterval) {
      clearInterval(this.cacheRefreshInterval);
      this.cacheRefreshInterval = undefined;
    }

    // Sprint 65: Stop RegistryWatcher
    if (this.registryWatcher) {
      this.registryWatcher.stop();
      this.getLogger().info('tool_orchestrator.registry_watcher_stopped');
    }

    // Sprint 65 Task 1.2: Disconnect MCP client connections gracefully
    if (this.mcpClientManager) {
      try {
        // McpClientManager handles disconnection of all connected MCP servers
        // This is handled internally when the manager is garbage collected
        // but we log for observability
        this.getLogger().info('tool_orchestrator.mcp_client_manager_shutdown', {
          reason,
        });
      } catch (err) {
        this.getLogger().warn('tool_orchestrator.mcp_client_manager_shutdown_error', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await super.close(reason);
  }

  /**
   * Setup REST API endpoint for HTTP-based tool execution.
   * Sprint 65 Task 3.3: Implements POST /v1/tools/:tool for reflex pattern.
   *
   * This endpoint enables reflex service to execute tools via HTTP POST instead of MCP SDK.
   * Reflex uses: POST /v1/tools/{tool} with arguments in request body.
   *
   * Request format:
   *   POST /v1/tools/:tool
   *   Headers: Authorization (Bearer token), X-Roles, X-Model-ID, X-User-ID
   *   Body: { arguments: {...} }
   *
   * Response format (MCP-compatible):
   *   { content: [{type: 'text', text: '...'}], isError: false }
   *
   * Reference: src/apps/tool-gateway.ts lines 2083-2133
   * Reflex pattern: src/services/reflex/tool-executor.ts line 131
   */
  private setupRestApiEndpoint(): void {
    const logger = this.getLogger();

    // POST /v1/tools/:tool endpoint
    this.onHTTPRequest({ path: '/v1/tools/:tool', method: 'POST' }, async (req, res) => {
      const toolName = req.params.tool;
      const startTime = Date.now();

      try {
        // Extract arguments from request body
        // Reflex sends: { arguments: {...} }
        // Also support: { args: {...} } or direct body for compatibility
        const args = req.body?.arguments || req.body?.args || req.body || {};

        // Extract RBAC context from headers
        const authHeader = (req.headers['authorization'] || '').toString();
        const userRoles = this.parseRolesFromHeader(req.headers['x-roles']);
        const modelId = (req.headers['x-model-id'] as string) || 'unknown';
        const userId = (req.headers['x-user-id'] as string) || 'anonymous';

        logger.info('rest_api.tool_execution.request', {
          tool: toolName,
          userId,
          userRoles,
          modelId,
          hasAuth: !!authHeader,
        });

        // Validate authentication
        if (!authHeader.startsWith('Bearer ')) {
          logger.warn('rest_api.tool_execution.unauthorized', { tool: toolName, userId });
          return res.status(401).json({
            content: [{
              type: 'text',
              text: JSON.stringify({ error: 'Unauthorized: Missing or invalid Bearer token' })
            }],
            isError: true
          });
        }

        // Create session context for RBAC validation
        const sessionContext = {
          sessionId: `rest-api:${userId}:${Date.now()}`,
          userRoles,
          modelId,
          userId,
        };

        // Execute tool via ToolGateway (includes RBAC validation)
        if (!this.toolGateway) {
          throw new Error('ToolGateway not initialized');
        }

        const result = await this.toolGateway.execute(
          toolName,
          args,
          sessionContext
        );

        const duration = Date.now() - startTime;
        logger.info('rest_api.tool_execution.success', {
          tool: toolName,
          userId,
          duration,
          isError: result.isError || false,
        });

        // Return MCP-compatible response format
        return res.status(200).json(result);

      } catch (error: any) {
        const duration = Date.now() - startTime;
        logger.error('rest_api.tool_execution.error', {
          tool: toolName,
          error: error.message,
          stack: error.stack,
          duration,
        });

        // Check if error is RBAC-related (403) or not found (404)
        const isRbacError = error.message && (
          error.message.toLowerCase().includes('denied') ||
          error.message.toLowerCase().includes('forbidden') ||
          error.message.toLowerCase().includes('permission')
        );
        const isNotFoundError = error.message && error.message.toLowerCase().includes('not found');

        // Sprint 71 (BL-008): status gate refusals (stopped/deprecated/disabled tool) are 503.
        const statusCode = isToolUnavailableError(error) ? 503 : isRbacError ? 403 : isNotFoundError ? 404 : 500;

        // Return error in MCP format
        return res.status(statusCode).json({
          content: [{
            type: 'text',
            text: JSON.stringify({
              error: error.message || 'Internal server error',
              tool: toolName,
              ...(isToolUnavailableError(error) && { code: error.code, toolStatus: error.toolStatus }),
            })
          }],
          isError: true
        });
      }
    });

    logger.info('rest_api.endpoint_registered', {
      endpoint: '/v1/tools/:tool',
      method: 'POST',
      pattern: 'reflex HTTP POST pattern',
    });
  }

  /**
   * Setup namespace-based MCP endpoint routing.
   *
   * Sprint 68 Task 2.2: Wildcard MCP Route Handler
   *
   * Registers HTTP routes for namespace-filtered MCP endpoints:
   * - /mcp/* (wildcard) - Dynamic namespace routing
   *
   * Root /mcp is the base class's route and is served by getMcpServer() (200-tool cap).
   */
  private setupNamespaceMcpRoutes(): void {
    const logger = this.getLogger();

    // Sprint 74 (BL-012, D8): read once here, so an invalid value is reported once at startup.
    this.namespaceToolCountWarner = new IntervalWarner(
      readNumericSetting(MCP_NAMESPACE_TOOL_COUNT_WARN, process.env, logger),
    );

    // Sprint 73 (D10): the same MCP_AUTH_TOKEN check as the base class's /mcp route. Before Sprint 73 these
    // routes had none (they also never served MCP, see handleMcpRequest).
    const auth = this.mcpAuthMiddleware();
    const withAuth = (handler: (req: any, res: any) => Promise<void>) =>
      (req: any, res: any, next: any) => auth(req, res, () => { void handler(req, res); });

    // Note (Sprint 75, BL-009): root /mcp is answered by the base class's route, which is registered during
    // construction, before setup() runs. The unreachable POST /mcp handler this service used to register is gone.

    // Wildcard route for namespace-based MCP endpoints
    // Pattern: /mcp/<namespace-path> → filtered tool list
    // Examples:
    //   /mcp/platform → tools in 'platform' and sub-namespaces
    //   /mcp/domain/creative → tools in 'domain/creative'
    //   /mcp/platform/admin/config → tools in deep hierarchy
    // Note: path-to-regexp 8.x wildcard syntax (*namespace) returns array of segments
    const namespaceHandler = async (req: any, res: any): Promise<void> => {
      // Extract namespace from wildcard parameter (path-to-regexp 8.x returns array)
      // Join segments into namespace path: ['platform', 'admin'] → 'platform/admin'
      const namespaceSegments = (req as any).params?.namespace || [];
      const namespacePath = Array.isArray(namespaceSegments)
        ? namespaceSegments.join('/')
        : String(namespaceSegments);

      logger.debug('mcp.namespace_request', {
        path: req.path || req.url || '',
        namespaceSegments,
        namespacePath,
      });

      // Validate namespace path format (lowercase alphanumeric + hyphen + slash). The wildcard route always
      // carries at least one segment, so an empty path cannot arrive; it is refused all the same.
      if (!namespacePath || !/^[a-z0-9\-\/]+$/.test(namespacePath)) {
        logger.warn('mcp.invalid_namespace_path', { namespacePath });
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: 'Invalid namespace path (must be lowercase alphanumeric with hyphens and slashes)'
        }));
        return;
      }

      try {
        // Create namespace-filtered MCP server
        const server = await this.getMcpServerForNamespaces(
          [namespacePath],
          {
            includeSubnamespaces: true,  // /mcp/platform includes platform/admin, platform/config, etc.
          }
        );

        // Delegate to MCP SDK request handler
        await this.handleMcpRequest(server, req, res);

      } catch (err) {
        logger.error('mcp.namespace_request_failed', {
          namespacePath,
          error: err instanceof Error ? err.message : String(err),
        });

        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            error: 'Internal server error',
            namespace: namespacePath,
          }));
        }
      }
    };
    // Sprint 73 (D10): POST carries JSON-RPC; GET is answered by the SDK's stateless handler (405), as on /mcp.
    this.onHTTPRequest({ path: '/mcp/*namespace', method: 'POST' }, withAuth(namespaceHandler));
    this.onHTTPRequest({ path: '/mcp/*namespace', method: 'GET' }, withAuth(namespaceHandler));

    logger.info('mcp.namespace_routes_registered', {
      wildcardRoute: '/mcp/:namespace*',
    });
  }

  /**
   * Handle MCP request by delegating to MCP SDK server.
   *
   * Sprint 68: Helper method for namespace-filtered MCP endpoints.
   *
   * @param server - MCP server instance to handle the request
   * @param req - HTTP request
   * @param res - HTTP response
   */
  private async handleMcpRequest(server: McpServer, req: any, res: any): Promise<void> {
    // Sprint 73 (D10): serve through the SDK's stateless Streamable HTTP handler, as the base class does for
    // /mcp. Until Sprint 73 this called a non-existent handleMcpSseRequest and every request answered 500.
    // req.body is already parsed by the global express.json() middleware.
    await toNodeHandler(createMcpHandler(() => server))(req, res, req.body);
  }

  /**
   * Parse roles from X-Roles header.
   * Sprint 65 Task 3.3: Helper method for REST API RBAC context extraction.
   *
   * @param rolesHeader - X-Roles header value (comma-separated string or array)
   * @returns Array of role strings
   */
  private parseRolesFromHeader(rolesHeader: any): string[] {
    if (!rolesHeader) {
      return [];
    }

    // Handle array (Express may parse as array if multiple headers)
    if (Array.isArray(rolesHeader)) {
      return rolesHeader.flatMap((r: any) => r.toString().split(',').map((s: string) => s.trim())).filter(Boolean);
    }

    // Handle comma-separated string
    return rolesHeader.toString().split(',').map((s: string) => s.trim()).filter(Boolean);
  }

  /**
   * Register MCP tools for tool and model registry access
   */
  private registerMcpTools(): void {
    // Tool registry tools

    // tool.list - List all tools with optional filtering
    this.registerTool(
      'tool.list',
      'List all tools in the registry with optional filtering',
      z.object({
        source: z.array(z.enum(['internal', 'mcp', 'composition'])).optional(),
        status: z.array(z.enum(['active', 'degraded', 'deprecated', 'disabled'])).optional(),
        category: z.string().optional(),
        tags: z.array(z.string()).optional(),
      }),
      async (args) => {
        if (!this.toolRegistry) {
          throw new Error('ToolRegistry not initialized');
        }

        const tools = await this.toolRegistry.queryTools(args);

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({ tools, count: tools.length }, null, 2),
          }],
        };
      }
    );

    // Sprint 71 (BL-012): tool.metrics - read execution metrics aggregates
    this.registerToolMetricsTool();

    // tool.get - Get single tool metadata
    this.registerTool(
      'tool.get',
      'Get metadata for a specific tool by ID',
      z.object({
        toolId: z.string().describe('Tool ID to retrieve'),
      }),
      async (args) => {
        if (!this.toolRegistry) {
          throw new Error('ToolRegistry not initialized');
        }

        const tool = await this.toolRegistry.getTool(args.toolId);

        if (!tool) {
          throw new Error(`Tool not found: ${args.toolId}`);
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify(tool, null, 2),
          }],
        };
      }
    );

    // Sprint 75 (BL-011): tool.explain - why a tool is, or is not, advertised on an endpoint
    this.registerAdvertisementExplainTool();

    // Model registry tools

    // model.list - List all models with optional filtering
    this.registerTool(
      'model.list',
      'List all models in the registry with optional filtering',
      z.object({
        provider: z.array(z.string()).optional(),
        tier: z.array(z.enum(['free', 'basic', 'premium', 'enterprise', 'deterministic', 'system'])).optional(),
        status: z.array(z.enum(['active', 'deprecated', 'disabled'])).optional(),
        capabilities: z.object({
          toolCalling: z.boolean().optional(),
          vision: z.boolean().optional(),
        }).optional(),
      }),
      async (args) => {
        if (!this.modelRegistry) {
          throw new Error('ModelRegistry not initialized');
        }

        const models = await this.modelRegistry.listModels(args);

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({ models, count: models.length }, null, 2),
          }],
        };
      }
    );

    // model.get - Get single model metadata
    this.registerTool(
      'model.get',
      'Get metadata for a specific model by ID',
      z.object({
        id: z.string().describe('Model ID to retrieve'),
      }),
      async (args) => {
        if (!this.modelRegistry) {
          throw new Error('ModelRegistry not initialized');
        }

        const model = await this.modelRegistry.getModel(args.id);

        if (!model) {
          throw new Error(`Model not found: ${args.id}`);
        }

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify(model, null, 2),
          }],
        };
      }
    );

    // Sprint 63: Tool/Model Management Tools

    // Sprint 72 (BL-007): the never-implemented `tool.import` MCP tool was removed. Imports are requests on
    // the bus (mcp.import.requested.v1 through api-gateway and event-router), authorized by mcp:import,
    // and no import-capable tool is offered to MCP clients (including the chat LLM).

    // tool.configure - Update tool configuration
    this.registerTool(
      'tool.configure',
      'Update configuration for a tool (RBAC, timeout, cost tier)',
      z.object({
        toolId: z.string().describe('Tool ID to update'),
        config: z.object({
          timeoutMs: z.number().optional().describe('Execution timeout in milliseconds'),
          maxRetryAttempts: z.number().optional().describe('Maximum retry attempts'),
          rbac: z.object({
            userRoles: z.object({
              required: z.array(z.string()).optional(),
              denied: z.array(z.string()).optional(),
            }).optional(),
            modelRoles: z.object({
              required: z.array(z.string()).optional(),
              denied: z.array(z.string()).optional(),
            }).optional(),
            modelTiers: z.object({
              allowed: z.array(z.string()).optional(),
              denied: z.array(z.string()).optional(),
            }).optional(),
          }).optional().describe('RBAC configuration'),
        }).describe('Configuration updates'),
      }),
      async (args) => {
        if (!this.toolRegistry) {
          throw new Error('ToolRegistry not initialized');
        }

        try {
          const updates: any = {};

          if (args.config.timeoutMs !== undefined || args.config.maxRetryAttempts !== undefined) {
            updates.config = {
              ...(args.config.timeoutMs !== undefined && { timeoutMs: args.config.timeoutMs }),
              ...(args.config.maxRetryAttempts !== undefined && {
                retryPolicy: { maxAttempts: args.config.maxRetryAttempts, backoffMs: 1000 }
              }),
            };
          }

          if (args.config.rbac) {
            updates.rbac = args.config.rbac;
          }

          await this.toolRegistry.updateTool(args.toolId, updates);
          // Sprint 71: the gateway caches tools for 5 minutes; apply the new config on the next call.
          this.toolGateway?.invalidateTools([args.toolId]);

          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({ success: true, toolId: args.toolId, updates }, null, 2),
            }],
          };
        } catch (err) {
          this.getLogger().error('tool.update_config.error', { error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
    );

    // model.register - Register a new model
    this.registerTool(
      'model.register',
      'Register a new model in the model registry',
      z.object({
        id: z.string().describe('Unique model identifier'),
        provider: z.string().describe('Model provider (openai, anthropic, ollama, bitbrat)'),
        displayName: z.string().describe('Human-readable model name'),
        description: z.string().optional().describe('Model description'),
        modelType: z.enum(['llm', 'rule-based', 'hybrid']).default('llm').describe('Model type'),
        roles: z.array(z.string()).optional().describe('Model roles'),
        tier: z.enum(['free', 'basic', 'premium', 'enterprise', 'deterministic', 'system']).describe('Model tier'),
        capabilities: z.object({
          toolCalling: z.boolean().describe('Supports tool/function calling'),
          vision: z.boolean().describe('Supports vision/image input'),
          streaming: z.boolean().default(false).describe('Supports streaming responses'),
          maxContextTokens: z.number().describe('Maximum context window size'),
          maxOutputTokens: z.number().describe('Maximum output tokens'),
        }).describe('Model capabilities'),
        trust: z.array(z.object({
          scope: z.string().describe('Trust scope (general, tool-use, etc.)'),
          scores: z.object({
            reliability: z.number().min(0).max(100).describe('Reliability score (0-100)'),
            fidelity: z.number().min(0).max(100).describe('Fidelity score (0-100)'),
            integrity: z.number().min(0).max(100).describe('Integrity score (0-100)'),
            calibration: z.number().min(0).max(100).describe('Calibration score (0-100)'),
          }),
        })).optional().describe('Trust scores per scope'),
        cost: z.object({
          inputTokenCost: z.number().describe('Cost per 1M input tokens (USD)'),
          outputTokenCost: z.number().describe('Cost per 1M output tokens (USD)'),
        }).optional().describe('Token costs'),
      }),
      async (args) => {
        if (!this.modelRegistry) {
          throw new Error('ModelRegistry not initialized');
        }

        try {
          // Sprint 63: Implement idempotent upsert logic
          // Check if model already exists
          const existing = await this.modelRegistry.getModel(args.id);

          if (existing) {
            // Update existing model
            const updates: any = {
              provider: args.provider,
              displayName: args.displayName,
              description: args.description,
              modelType: args.modelType,
              roles: args.roles || ['model'],
              tier: args.tier,
              capabilities: args.capabilities,
              trust: args.trust || [],
              cost: args.cost || { inputTokenCost: 0, outputTokenCost: 0 },
            };

            await this.modelRegistry.updateModel(args.id, updates);
          } else {
            // Register new model
            const model: any = {
              id: args.id,
              provider: args.provider,
              displayName: args.displayName,
              description: args.description,
              modelType: args.modelType,
              roles: args.roles || ['model'], // Sprint 63: Default to ['model'] if not provided
              tier: args.tier,
              capabilities: args.capabilities,
              trust: args.trust || [],
              cost: args.cost || { inputTokenCost: 0, outputTokenCost: 0 },
              toolPolicy: { allowedTools: [], deniedTools: [] },
              status: 'active' as const,
              registeredAt: new Date(),
              metrics: {
                totalRequests: 0,
                totalTokensUsed: 0,
                totalCostUSD: 0,
                avgResponseTimeMs: 0,
              },
            };

            await this.modelRegistry.registerModel(model);
          }

          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({ success: true, modelId: args.id }, null, 2),
            }],
          };
        } catch (err) {
          this.getLogger().error('model.register.error', { error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
    );

    // Observability tools (Sprint 59)

    // tool.invocations - Query Loki for tool metrics
    this.registerTool(
      'tool.invocations',
      'Query tool invocation metrics from Loki for a specific time range',
      z.object({
        toolId: z.string().describe('Tool ID to query metrics for'),
        timeRange: z.object({
          start: z.string().describe('Start time (ISO 8601)'),
          end: z.string().describe('End time (ISO 8601)'),
        }).describe('Time range for metrics query'),
      }),
      async (args) => {
        if (!this.toolObserver) {
          throw new Error('ToolObserver not initialized');
        }

        try {
          const metrics = await this.toolObserver.queryToolMetrics(
            args.toolId,
            args.timeRange
          );

          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify(metrics, null, 2),
            }],
          };
        } catch (err) {
          this.getLogger().error('tool.get_metrics.error', { error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
    );

    // model.metrics - Query Loki for model metrics
    this.registerTool(
      'model.metrics',
      'Query model invocation metrics from Loki for a specific time range',
      z.object({
        modelId: z.string().describe('Model ID to query metrics for'),
        timeRange: z.object({
          start: z.string().describe('Start time (ISO 8601)'),
          end: z.string().describe('End time (ISO 8601)'),
        }).describe('Time range for metrics query'),
      }),
      async (args) => {
        if (!this.toolObserver) {
          throw new Error('ToolObserver not initialized');
        }

        try {
          const metrics = await this.toolObserver.queryModelMetrics(
            args.modelId,
            args.timeRange
          );

          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify(metrics, null, 2),
            }],
          };
        } catch (err) {
          this.getLogger().error('model.get_metrics.error', { error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
    );

    // tool.trace - Trace request by correlationId
    this.registerTool(
      'tool.trace',
      'Trace all tool invocations for a specific request using its correlationId',
      z.object({
        correlationId: z.string().describe('Correlation ID to trace'),
      }),
      async (args) => {
        if (!this.toolObserver) {
          throw new Error('ToolObserver not initialized');
        }

        try {
          const events = await this.toolObserver.traceToolInvocation(args.correlationId);

          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({ correlationId: args.correlationId, events, count: events.length }, null, 2),
            }],
          };
        } catch (err) {
          this.getLogger().error('tool.trace_request.error', { error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
    );

    // tool.health - Get tool health status
    this.registerTool(
      'tool.health',
      'Get health status for a specific tool based on recent invocations and error rates',
      z.object({
        toolId: z.string().describe('Tool ID to check health for'),
        windowMs: z.number().optional().describe('Time window in milliseconds (default: 3600000 = 1 hour)'),
      }),
      async (args) => {
        if (!this.toolObserver) {
          throw new Error('ToolObserver not initialized');
        }

        try {
          const health = await this.toolObserver.getToolHealth(
            args.toolId,
            args.windowMs
          );

          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify(health, null, 2),
            }],
          };
        } catch (err) {
          this.getLogger().error('tool.get_health.error', { error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
    );

    // tool.refresh_health - Manually trigger health status update for all tools
    this.registerTool(
      'tool.refresh_health',
      'Manually trigger health status update for all registered tools',
      z.object({}),
      async () => {
        if (!this.healthUpdater) {
          throw new Error('HealthUpdater not initialized');
        }

        try {
          await this.healthUpdater.updateHealthStatus();

          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({ success: true, message: 'Health status updated for all tools' }, null, 2),
            }],
          };
        } catch (err) {
          this.getLogger().error('tool.refresh_health.error', { error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      }
    );

    // Sprint 65 Task 1.3: Composition Admin Tools
    // Ported from tool-gateway.ts for composition management via MCP

    // composition.register
    this.registerTool(
      'composition.register',
      `Register a new composition from YAML/JSON definition.

Steps name tools by the ID that 'composition.list_tools' returns (e.g. 'state.get'); the registry ID ('mcp:state.get') works too. Do not add a server name ('mcp:state-engine/state.get').

Example:
  steps:
    - id: read
      call: state.get
      with: { keys: ["example"] }

Returns composition metadata (id, name, version, contentHash, namespaces). If the result has a 'warning', the composition is stored but cannot be called yet: tell the user what the warning says.`,
      CompositionRegisterSchema,
      this.handleCompositionRegister.bind(this)
    );

    // composition.list
    this.registerTool(
      'composition.list',
      'List all registered compositions with optional filtering and pagination. Returns array of composition metadata.',
      CompositionListSchema,
      this.handleCompositionList.bind(this)
    );

    // composition.get
    this.registerTool(
      'composition.get',
      'Retrieve a specific composition by name and optional version (latest if omitted). Returns full composition definition.',
      CompositionGetSchema,
      this.handleCompositionGet.bind(this)
    );

    // composition.delete
    this.registerTool(
      'composition.delete',
      'Delete a specific composition version by name and version number. Returns deletion confirmation.',
      CompositionDeleteSchema,
      this.handleCompositionDelete.bind(this)
    );

    // composition.stats
    this.registerTool(
      'composition.stats',
      'Get composition registry statistics including total compositions, total versions, and compositions by name. Returns statistics object.',
      CompositionStatsSchema,
      this.handleCompositionStats.bind(this)
    );

    // composition.list_tools
    this.registerTool(
      'composition.list_tools',
      'List all available tools with CANONICAL IDs for use in compositions. Returns tools with their canonical IDs (without mcp_ prefix), descriptions, and input schemas. Use this to discover correct tool IDs when authoring compositions.',
      CompositionListToolsSchema,
      this.handleCompositionListTools.bind(this)
    );

    this.getLogger().info('tool_orchestrator.mcp_tools_registration_complete', { toolsRegistered: 19 });
  }

  /**
   * Load all tools from PostgreSQL registry into in-memory cache.
   * Called during service startup (async context available).
   *
   * Sprint 62: Task 1.1 - Implement Tool Cache and Eager Loading
   */
  private async loadToolsFromRegistry(): Promise<void> {
    if (!this.toolRegistry) {
      this.getLogger().warn('tool_orchestrator.no_registry', {
        message: 'ToolRegistry not initialized, skipping tool load'
      });
      return;
    }

    try {
      // Query ALL tools from PostgreSQL (no filters)
      const tools = await this.toolRegistry.queryTools({});

      this.toolCache = tools;

      this.getLogger().info('tool_orchestrator.tools_loaded', {
        count: tools.length,
        sources: [...new Set(tools.map(t => t.source))],
      });
    } catch (err) {
      this.getLogger().error('tool_orchestrator.tools_load_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      // Fail-open: Continue with empty cache
      this.toolCache = [];
    }
  }

  /**
   * Version of this service, as `bit.info` reports it (architecture.yaml project.version).
   */
  private ownServiceVersion(): string {
    try {
      const arch = (this.constructor as any).loadArchitectureYaml?.();
      return String(arch?.project?.version || '0.0.0');
    } catch {
      return '0.0.0';
    }
  }

  /**
   * Sprint 381 (BL-007, TA 5.2): the namespace resolver from architecture.yaml `toolNamespaces`, and the
   * TOOL_NAMESPACE_SYNC mode (off | report | apply; default report). A missing or invalid section is logged at error
   * and maps nothing (fail closed: functional tools go to unassigned/<service>); the service still starts.
   */
  private configureToolNamespaces(registry: ToolRegistry): void {
    const logger = this.getLogger();
    const loaded = loadToolNamespaces(Bit.loadArchitectureYaml());
    this.toolNamespaces = loaded;
    registry.setNamespaceResolver(loaded.resolver);
    if (loaded.status === 'ok') {
      logger.info('tool_orchestrator.tool_namespaces_loaded', { namespaces: Object.keys(loaded.section ?? {}).length, services: loaded.services.length });
    } else {
      logger.error('tool_orchestrator.tool_namespaces_unavailable', {
        status: loaded.status,
        issues: loaded.issues.slice(0, 20),
        effect: 'nothing is mapped: new functional tools go to unassigned/<service>; run `brat config validate`',
      });
    }
    const parsed = parseNamespaceSyncMode(process.env[TOOL_NAMESPACE_SYNC_ENV]);
    if (parsed.invalid !== undefined) {
      logger.warn('tool_orchestrator.namespace_sync_mode_invalid', { value: parsed.invalid, using: parsed.mode, allowed: ['off', 'report', 'apply'] });
    }
    this.namespaceSyncMode = parsed.mode;
    logger.info('tool_orchestrator.namespace_sync_mode', { mode: this.namespaceSyncMode });
  }

  /**
   * Sprint 381 (plan P-1, BL-008): runs the namespace sync over every row once at startup, then rebuilds
   * platform_tool_namespaces from the mapping. Each step is fail-open.
   * @returns announces the rewritten rows to connected clients (Sprint 384, BL-004); call it once the tools are served.
   */
  private async syncToolNamespacesAtStartup(): Promise<() => void> {
    if (!this.toolRegistry) return () => undefined;
    const rewritten: Parameters<NamespaceSyncObserver>[] = [];
    if (this.namespaceSyncMode !== 'off') {
      try {
        await this.toolRegistry.syncNamespaces(this.namespaceSyncMode, undefined, (...change) => rewritten.push(change));
      } catch (err) {
        this.getLogger().error('tool_orchestrator.namespace_sync_failed', { error: err instanceof Error ? err.message : String(err) });
      }
    }
    try {
      await this.toolRegistry.rebuildNamespaceTable({ section: this.toolNamespaces?.section, services: this.toolNamespaces?.services ?? [] });
    } catch (err) {
      this.getLogger().error('tool_orchestrator.namespace_table_rebuild_failed', { error: err instanceof Error ? err.message : String(err) });
    }
    return () => this.announceNamespaceChanges(rewritten);
  }

  /** Sprint 384 (BL-004): llm-bot re-lists its tools on these events; without them it kept the old set until a restart. */
  private announceNamespaceChanges(rewritten: Parameters<NamespaceSyncObserver>[]): void {
    this.toolGateway?.invalidateTools(rewritten.map(([row]) => row.id));
    for (const [row, changes] of rewritten) {
      void this.toolEvents?.publishFieldChanges(
        { id: row.id, origin: row.sourceMetadata?.mcpServer?.name },
        changes,
        { trigger: 'discovery', reason: 'namespaces follow architecture.yaml toolNamespaces' },
      );
    }
  }

  /**
   * Sprint 75 (BL-029, TA 5.4): give every own tool a registry row, `internal:tool-orchestrator/<name>`.
   *
   * - Rows are written through the document store, never `ToolRegistry.registerTool` (its duplicate check is by
   *   canonical name, and other Bits' rows already use `bit.info`). Rows of tools that no longer exist are deleted.
   * - Each own tool's handler is also registered in the gateway under its row ID, so `tools/call` through
   *   `/mcp/tool-orchestrator` or the REST endpoint executes it.
   * - `internal.tool.registered.v2` goes out for newly created rows only, as discovery does.
   * Fail-open: when anything here fails root still serves the own tools bare, only without a row to name.
   */
  private async syncOwnToolRowsAtStartup(): Promise<void> {
    const logger = this.getLogger();
    if (!this.toolRegistry || !this.documentStore) return;
    const registry = this.toolRegistry;
    const documentStore = this.documentStore;
    const registered: Array<[string, { description: string; schema: any; handler: (args: any, extra?: any) => Promise<any> }]> =
      Array.from(((this as any).registeredTools as Map<string, any>).entries());

    try {
      const result = await syncOwnToolRows({
        tools: registered.map(([name, tool]) => [name, { description: tool.description, schema: tool.schema }] as const),
        serviceVersion: this.ownServiceVersion(),
        resolver: registry.getNamespaceResolver(),
        store: {
          listOwn: async () => (await registry.queryTools({ source: ['internal'] })).filter((row) => isOwnToolRow(row)),
          put: (row) => documentStore.set(TOOL_REGISTRY_COLLECTION, row.id, row),
          merge: (id, updates) => registry.updateTool(id, updates),
          remove: (id) => registry.deleteTool(id, { reason: 'own tool is no longer registered', trigger: 'discovery', removedBy: this.serviceName }),
        },
      });

      for (const [name, tool] of registered) {
        if (result.withRow.includes(name)) {
          this.toolGateway?.registerInternalTool(ownToolRowId(name), ownToolGatewayHandler(tool) as any);
        }
      }
      for (const row of result.created) void this.toolEvents?.publishRegistered(row, { trigger: 'discovery' });

      const summary = {
        ownTools: registered.length,
        created: result.created.length,
        updated: result.updated.length,
        updatedFields: result.updated.map((u) => `${u.id}: ${u.fields.join(',')}`),
        unchanged: result.unchanged.length,
        deleted: result.deleted,
        skipped: result.skipped,
      };
      if (result.skipped.length > 0) logger.warn('tool_orchestrator.own_tool_rows.synced_with_skips', summary);
      else logger.info('tool_orchestrator.own_tool_rows.synced', summary);
    } catch (err) {
      logger.warn('tool_orchestrator.own_tool_rows.sync_failed', {
        error: err instanceof Error ? err.message : String(err),
        message: 'Own tools are still served bare on root, without a registry row.',
      });
    }
  }

  /**
   * Load all compositions from PostgreSQL and register them as MCP tools.
   * Sprint 65 Task 1.3: Composition loading on startup
   */
  private async loadCompositions(): Promise<void> {
    if (!this.compositionRegistry) {
      this.getLogger().debug('tool_orchestrator.compositions.skipped', {
        reason: 'Composition subsystem not enabled',
      });
      return;
    }

    try {
      const compositions = await this.compositionRegistry.list();
      this.getLogger().info('tool_orchestrator.compositions.loaded', {
        count: compositions.length,
        names: compositions.map((c) => c.name),
      });

      // One tool per name, from the latest version: that is the version a call runs.
      const latest = new Map<string, (typeof compositions)[number]>();
      for (const record of compositions) {
        const seen = latest.get(record.name);
        if (!seen || record.version > seen.version) latest.set(record.name, record);
      }
      let registered = 0;
      for (const record of latest.values()) {
        try {
          await this.registerCompositionTool(record.compiled);
          registered++;
        } catch {
          // Logged by registerCompositionTool; one bad composition must not stop the others or startup.
        }
      }

      this.getLogger().info('tool_orchestrator.compositions.registered', {
        count: registered,
      });
    } catch (err) {
      this.getLogger().error('tool_orchestrator.compositions.load_failed', {
        error: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
      // Graceful degradation: Don't fail startup if compositions can't be loaded
    }
  }

  /**
   * The registry ID a composition step means. Authors may write the canonical name ("state.get", as
   * composition.list_tools shows it) or the registry ID ("mcp:state.get"); the compiler accepts both, and the gateway
   * finds tools by registry ID only. An exact ID wins. An unknown name is returned unchanged, so the error names it.
   */
  private stepToolId(name: string): string {
    const ids = [name, `mcp:${name}`, `mcp_${name}`];
    return ids.find((id) => this.toolCache.some((t) => t.id === id)) ?? name;
  }

  /**
   * Register a composition as an MCP tool in the ToolRegistry.
   * Sprint 65 Task 1.3: Composition tool registration
   * Sprint 384 (BL-001): throws when the registry write fails (it used to log and return, so composition.register
   * reported success). A re-registration keeps namespaces a person assigned.
   */
  private async registerCompositionTool(composition: any): Promise<{ row: ToolRegistryDocument; previous: ToolRegistryDocument | null }> {
    const toolId = composition.metadata.name;
    const description = composition.metadata.description || `Composition: ${toolId}`;
    const jsonSchema = composition.spec.inputSchema;

    try {
      // Register in ToolRegistry (PostgreSQL-backed)
      const now = new Date().toISOString();
      const previous = await this.toolRegistry!.getTool(toolId);
      const manual = previous?.namespaceAssignment === MANUAL_NAMESPACE_ASSIGNMENT;
      const row: ToolRegistryDocument = {
        ...(manual && { namespaceAssignment: MANUAL_NAMESPACE_ASSIGNMENT, namespaces: previous!.namespaces }),
        id: toolId,
        canonicalName: toolId,
        description,
        inputSchema: jsonSchema,
        source: 'composition',
        status: 'active',
        sourceMetadata: {
          composition: {
            toolIds: composition.spec.steps?.map((s: any) => s.call).filter(Boolean).map((call: string) => this.stepToolId(call)) || [],
            strategy: composition.spec.strategy || 'sequential',
          },
        },
        config: {
          timeoutMs: composition.metadata.timeoutMs || 60000, // 1 minute default
          retryPolicy: {
            maxAttempts: 3,
            backoffMs: 1000,
          },
        },
        rbac: {
          userRoles: {
            required: composition.metadata.rbac?.userRoles?.required || [],
            denied: composition.metadata.rbac?.userRoles?.denied || [],
          },
          modelRoles: {
            required: composition.metadata.rbac?.modelRoles?.required || [],
            denied: composition.metadata.rbac?.modelRoles?.denied || [],
          },
          modelTiers: {
            allowed: composition.metadata.rbac?.modelTiers?.allowed || [],
            denied: composition.metadata.rbac?.modelTiers?.denied || [],
          },
        },
        health: {
          status: 'healthy',
        },
        tags: composition.metadata.tags || [],
        relatedTools: [],
        importedAt: composition.createdAt || now,
        lastUpdatedAt: composition.updatedAt || now,
      } as ToolRegistryDocument;
      await this.toolRegistry!.registerTool(row);

      this.getLogger().debug('tool_orchestrator.composition.registered', {
        toolId,
        version: composition.metadata.version,
        hasInputSchema: !!jsonSchema,
      });
      return { row, previous };
    } catch (err) {
      this.getLogger().error('tool_orchestrator.composition.registration_failed', {
        toolId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  /**
   * Sprint 384 (BL-001): write a composition's registry row and make the change visible now: reload the tool cache
   * the MCP endpoints serve from, drop the gateway's cached row (its step list is what calls are checked against),
   * and tell connected clients (they refresh on tool.*.v2 events).
   */
  private async publishCompositionTool(composition: any): Promise<ToolRegistryDocument> {
    const { row, previous } = await this.registerCompositionTool(composition);
    this.toolGateway?.invalidateTools([row.id]);
    await this.loadToolsFromRegistry();
    if (!previous) {
      void this.toolEvents?.publishRegistered(row, { trigger: 'admin' });
      return row;
    }
    const changes = (['description', 'inputSchema'] as const)
      .filter((field) => !sameJson(previous[field], row[field]))
      .map((field) => ({ field, oldValue: previous[field], newValue: row[field] }));
    void this.toolEvents?.publishFieldChanges({ id: row.id }, changes, { trigger: 'admin', reason: 'composition version changed' });
    return row;
  }


  /**
   * Get all tools from in-memory cache (synchronous).
   * Used by getMcpServer() to serve aggregated tools via MCP.
   *
   * Sprint 62: Task 1.1 - Implement Tool Cache and Eager Loading
   */
  private getAllToolsFromRegistry(): ToolRegistryDocument[] {
    return this.toolCache;
  }

  /**
   * Tools offered to MCP clients (tools/list): active, degraded, and Bit-stopped deprecations.
   * Rules and rationale: isServableTool (modules/lifecycle/tool-status-policy.ts).
   */
  private servableTools(tools: ToolRegistryDocument[]): ToolRegistryDocument[] {
    return tools.filter(isServableTool);
  }

  /**
   * Clean inputSchema to conform to MCP protocol requirements.
   *
   * Sprint 61: MCP SDK v2.0 enforces strict schema validation.
   * Zod to JSON Schema conversion produces extra fields ($schema, definitions, $defs)
   * that violate the protocol and cause INVALID_RESULT errors.
   *
   * This method strips non-compliant fields and ensures type is "object".
   *
   * Sprint 62: Task 1.3 - Implement cleanInputSchema() for MCP Compliance
   */
  private cleanInputSchema(inputSchema: any): any {
    const cleanSchema: any = { type: 'object' };

    if (!inputSchema || typeof inputSchema !== 'object') {
      return cleanSchema;
    }

    // Only copy MCP-compliant fields
    if (inputSchema.type === 'object') {
      cleanSchema.type = 'object';
    }

    if (inputSchema.properties) {
      cleanSchema.properties = inputSchema.properties;
    }

    if (inputSchema.required) {
      cleanSchema.required = inputSchema.required;
    }

    // Preserve additionalProperties if present (MCP allows catchall)
    if ('additionalProperties' in inputSchema) {
      cleanSchema.additionalProperties = inputSchema.additionalProperties;
    }

    return cleanSchema;
  }

  /**
   * Override base class getMcpServer() to serve aggregated tools from PostgreSQL registry.
   *
   * Problem: Base class only serves tools from this.registeredTools (tool-orchestrator's admin tools).
   * Solution: Load aggregated tools from PostgreSQL ToolRegistry and serve them via MCP.
   *
   * Context: Sprint 61 - Same issue as tool-gateway. Tool-orchestrator stores aggregated tools in
   * PostgreSQL but wasn't exposing them via MCP, only exposing admin tools (tool.list, model.list, etc.).
   *
   * Sprint 62: Task 1.2 - Override getMcpServer() for Aggregation
   *
   * Critical: Without this override, MCP clients only see tool-orchestrator's own tools
   * (bit.*, tool.*, model.*), not the aggregated tools from upstream services.
   */
  protected getMcpServer(): McpServer {
    try {
      const logger = this.getLogger();
      const baseThis = this as any; // Access private members from base class

      // Load servable tools (see servableTools) from the PostgreSQL registry cache (not just admin tools)
      // CRITICAL: This must include tools from all registered MCP servers and Bits
      // Sprint 75 (BL-029): the rows of the service's own tools are not registry tools here: root serves those bare,
      // below, and the plan names their row in `_meta` (rootPlanInputs, also used by the explanation).
      const ownToolNames: string[] = Array.from(baseThis.registeredTools.keys() as Iterable<string>);
      const { registryTools: allTools, ownTools: plannedOwnTools } = rootPlanInputs(
        this.getAllToolsFromRegistry(), ownToolNames, isServableTool,
      );

      // Sprint 66 FIX: Limit tools/list response to prevent SSE write buffer overflow
      // Problem: Returning all 504 tools causes EINVAL (write buffer exceeded) and service crash
      // Solution: Limit to MCP_MAX_TOOLS_LIST (default: 200); Sprint 75 (BL-027) orders admin, then domain, then platform tools
      const maxToolsLimit = parseInt(process.env.MCP_MAX_TOOLS_LIST || '200', 10);

      // Sprint 75 (BL-009, TA 5.1): the advertisement builder decides names, selection, order and omissions
      // (admin, then domain, then platform tools, first `cap` of them; own tools bare after the registry tools, outside the cap).
      const ownToolsByAdvertisedName = new Map<string, [string, any]>();
      for (const [ownName, ownTool] of baseThis.registeredTools.entries()) {
        // Sprint 381: keyed by the name the plan gives an own tool (bit.* qualified with tool-orchestrator).
        const advertised = ownToolAdvertisedName(ownName, OWN_SERVICE).name;
        if (!ownToolsByAdvertisedName.has(advertised)) ownToolsByAdvertisedName.set(advertised, [ownName, ownTool]);
      }
      const plan = planAdvertisements({
        scope: { kind: 'root', cap: maxToolsLimit },
        registryTools: allTools,
        ownTools: plannedOwnTools,
      });
      const registryToolsById = new Map(allTools.map((t) => [t.id, t] as const));
      const registryAdvertised = plan.advertised.filter((a) => a.origin === 'registry').length;

      logger.debug('mcp_server.initializing', {
        service: 'tool-orchestrator',
        totalTools: allTools.length,
        toolsToRegister: registryAdvertised,
        maxToolsLimit,
        toolsExcluded: plan.omitted.length,
        ownTools: baseThis.registeredTools.size,
      });
      this.logAdvertisementPlan('root /mcp', plan, registryToolsById);

      // Sprint 75 (BL-027, TA 5.3): root serves admin, then domain, then platform tools up to the cap. Saying so at
      // warn level (once per interval; the list is built on every request) is what tells an operator that part of the
      // registry is not on root. Per-Bit control-plane tools stay reachable on that Bit's /mcp/<namespace> endpoint.
      const capSummary = summariseRootCap(allTools, plan, maxToolsLimit);
      if (capSummary && this.rootCapWarner.shouldWarn('root', capSummary.omitted + 1)) {
        logger.warn('mcp_server.root_cap_applied', {
          ...capSummary,
          setting: 'MCP_MAX_TOOLS_LIST',
          repeatsAfterMs: this.rootCapWarner.intervalMs,
          message: 'Root /mcp serves admin tools, then domain tools, then platform tools, up to the cap; the rest are not advertised here.',
        });
      }

      // Create MCP server
      const server = new McpServer(
        { name: 'tool-orchestrator', version: '1.0.0' },
        { capabilities: { tools: registryAdvertised > 0 ? {} : undefined } }
      );

      // Register aggregated tools from PostgreSQL registry (NOT this.registeredTools), exactly as planned
      for (const entry of plan.advertised) {
        if (entry.origin !== 'registry') continue; // own tools follow below
        const tool = registryToolsById.get(entry.toolId as string) as ToolRegistryDocument;
        const toolName = entry.name;
        try {
          // Sprint 63: CRITICAL FIX - Omit inputSchema for aggregated tools
          //
          // Problem: Tools loaded from PostgreSQL have inputSchema in JSON Schema format,
          // but MCP SDK v2.0 requires Zod schemas or "raw Zod shapes". Passing JSON Schema
          // causes error: "inputSchema must be a Standard Schema (e.g. z.object({...}))"
          //
          // Solution: Omit inputSchema parameter entirely. The MCP SDK will accept any
          // arguments without strict validation. This is acceptable for aggregated tools
          // because validation happens at the source service (the tool's origin Bit).
          //
          // Note: cleanInputSchema() method is now unused but kept for potential future use.

          // Sprint 66 FIX: Preserve namespace when exposing tools via MCP (names built by the advertisement
          // builder, so McpBridge qualifies them once: reflex.list becomes mcp:reflex.list, not mcp:mcp_reflex.list).

          server.registerTool(toolName, {
            description: tool.description || `Tool: ${tool.id}`,
            // Sprint 71 (BL-020/BL-021): advertises the stored schema so the LLM sees the parameters, and
            // gives the SDK a schema so it hands over the arguments. Validation stays with the source Bit.
            inputSchema: registryToolInputSchema(tool.inputSchema) as any,
            // Sprint 75 (BL-010, TA 5.2): which registry row this name belongs to; admin-ui reads it, never the name.
            _meta: buildRegistryMeta(tool.id, entry.derivation),
          }, async (args: any, ctx: any) => {
            // With an inputSchema the SDK calls (args, ctx). (HOTFIX 7's (ctx)-only shape is the schema-less
            // case, in which @modelcontextprotocol/server 2.0.0 passes no arguments at all.)
            const serverContext = ctx;
            const meta = serverContext?.mcpReq?._meta;
            const toolArgs = args ?? {};

            // Sprint 65 DEBUG: Log what we're receiving
            logger.debug('mcp_server.tool_call.raw_params', {
              toolId: tool.id,
              hasServerContext: !!serverContext,
              serverContextKeys: serverContext ? Object.keys(serverContext) : [],
              hasMcpReq: !!serverContext?.mcpReq,
              mcpReqKeys: serverContext?.mcpReq ? Object.keys(serverContext.mcpReq) : [],
              hasMeta: !!meta,
              metaKeys: meta ? Object.keys(meta) : [],
              toolArgsKeys: Object.keys(toolArgs),
              // Sprint 74 (BL-011): ties the argument names to one request.
              correlationId: meta?.correlationId,
            });

            const combinedExtra: any = {
              userId: meta?.userId || serverContext?.http?.req?.headers.get('x-user-id') || 'anonymous',
              userRoles: meta?.userRoles || serverContext?.http?.req?.headers.get('x-roles')?.split(',') || [],
              sessionId: meta?.sessionId,
              correlationId: meta?.correlationId,
            };

            // Only include modelId if present in _meta (don't use invalid fallback)
            if (meta?.modelId) {
              combinedExtra.modelId = meta.modelId;
            }

            logger.debug('mcp_server.tool_call', {
              toolId: tool.id,
              exposedToolName: toolName,
              userId: combinedExtra.userId,
              modelId: combinedExtra.modelId,
              metaSource: meta ? 'mcpReq._meta' : 'http.headers',
            });

            // Execute tool through ToolGateway
            if (!this.toolGateway) {
              throw new Error('ToolGateway not initialized');
            }

            return await this.traceMcpOperation(
              `tool:${tool.id}`,
              async () => {
                const result = await this.toolGateway!.execute(tool.id, toolArgs, combinedExtra as any);
                // ToolResult is compatible with CallToolResult structure
                return result as any;
              },
              combinedExtra
            );
          });
        } catch (toolErr: any) {
          logger.error('mcp_server.tool_registration_failed', {
            tool: tool.id,
            error: toolErr.message,
            stack: toolErr.stack,
          });
          throw new Error(`Failed to register tool "${tool.id}": ${toolErr.message}`);
        }
      }

      // Sprint 63: CRITICAL FIX - Also register tool-orchestrator's own admin tools (model.register,
      // tool.configure, ...). The plan lists them bare and sanitised after the registry tools, and leaves
      // out those a registry tool already took (by name, or by ID: the rule the service has always applied).
      logger.debug('mcp_server.registering_own_tools', {
        totalOwnTools: baseThis.registeredTools.size,
        advertisedOwnTools: plan.advertised.filter((a) => a.origin === 'own').length,
      });

      for (const entry of plan.advertised) {
        if (entry.origin !== 'own') continue;
        const [name, tool] = ownToolsByAdvertisedName.get(entry.name) as [string, any];
        const sanitizedName = entry.name;
        try {
          if (sanitizedName !== name) {
            logger.debug('mcp_server.direct_tool_name_sanitized', {
              originalName: name,
              sanitizedName: sanitizedName,
            });
          }

          logger.debug('mcp_server.registering_tool', {
            name: sanitizedName,
            originalName: name,
            hasHandler: !!tool.handler,
            hasSchema: !!tool.schema,
          });

          server.registerTool(sanitizedName, {
            description: tool.description,
            inputSchema: tool.schema, // These are Zod schemas - safe to pass
            // Sprint 75 (BL-029, TA 5.2): an own tool that has a registry row names it; one without a row carries no key.
            ...(entry.toolId !== undefined && { _meta: buildRegistryMeta(entry.toolId, entry.derivation) }),
          }, async (args: any, ctx: any) => {
            // Sprint 71 (BL-020): with an inputSchema the SDK calls (validatedArgs, ctx). This read the
            // arguments from the first parameter as if it were the context, so every own tool ran with {}.
            const serverContext = ctx;
            const meta = serverContext?.mcpReq?._meta;
            const toolArgs = args ?? {};

            // Sprint 74 (BL-010): key names only, never values, as on the registry-tool path
            // (mcp_server.tool_call.raw_params).
            // Sprint 74 (BL-011): the correlationId ties the argument names to one request.
            const correlationId = meta?.correlationId || serverContext?.http?.req?.headers.get('x-correlation-id');
            logger.debug('mcp_server.tool_handler_invoked', {
              toolName: name,
              correlationId,
              hasMeta: !!meta,
              hasArgs: Object.keys(toolArgs).length > 0,
              toolArgsKeys: Object.keys(toolArgs),
            });

            const combinedExtra: any = {
              userId: meta?.userId || serverContext?.http?.req?.headers.get('x-user-id'),
              userRoles: meta?.userRoles || serverContext?.http?.req?.headers.get('x-roles'),
              correlationId,
              sessionId: meta?.sessionId || serverContext?.http?.req?.headers.get('x-session-id'),
            };

            // Only include modelId if present in _meta (don't use invalid fallback or undefined)
            if (meta?.modelId) {
              combinedExtra.modelId = meta.modelId;
            }

            return await this.traceMcpOperation(`tool:${name}`, () => tool.handler(toolArgs, combinedExtra), combinedExtra);
          });
          logger.debug('mcp_server.tool_registered_successfully', { name });
        } catch (toolErr: any) {
          logger.error('mcp_server.tool_registration_failed', {
            tool: name,
            error: toolErr.message,
            stack: toolErr.stack,
          });
          throw new Error(`Failed to register tool "${name}": ${toolErr.message}`);
        }
      }

      // Register resources and prompts from base class (no change)
      for (const [uri, resource] of baseThis.registeredResources.entries()) {
        server.registerResource(resource.name, uri, {
          description: resource.description,
        }, async (uriParam, ctx) => {
          return await baseThis.handleResourceRead(resource, uriParam, ctx);
        });
      }

      for (const [name, prompt] of baseThis.registeredPrompts.entries()) {
        server.registerPrompt(prompt.name, {
          description: prompt.description,
          argsSchema: prompt.args && prompt.args.length > 0 ? prompt.args as any : undefined,
        }, async (promptArgs, ctx) => {
          return await baseThis.handlePromptGet(prompt, promptArgs, ctx);
        });
      }

      logger.info('mcp_server.initialized_with_aggregation', {
        aggregatedTools: allTools.length,
        ownTools: baseThis.registeredTools.size,
        totalTools: allTools.length + baseThis.registeredTools.size,
      });

      return server;
    } catch (err: any) {
      this.getLogger().error('mcp_server.initialization_failed', {
        service: 'tool-orchestrator',
        error: err.message,
        stack: err.stack,
      });
      throw err;
    }
  }

  /**
   * Create MCP server filtered by namespace(s).
   *
   * Sprint 68: Dynamic MCP Endpoint Routing (Task 2.3.1)
   *
   * @param namespaces - Array of namespace paths to include (empty = all tools)
   * @param options.includeSubnamespaces - If true, use prefix matching (default: true)
   * @returns MCP server with filtered tool list
   *
   * @example
   * ```typescript
   * // All platform tools (including sub-namespaces)
   * const server = await getMcpServerForNamespaces(['platform'], { includeSubnamespaces: true });
   *
   * // Exact namespace match only
   * const server = await getMcpServerForNamespaces(['platform/admin'], { includeSubnamespaces: false });
   *
   * // Legacy behavior (all tools, 200-tool limit)
   * const server = await getMcpServerForNamespaces([], { includeSubnamespaces: false });
   * ```
   */
  protected async getMcpServerForNamespaces(
    namespaces: string[],
    options: { includeSubnamespaces?: boolean } = {}
  ): Promise<McpServer> {
    const logger = this.getLogger();
    const includeSubnamespaces = options.includeSubnamespaces ?? true;

    if (namespaces.length === 0) {
      // Root /mcp is served by getMcpServer() (the base class route answers it before this service's routes).
      throw new Error('getMcpServerForNamespaces requires at least one namespace; root /mcp is getMcpServer()');
    }
    if (!this.toolRegistry) {
      throw new Error('ToolRegistry not initialized');
    }

    // Query tools by namespace(s): prefix matching includes sub-namespaces, exact matching does not
    const tools: ToolRegistryDocument[] = this.servableTools(
      includeSubnamespaces
        ? await this.toolRegistry.queryToolsByNamespacePrefix(namespaces)
        : await this.toolRegistry.queryToolsByNamespaces(namespaces)
    );

    // Sprint 74 (BL-012, D8): namespace endpoints have no cap (root /mcp has MCP_MAX_TOOLS_LIST).
    // Warn only: the list is served complete and in the same order. The list is built on every
    // request, so the warning is limited to once per namespace per interval.
    if (this.namespaceToolCountWarner?.shouldWarn(namespaces.join(','), tools.length)) {
      logger.warn('mcp_server.namespace_tool_count_above_threshold', {
        namespaces,
        toolCount: tools.length,
        threshold: this.namespaceToolCountWarner.threshold,
        setting: 'MCP_NAMESPACE_TOOL_COUNT_WARN',
        repeatsAfterMs: this.namespaceToolCountWarner.intervalMs,
        message: 'This namespace endpoint serves more tools than the threshold; none was dropped.',
      });
    }

    logger.info('mcp_server.namespace_filter', {
      namespaces,
      toolCount: tools.length,
      includeSubnamespaces,
      maxToolsLimit: 'none',
    });

    // Create MCP server with filtered tools
    const serverName = `tool-orchestrator-${namespaces.join(',')}`;

    const server = new McpServer(
      { name: serverName, version: '1.0.0' },
      { capabilities: { tools: tools.length > 0 ? {} : undefined } }
    );

    const baseThis = this as any; // Access private members from base class

    // Sprint 75 (BL-009, TA 5.1): the advertisement builder decides names and omissions (own tools are root only).
    const scope: EndpointScope = { kind: 'namespace', paths: namespaces };
    const plan = planAdvertisements({ scope, registryTools: tools, ownTools: [] });
    const toolsById = new Map(tools.map((t) => [t.id, t] as const));
    this.logAdvertisementPlan(`/mcp/${namespaces.join(',')}`, plan, toolsById);

    // Register the planned tools
    for (const entry of plan.advertised) {
      const tool = toolsById.get(entry.toolId as string) as ToolRegistryDocument;
      const toolName = entry.name;
      try {
        server.registerTool(toolName, {
          description: tool.description || `Tool: ${tool.id}`,
          inputSchema: registryToolInputSchema(tool.inputSchema) as any, // Sprint 71 (BL-020/BL-021)
          _meta: buildRegistryMeta(tool.id, entry.derivation), // Sprint 75 (BL-010, TA 5.2)
        }, async (args: any, ctx: any) => {
          // Execute tool via tool gateway
          return await this.executeToolById(tool.id, args, ctx);
        });

      } catch (toolErr: any) {
        logger.error('mcp_server.tool_registration_failed', {
          toolId: tool.id,
          error: toolErr.message,
        });
      }
    }

    // Register resources and prompts from base class
    for (const [uri, resource] of baseThis.registeredResources.entries()) {
      server.registerResource(resource.name, uri, {
        description: resource.description,
      }, async (uriParam: any, ctx: any) => {
        return await baseThis.handleResourceRead(resource, uriParam, ctx);
      });
    }

    for (const [name, prompt] of baseThis.registeredPrompts.entries()) {
      server.registerPrompt(prompt.name, {
        description: prompt.description,
        argsSchema: prompt.args && prompt.args.length > 0 ? prompt.args as any : undefined,
      }, async (promptArgs: any, ctx: any) => {
        return await baseThis.handlePromptGet(prompt, promptArgs, ctx);
      });
    }

    logger.info('mcp_server.namespace_server_initialized', {
      serverName,
      toolCount: tools.length,
      namespaces,
    });

    return server;
  }

  /**
   * Log what an endpoint's plan left out (debug, once per server build) and which names were shortened.
   * Sprint 75 (BL-009): one place for the logging the two serving paths used to do inline.
   */
  private logAdvertisementPlan(
    endpoint: string,
    plan: AdvertisementPlan,
    toolsById: Map<string, ToolRegistryDocument>,
  ): void {
    const logger = this.getLogger();
    for (const omission of plan.omitted) {
      logger.debug('mcp_server.tool_omitted', { endpoint, toolId: omission.toolId, reason: omission.reason });
    }
    // Sprint 381: names no longer depend on namespaces, so only the 128-character guard can shorten one.
    for (const entry of plan.advertised) {
      if (entry.origin !== 'registry' || entry.derivation !== 'truncated') continue;
      const tool = toolsById.get(entry.toolId as string);
      logger.warn('mcp_server.tool_name_truncated', { endpoint, toolId: entry.toolId, canonicalName: tool?.canonicalName, exposedAs: entry.name });
    }
  }

  /**
   * Execute a tool by ID via tool gateway.
   * Helper method for namespace-filtered MCP servers.
   *
   * Sprint 68: Dynamic MCP Endpoint Routing
   */
  private async executeToolById(toolId: string, args: any, ctx: any): Promise<any> {
    // Sprint 71 (BL-020): tools are registered with registryToolInputSchema(), so the SDK calls (args, ctx).
    const serverContext = ctx;
    const meta = serverContext?.mcpReq?._meta;
    const toolArgs = args ?? {};

    // Sprint 74 (BL-010): toolArgsKeys shows which arguments arrived (key names only, never
    // values), as mcp_server.tool_call.raw_params does on root /mcp.
    // Sprint 74 (BL-011): the correlationId ties the argument names to one request, so a check can
    // ask "which arguments arrived for this chat message".
    const correlationId = meta?.correlationId || serverContext?.http?.req?.headers.get('x-correlation-id');
    this.getLogger().debug('mcp_server.tool_execution_via_namespace_endpoint', {
      toolId,
      correlationId,
      hasMeta: !!meta,
      hasArgs: Object.keys(toolArgs).length > 0,
      toolArgsKeys: Object.keys(toolArgs),
    });

    const combinedExtra: any = {
      userId: meta?.userId || serverContext?.http?.req?.headers.get('x-user-id'),
      userRoles: meta?.userRoles || serverContext?.http?.req?.headers.get('x-roles'),
      correlationId,
      sessionId: meta?.sessionId || serverContext?.http?.req?.headers.get('x-session-id'),
    };

    if (meta?.modelId) {
      combinedExtra.modelId = meta.modelId;
    }

    // Execute tool via tool gateway
    if (!this.toolGateway) {
      throw new Error('ToolGateway not initialized');
    }

    return await this.traceMcpOperation(
      `tool:${toolId}`,
      () => this.toolGateway!.execute(toolId, toolArgs, combinedExtra),
      combinedExtra
    );
  }

  /**
   * Sprint 65 Task 1.3 Phase 2: Composition Admin Tool Handlers
   * Ported from tool-gateway.ts for composition management
   */

  /**
   * Handle composition.register tool invocation.
   * Registers a new composition from YAML/JSON definition.
   */
  private async handleCompositionRegister(
    args: CompositionRegisterArgs,
    extra?: { sessionId?: string; userRoles?: string[] }
  ): Promise<any> {
    const logger = this.getLogger();

    if (!this.compositionsEnabled || !this.compositionRegistry) {
      return {
        content: [
          {
            type: 'text',
            text: 'Error: Composition subsystem not enabled (PostgreSQL not available)',
          },
        ],
        isError: true,
      };
    }

    logger.debug('composition_admin.register.start', {
      name: args.definition.metadata.name,
      sessionId: extra?.sessionId,
    });

    try {
      // Register composition (same logic as REST POST /v1/compositions)
      // Cast to any because Zod schema uses z.string() for apiVersion but type requires literal "mcp-compose/v1"
      const name = args.definition.metadata.name;
      const before = await this.compositionRegistry.listVersions(name);
      const compiled = await this.compositionRegistry.register(args.definition as any);

      // Register as MCP tool in ToolRegistry. The tool always describes the latest version, which is the one a call
      // runs; an older version's content registered again (deduplicated) must not replace it.
      let row: ToolRegistryDocument;
      try {
        row = await this.publishCompositionTool((await this.compositionRegistry.get(name)) ?? compiled);
      } catch (err) {
        // No tool, so no new version either: otherwise a refused registration would stay stored.
        if (!before.some((record) => record.id === compiled.id)) {
          await this.compositionRegistry.delete(name, compiled.metadata.version!);
        }
        throw err;
      }

      logger.info('composition_admin.register.success', {
        name: compiled.metadata.name,
        version: compiled.metadata.version,
        id: compiled.id,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                id: compiled.id,
                name: compiled.metadata.name,
                version: compiled.metadata.version,
                contentHash: compiled.contentHash,
                namespaces: row.namespaces,
                ...(isUnassigned(row.namespaces) && {
                  warning: `Stored, but calls are refused until "composition:${name}" is listed in a capability of architecture.yaml toolNamespaces`,
                }),
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err) {
      logger.error('composition_admin.register.error', {
        error: err instanceof Error ? err.message : String(err),
      });

      return {
        content: [
          {
            type: 'text',
            text: `Error: ${err instanceof Error ? err.message : 'Failed to register composition'}`,
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Handle composition.list tool invocation.
   * Lists all registered compositions with optional filtering.
   */
  private async handleCompositionList(
    args: CompositionListArgs,
    extra?: { sessionId?: string; userRoles?: string[] }
  ): Promise<any> {
    const logger = this.getLogger();

    if (!this.compositionsEnabled || !this.compositionRegistry) {
      return {
        content: [
          {
            type: 'text',
            text: 'Error: Composition subsystem not enabled (PostgreSQL not available)',
          },
        ],
        isError: true,
      };
    }

    logger.debug('composition_admin.list.start', {
      filter: args.filter,
      sessionId: extra?.sessionId,
    });

    try {
      // List compositions (same logic as REST GET /v1/compositions)
      const compositions = await this.compositionRegistry.list();

      // Apply optional filters
      let filtered = compositions;

      if (args.filter?.name) {
        filtered = filtered.filter((c) => c.name === args.filter!.name);
      }

      // Apply pagination
      const offset = args.offset || 0;
      const limit = args.limit || filtered.length;
      const paginated = filtered.slice(offset, offset + limit);

      const result = {
        compositions: paginated.map((c) => ({
          id: c.id,
          name: c.name,
          version: c.version,
          contentHash: c.contentHash,
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
        })),
        total: filtered.length,
      };

      logger.debug('composition_admin.list.success', {
        total: result.total,
        returned: result.compositions.length,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (err) {
      logger.error('composition_admin.list.error', {
        error: err instanceof Error ? err.message : String(err),
      });

      return {
        content: [
          {
            type: 'text',
            text: `Error: ${err instanceof Error ? err.message : 'Failed to list compositions'}`,
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Handle composition.get tool invocation.
   * Retrieves a specific composition by name and optional version.
   */
  private async handleCompositionGet(
    args: CompositionGetArgs,
    extra?: { sessionId?: string; userRoles?: string[] }
  ): Promise<any> {
    const logger = this.getLogger();

    if (!this.compositionsEnabled || !this.compositionRegistry) {
      return {
        content: [
          {
            type: 'text',
            text: 'Error: Composition subsystem not enabled (PostgreSQL not available)',
          },
        ],
        isError: true,
      };
    }

    logger.debug('composition_admin.get.start', {
      name: args.name,
      version: args.version,
      sessionId: extra?.sessionId,
    });

    try {
      // Get composition (same logic as REST GET /v1/compositions/:name/:version or /:name)
      const composition = await this.compositionRegistry.get(args.name, args.version);

      if (!composition) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: Composition not found: ${args.name}${args.version ? ` (version ${args.version})` : ''}`,
            },
          ],
          isError: true,
        };
      }

      logger.debug('composition_admin.get.success', {
        name: args.name,
        version: composition.metadata.version,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(composition, null, 2),
          },
        ],
      };
    } catch (err) {
      logger.error('composition_admin.get.error', {
        error: err instanceof Error ? err.message : String(err),
      });

      return {
        content: [
          {
            type: 'text',
            text: `Error: ${err instanceof Error ? err.message : 'Failed to retrieve composition'}`,
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Handle composition.delete tool invocation.
   * Deletes a specific composition version by name and version.
   */
  private async handleCompositionDelete(
    args: CompositionDeleteArgs,
    extra?: { sessionId?: string; userRoles?: string[] }
  ): Promise<any> {
    const logger = this.getLogger();

    if (!this.compositionsEnabled || !this.compositionRegistry) {
      return {
        content: [
          {
            type: 'text',
            text: 'Error: Composition subsystem not enabled (PostgreSQL not available)',
          },
        ],
        isError: true,
      };
    }

    logger.debug('composition_admin.delete.start', {
      name: args.name,
      version: args.version,
      sessionId: extra?.sessionId,
    });

    try {
      // Delete composition (same logic as REST DELETE /v1/compositions/:name/:version)
      await this.compositionRegistry.delete(args.name, args.version);

      // The tool follows the latest remaining version; it goes only with the last one.
      if (this.toolRegistry) {
        const remaining = await this.compositionRegistry.get(args.name);
        if (remaining) {
          await this.publishCompositionTool(remaining);
        } else {
          await this.toolRegistry.deleteTool(args.name, {
            trigger: 'admin', removedBy: 'admin', reason: `composition deleted (version ${args.version})`,
          });
          this.toolGateway?.invalidateTools([args.name]);
          await this.loadToolsFromRegistry();
        }
      }

      logger.info('composition_admin.delete.success', {
        name: args.name,
        version: args.version,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                success: true,
                message: `Composition deleted: ${args.name} (version ${args.version})`,
                deleted: {
                  name: args.name,
                  version: args.version,
                },
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err) {
      logger.error('composition_admin.delete.error', {
        error: err instanceof Error ? err.message : String(err),
      });

      return {
        content: [
          {
            type: 'text',
            text: `Error: ${err instanceof Error ? err.message : 'Failed to delete composition'}`,
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Handle composition.stats tool invocation.
   * Returns composition registry statistics.
   */
  private async handleCompositionStats(
    args: CompositionStatsArgs,
    extra?: { sessionId?: string; userRoles?: string[] }
  ): Promise<any> {
    const logger = this.getLogger();

    if (!this.compositionsEnabled || !this.compositionRegistry) {
      return {
        content: [
          {
            type: 'text',
            text: 'Error: Composition subsystem not enabled (PostgreSQL not available)',
          },
        ],
        isError: true,
      };
    }

    logger.debug('composition_admin.stats.start', {
      sessionId: extra?.sessionId,
    });

    try {
      // Get stats (same logic as REST GET /v1/compositions/stats)
      const stats = await this.compositionRegistry.getStats();

      logger.debug('composition_admin.stats.success', {
        totalCompositions: stats.totalCompositions,
        totalVersions: stats.totalVersions,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(stats, null, 2),
          },
        ],
      };
    } catch (err) {
      logger.error('composition_admin.stats.error', {
        error: err instanceof Error ? err.message : String(err),
      });

      return {
        content: [
          {
            type: 'text',
            text: `Error: ${err instanceof Error ? err.message : 'Failed to get composition statistics'}`,
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Handle composition.list_tools tool invocation.
   * Returns all available tools with CANONICAL IDs for use in compositions.
   */
  private async handleCompositionListTools(
    args: CompositionListToolsArgs,
    extra?: { sessionId?: string; userRoles?: string[] }
  ): Promise<any> {
    const logger = this.getLogger();

    logger.debug('composition_admin.list_tools.start', {
      filter: args.filter,
      limit: args.limit,
      sessionId: extra?.sessionId,
    });

    try {
      // Get all tools from in-memory cache
      const allTools = this.getAllToolsFromRegistry();

      // Filter tools if pattern provided
      let filtered = allTools;
      if (args.filter) {
        const pattern = args.filter.toLowerCase();
        filtered = allTools.filter(t =>
          t.id.toLowerCase().includes(pattern) ||
          (t.description && t.description.toLowerCase().includes(pattern))
        );
      }

      // Apply limit (default 100)
      const limit = args.limit || 100;
      const limited = filtered.slice(0, limit);

      // Format output - normalize tool IDs to canonical form
      const tools = limited.map(t => {
        // Strip MCP prefixes to get canonical ID
        let canonicalId = t.id;

        // Remove 'mcp_' prefix (e.g., 'mcp_state.get' -> 'state.get')
        if (canonicalId.startsWith('mcp_')) {
          canonicalId = canonicalId.slice(4);
        }

        // Remove 'mcp:' prefix and server name (e.g., 'mcp:image.generate' -> 'image.generate')
        // Also handles 'mcp:server-name/tool-name' -> 'tool-name'
        if (canonicalId.startsWith('mcp:')) {
          const withoutPrefix = canonicalId.slice(4); // Remove 'mcp:'
          const parts = withoutPrefix.split('/');
          canonicalId = parts[parts.length - 1]; // Get last part (tool name)
        }

        return {
          id: canonicalId,  // Canonical ID (no mcp_ or mcp: prefix)
          description: t.description || '',
          source: t.source || 'unknown',
          // Include simplified schema if available
          hasInputSchema: !!t.inputSchema,
        };
      });

      logger.debug('composition_admin.list_tools.success', {
        totalTools: allTools.length,
        filteredCount: filtered.length,
        returnedCount: tools.length,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              totalAvailable: allTools.length,
              filtered: filtered.length,
              returned: tools.length,
              tools,
              hint: 'Use these canonical tool IDs in composition steps (e.g., steps[].call)',
            }, null, 2),
          },
        ],
      };
    } catch (err) {
      logger.error('composition_admin.list_tools.error', {
        error: err instanceof Error ? err.message : String(err),
      });

      return {
        content: [
          {
            type: 'text',
            text: `Error: ${err instanceof Error ? err.message : 'Failed to list tools'}`,
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Sprint 72 (BL-006, D3): the external connect guard. Platform hosts are tool-orchestrator itself
   * (service name and container hostname) plus every non-external server this manager knows (name and
   * URL host), read fresh on each connect.
   */
  private createExternalConnectGuard() {
    this.connectTargetOptions = this.connectTargetOptions ?? this.createConnectTargetOptions();
    return createExternalConnectGuard(this.connectTargetOptions);
  }

  /** Sprint 72 (BL-007): the D3 options shared by the connect guard and the import handler's policy. */
  private createConnectTargetOptions(): () => Promise<ConnectTargetOptions> {
    const logger = this.getLogger();
    return createConnectTargetOptionsProvider({
      allowedHosts: readAllowedHosts(process.env, logger),
      platformHosts: () => {
        const hosts = [this.serviceName, os.hostname()];
        for (const cfg of this.mcpClientManager?.getServerConfigs() ?? []) {
          if (cfg.kind === 'external') continue;
          hosts.push(cfg.name);
          if (cfg.url) {
            try { hosts.push(new URL(cfg.url).hostname); } catch { /* ignore malformed */ }
          }
        }
        return hosts;
      },
      lookup: async (host: string) => (await dnsPromises.lookup(host, { all: true })).map((r) => r.address),
    });
  }

  /**
   * Sprint 72 (BL-006): a tool listed by an external server during discovery (connect or reconnect).
   * Validated with the import policy (D6), then written with upsertExternalToolRow (D5): new rows are
   * registered, rows of the same server refreshed, rows of another origin never touched.
   */
  private async registerDiscoveredExternalTool(tool: any): Promise<void> {
    const logger = this.getLogger();
    const serverName: string = tool.originServer;
    const remoteName: string = tool.external.remoteName;
    const stored = tool.inputSchema;
    const rawSchema = stored && typeof stored === 'object' && stored.jsonSchema && typeof stored.jsonSchema === 'object'
      ? stored.jsonSchema
      : stored;
    const selection = selectTools(serverName, [{ name: remoteName, description: tool.description, inputSchema: rawSchema }], { maxTools: 1 });
    if (!selection.ok) {
      logger.warn('tool_orchestrator.external_tool_skipped', { server: serverName, tool: remoteName, code: selection.error.code });
      return;
    }
    if (selection.value.skipped.length > 0 || selection.value.tools.length !== 1) {
      logger.warn('tool_orchestrator.external_tool_skipped', { server: serverName, tool: remoteName, reason: selection.value.skipped[0]?.reason });
      return;
    }
    const valid = selection.value.tools[0];
    const lastImport = tool.external.lastImport;
    const outcome = await upsertExternalToolRow(this.toolRegistry!, {
      serverName,
      remoteName,
      description: valid.description,
      inputSchema: valid.inputSchema,
      requiredRoles: tool.requiredRoles ?? [],
      provenance: {
        importedVia: 'discovery',
        importedAt: new Date().toISOString(),
        ...(lastImport?.correlationId && { correlationId: lastImport.correlationId }),
        ...(lastImport?.requestedBy && { requestedBy: lastImport.requestedBy }),
      },
    });
    switch (outcome.status) {
      case 'registered':
        void this.toolEvents?.publishRegistered(outcome.row, { trigger: 'discovery' });
        break;
      case 'updated':
        this.toolGateway?.invalidateTools([outcome.id]);
        void this.toolEvents?.publishFieldChanges({ id: outcome.id, origin: serverName }, outcome.changes, {
          trigger: 'discovery', reason: `${serverName} changed ${outcome.changes.map((c) => c.field).join(', ')}`,
        });
        break;
      case 'conflict':
        logger.warn('tool_orchestrator.external_tool_conflict', { server: serverName, tool: remoteName, id: outcome.id, reason: outcome.reason });
        break;
      default:
        break;
    }
  }

  /**
   * Adapter between McpClientManager (in-memory BitBratTool interface) and the persistent ToolRegistry.
   * Extracted from setup() (Sprint 70, BL-006) without behavior change, plus no-op unregister methods.
   */
  private createToolRegistryAdapter() {
    return {
      registerTool: async (tool: any) => {
        // Sprint 72 (BL-006, D5): tools of imported external servers get the external row identity.
        if (tool?.external?.remoteName) {
          await this.registerDiscoveredExternalTool(tool);
          return;
        }
        // Sprint 65 FIX: Transform BitBratTool (from McpClientManager) into ToolRegistryDocument
        // McpClientManager passes tools in in-memory format (BitBratTool), but ToolRegistry
        // expects persistent format (ToolRegistryDocument) with canonicalName and other required fields.

        // Sprint 65 FIX: Strip redundant mcp: or mcp_ prefixes from tool IDs
        // This prevents accumulation of duplicate prefixes during re-import cycles
        // Example: mcp:mcp_mcp_tool_name → mcp:tool_name
        let cleanToolId = tool.id;
        // Remove all duplicate mcp: or mcp_ prefixes, keeping only the first one
        cleanToolId = cleanToolId.replace(/^(mcp[_:])(mcp[_:])+/g, '$1');

        const now = new Date();
        const registryDoc: ToolRegistryDocument = {
          id: cleanToolId,
          canonicalName: tool.displayName || tool.id, // CRITICAL: BitBratTool.displayName → ToolRegistryDocument.canonicalName
          description: tool.description || '',
          source: tool.source || 'mcp',
          sourceMetadata: {
            mcpServer: {
              name: tool.originServer || 'unknown',
              version: undefined,
            },
          },
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
          outputSchema: undefined,
          rbac: {
            userRoles: {
              required: tool.requiredRoles || [],
              denied: [],
            },
            modelRoles: {
              required: [],
              denied: [],
            },
            modelTiers: {
              allowed: [],
              denied: [],
            },
          },
          config: {
            timeoutMs: 30000,
            retryPolicy: {
              maxAttempts: 3,
              backoffMs: 1000,
            },
          },
          health: {
            status: 'healthy',
            lastError: undefined,
            lastErrorAt: undefined,
            lastInvocationAt: undefined,
            lastSuccessAt: undefined,
            consecutiveFailures: 0,
          },
          status: 'active',
          tags: [],
          category: undefined,
          relatedTools: [],
          importedAt: now,
          lastHealthCheckAt: undefined,
          lastUpdatedAt: now,
        };

        // Sprint 65 FIX: Handle duplicates gracefully
        // Multiple Bits expose the same bit.* tools (bit.info, bit.health, etc.)
        // Check if tool exists before registering, update if it does
        try {
          const existing = await this.toolRegistry!.getTool(registryDoc.id);
          if (existing) {
            // Tool already exists, update instead of register
            this.getLogger().debug('tool_orchestrator.tool_already_exists', {
              id: registryDoc.id,
              canonicalName: registryDoc.canonicalName,
              existingServer: existing.sourceMetadata?.mcpServer?.name,
              newServer: registryDoc.sourceMetadata?.mcpServer?.name,
            });
            // Update lastUpdatedAt to reflect this re-discovery
            await this.toolRegistry!.updateTool(registryDoc.id, {
              lastUpdatedAt: now,
            });
            // Sprint 381 (plan P-1): in apply mode a rediscovered row is brought in line with architecture.yaml too
            // (report mode reports once, at startup, rather than on every Bit restart).
            if (this.namespaceSyncMode === 'apply') {
              const rewritten: Parameters<NamespaceSyncObserver>[] = [];
              await this.toolRegistry!.syncNamespaces('apply', [existing], (...change) => rewritten.push(change));
              if (rewritten.length > 0) {
                await this.loadToolsFromRegistry();
                this.announceNamespaceChanges(rewritten);
              }
            }
            return;
          }

          // New tool, register it
          await this.toolRegistry!.registerTool(registryDoc);
          // Sprint 71 (BL-009): tool registered event (Sprint 72: internal.tool.registered.v2) for NEW rows only.
          // Fire-and-forget (the publisher never throws): a stalled bus must not slow bulk discovery.
          void this.toolEvents?.publishRegistered(registryDoc, { trigger: 'discovery' });
          return;
        } catch (err) {
          // If duplicate error still occurs (race condition), log and continue
          if (err instanceof Error && err.message.includes('already exists')) {
            this.getLogger().warn('tool_orchestrator.duplicate_tool_skipped', {
              id: registryDoc.id,
              canonicalName: registryDoc.canonicalName,
              error: err.message,
            });
            return;
          }
          // Re-throw other errors
          throw err;
        }
      },
      getTool: (toolId: string) => {
        // McpClientManager needs to look up tools by ID
        return this.toolRegistry!.getTool(toolId);
      },
      getTools: () => {
        // McpClientManager may need to list all tools
        // Return a promise that resolves to the tools map
        return this.toolRegistry!.queryTools({}).then((tools) => {
          const toolsMap: Record<string, any> = {};
          tools.forEach((tool) => {
            toolsMap[tool.id] = tool;
          });
          return toolsMap;
        });
      },
      setLogger: (logger: any) => {
        // Pass-through to ToolRegistry
        // Note: ToolRegistry module may not have setLogger, this is for compatibility
      },
      // Sprint 70 (BL-006, D5): McpClientManager.disconnectServer() calls these when a server goes
      // inactive (e.g. after bit.stopped.v1). The persistent registry intentionally KEEPS tools
      // (lifecycle handlers mark them deprecated instead), so these are no-ops. Previously missing,
      // which made disconnectServer() throw a TypeError.
      unregisterTool: (_toolId: string) => { /* keep persisted tool; status handled by lifecycle */ },
      unregisterResource: (_uri: string) => { /* resources are not persisted by tool-orchestrator */ },
      unregisterPrompt: (_id: string) => { /* prompts are not persisted by tool-orchestrator */ },
    };
  }

  /**
   * Sprint 70 (BL-004): circular-import guard.
   *
   * tool-orchestrator must never import tools from its own MCP endpoint: doing so re-imports its
   * aggregated registry into itself (Sprint 68 namespace corruption; on staging 367 of 626 registry
   * tools originated from tool-orchestrator). Applied on every discovery path:
   * internal.mcp.registration.v1, the RegistryWatcher (persisted service_registry records), and
   * Bit lifecycle events. Unconditional (not feature-flagged).
   *
   * @returns true when `name` is this service and the caller must skip it.
   */
  private isSelfImport(name: string | undefined, path: string, context: Record<string, unknown> = {}): boolean {
    if (!name || name !== this.serviceName) return false;
    this.getLogger().warn('bit_lifecycle.skipping_self', { path, name, ...context });
    return true;
  }

  /**
   * Sprint 65 subscription to internal.mcp.registration.v1; acks explicitly since Sprint 70 (BL-013).
   *
   * onMessage defaults to `ack: 'explicit'`, and this handler used to never ack. JetStream redelivered
   * every registration after NATS_ACK_WAIT_SECONDS; the in-process dedupe dropped the redelivery, until
   * an orchestrator restart inside that window made it store the registration again (an extra write and
   * RegistryWatcher reconnect). Always ack, fail-open like the lifecycle handlers: a nack'd redelivery
   * would be dropped by the dedupe anyway, and Bits re-register on every start.
   */
  private async subscribeMcpRegistration(): Promise<void> {
    await this.onMessage(
      {
        destination: INTERNAL_MCP_REGISTRATION_V1,
        queue: 'tool-orchestrator', // Dedicated queue to avoid competing with tool-gateway
        ack: 'explicit',
      },
      async (event: InternalEventV2, _attrs, ctx) => {
        try {
          await this.handleMcpRegistration(event);
        } catch (err) {
          this.getLogger().error('tool_orchestrator.registration.handler_failed', {
            name: (event as any)?.payload?.name,
            correlationId: event?.correlationId,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          await ctx.ack();
        }
      }
    );
  }

  /**
   * Sprint 70 (BL-005/BL-006): subscribe to Bit lifecycle events when
   * tool.lifecycle.discovery.enabled (ENABLE_LIFECYCLE_TOOL_DISCOVERY) is on. Handlers are fail-open
   * and always ack: the internal.mcp.registration.v1 path remains the fallback during rollout.
   * @returns true when subscriptions were created.
   */
  /**
   * Sprint 72 (BL-007, D8): subscribe to the import step topic when tool.external.import.enabled is on.
   * The handler never throws for an expected failure (each request gets an outcome event); every
   * delivery is acked in finally.
   * @returns true when subscribed.
   */
  private async subscribeMcpImport(): Promise<boolean> {
    if (!features.enabled(FF_EXTERNAL_MCP_IMPORT)) {
      this.getLogger().info('tool_orchestrator.mcp_import.disabled', { flag: FF_EXTERNAL_MCP_IMPORT });
      return false;
    }
    this.mcpImportHandler = this.createMcpImportHandler();
    await this.onMessage(
      { destination: INTERNAL_MCP_IMPORT_REQUESTED_V1, queue: 'tool-orchestrator', ack: 'explicit' },
      async (event: unknown, _attrs, ctx) => {
        try {
          await this.mcpImportHandler?.handle(event);
        } catch (err) {
          this.getLogger().error('mcp_import.handler_failed', {
            correlationId: (event as any)?.correlationId,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          await ctx.ack();
        }
      }
    );
    this.getLogger().info('tool_orchestrator.mcp_import.subscribed', { topic: INTERNAL_MCP_IMPORT_REQUESTED_V1 });
    return true;
  }

  /** Sprint 72: rows of one imported server (origin = name and external provenance). */
  private async listExternalRows(name: string) {
    return (await this.toolRegistry!.queryToolsByNamespaces(['external']))
      .filter((row) => row.sourceMetadata?.mcpServer?.name === name && !!row.sourceMetadata?.external);
  }

  /**
   * Sprint 72 (BL-009, D10): liveness probe for imported servers. EXTERNAL_MCP_PROBE_INTERVAL_MS 0 disables it.
   * @returns true when started.
   */
  private startExternalProbe(): boolean {
    const logger = this.getLogger();
    this.externalProbe = new ExternalServerProbe({
      intervalMs: readNumericSetting(EXTERNAL_MCP_PROBE_INTERVAL_MS, process.env, logger),
      failureThreshold: readNumericSetting(EXTERNAL_MCP_PROBE_FAILURES, process.env, logger),
      logger: logger as any,
      listServers: async () => ((await this.documentStore?.query('service_registry', {
        filters: [{ field: 'kind', operator: '==', value: 'external' }],
      })) ?? []).filter((r: any) => r.status !== 'inactive').map((r: any) => ({ ...r, name: r.name ?? r.id })),
      ping: async (name, timeoutMs) => {
        const client = this.mcpClientManager?.getClient(name);
        if (!client) throw new Error(`no client for ${name}`);
        await client.ping({ timeout: timeoutMs } as any);
      },
      reconnect: async (record) => {
        await this.mcpClientManager!.disconnectServer(record.name);
        await this.mcpClientManager!.connectServer(record as any);
        return !!this.mcpClientManager!.getClient(record.name);
      },
      listRows: (name) => this.listExternalRows(name),
      updateRow: (id, updates) => this.toolRegistry!.updateTool(id, updates),
      onTransitions: (batch) => this.handleToolTransitions(batch),
    });
    return this.externalProbe.start();
  }

  /** Sprint 72 (BL-007): the import handler over this service's registry, client manager and bus. */
  private createMcpImportHandler(): McpImportHandler {
    const logger = this.getLogger();
    const prefix = this.getConfig().busPrefix || '';
    this.connectTargetOptions = this.connectTargetOptions ?? this.createConnectTargetOptions();
    return new McpImportHandler({
      selfName: this.serviceName,
      logger: logger as any,
      maxAgeMs: readNumericSetting(MCP_IMPORT_REQUEST_MAX_AGE_MS, process.env, logger),
      timeoutMs: readNumericSetting(MCP_IMPORT_TIMEOUT_MS, process.env, logger),
      maxTools: readNumericSetting(MCP_IMPORT_MAX_TOOLS, process.env, logger),
      env: process.env,
      connectTargetOptions: this.connectTargetOptions,
      getServerRecord: async (name) => (await this.documentStore?.get('service_registry', name)) ?? null,
      putServerRecord: (name, record) => this.mcpServerStore.upsert(name, record as any),
      connectAndDiscover: (config, timeoutMs) => this.mcpClientManager!.connectAndDiscover(config, timeoutMs),
      connectServer: (config) => this.mcpClientManager!.connectServer(config),
      disconnectServer: (name) => this.mcpClientManager!.disconnectServer(name),
      listExternalRows: (name) => this.listExternalRows(name),
      registry: this.toolRegistry!,
      toolEvents: this.toolEvents as any,
      invalidateTools: (ids) => this.toolGateway?.invalidateTools(ids),
      reloadTools: () => this.loadToolsFromRegistry(),
      publishNotification: async (topic, event) => {
        await createMessagePublisher(`${prefix}${topic}`).publishJson(event, busAttrsFromEvent(event));
      },
      reply: (event) => this.next(event, 'OK'),
      notifyTimeoutMs: Number(process.env.BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS) || 3000,
    });
  }

  private async subscribeBitLifecycle(): Promise<boolean> {
    if (!features.enabled(FF_TOOL_LIFECYCLE_DISCOVERY)) {
      this.getLogger().info('tool_orchestrator.lifecycle_discovery.disabled', { flag: FF_TOOL_LIFECYCLE_DISCOVERY });
      return false;
    }

    await this.onMessage(
      { destination: INTERNAL_BIT_STARTED_V1, queue: 'tool-orchestrator', ack: 'explicit' },
      async (event: unknown, _attrs, ctx) => {
        try {
          await this.bitLifecycle?.handleStarted(event);
        } catch (err) {
          this.getLogger().error('bit_lifecycle.started_handler_failed', {
            bitName: (event as any)?.bitName,
            instanceId: (event as any)?.instanceId,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          await ctx.ack();
        }
      }
    );

    await this.onMessage(
      { destination: INTERNAL_BIT_STOPPED_V1, queue: 'tool-orchestrator', ack: 'explicit' },
      async (event: unknown, _attrs, ctx) => {
        try {
          await this.bitLifecycle?.handleStopped(event);
        } catch (err) {
          this.getLogger().error('bit_lifecycle.stopped_handler_failed', {
            bitName: (event as any)?.bitName,
            instanceId: (event as any)?.instanceId,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          await ctx.ack();
        }
      }
    );

    // Sprint 71 (BL-006): record liveness under the discovery flag, so heartbeat data accumulates even
    // while the monitor (tool.heartbeat.monitor.enabled) that acts on it is off (D4).
    await this.onMessage(
      { destination: INTERNAL_BIT_HEARTBEAT_V1, queue: 'tool-orchestrator', ack: 'explicit' },
      async (event: unknown, _attrs, ctx) => {
        try {
          await this.bitLifecycle?.handleHeartbeat(event);
        } catch (err) {
          this.getLogger().error('bit_lifecycle.heartbeat_handler_failed', {
            bitName: (event as any)?.bitName,
            instanceId: (event as any)?.instanceId,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          await ctx.ack();
        }
      }
    );

    this.getLogger().info('tool_orchestrator.lifecycle_discovery.enabled', {
      flag: FF_TOOL_LIFECYCLE_DISCOVERY,
      topics: [INTERNAL_BIT_STARTED_V1, INTERNAL_BIT_STOPPED_V1, INTERNAL_BIT_HEARTBEAT_V1],
    });
    return true;
  }

  /**
   * Sprint 71: react to a tool status transition written by the lifecycle coordinator or the heartbeat
   * monitor. Drops the affected tools from the gateway's tool cache so the status gate (BL-008) sees
   * the new status on the next call instead of after the 5-minute TTL.
   */
  private async handleToolTransitions(batch: ToolTransitionBatch): Promise<void> {
    this.toolGateway?.invalidateTools(batch.tools.map((t) => t.id));
    // Sprint 71 (BL-009): one internal.tool.updated/deprecated.v2 per tool (fail-open, bounded; v2 since Sprint 72).
    await this.toolEvents?.publishTransitionBatch(batch);
  }

  /** Sprint 71 (BL-009): a registry row was deleted (admin, dedupe, legacy id migration). */
  private async handleToolRemoved(
    removed: { id: string; origin?: string },
    ctx: { reason: string; removedBy: string; trigger: 'admin' | 'dedupe' | 'discovery' | 'import'; correlationId?: string },
  ): Promise<void> {
    this.toolGateway?.invalidateTools([removed.id]);
    await this.toolEvents?.publishRemoved(removed, ctx);
  }

  /**
   * Sprint 75 (BL-011, TA 5.6): `tool.explain`, a read-only own tool. For a registry tool ID and an
   * endpoint reference (`root`, `ns:<path>`) it answers whether the endpoint advertises the tool and, if not,
   * why, using the same selection and builder as the serving paths. Writes nothing; no roles are required.
   */
  private registerAdvertisementExplainTool(): void {
    this.registerTool(
      'tool.explain',
      'Explain why a registry tool is or is not advertised on an MCP endpoint (root or a namespace endpoint): ' +
        'returns the advertised name and how it was derived, or the reason it is omitted. Read-only.',
      z.object({
        toolId: z.string().min(1).describe('Registry tool ID, e.g. mcp:counter.get'),
        endpoint: z.string().min(1).describe('Endpoint reference: "root" or "ns:<namespace-path>"'),
      }),
      async (args) => {
        if (!this.toolRegistry) throw new Error('ToolRegistry not initialized');
        const registry = this.toolRegistry;
        const result = await explainAdvertisement(args, {
          getTool: (id) => registry.getTool(id),
          isServable: isServableTool,
          rootRows: () => this.getAllToolsFromRegistry(),
          ownToolNames: () => Array.from((this as any).registeredTools.keys() as Iterable<string>),
          queryNamespacePrefix: (paths) => registry.queryToolsByNamespacePrefix(paths),
          rootCap: parseInt(process.env.MCP_MAX_TOOLS_LIST || '200', 10),
          now: () => new Date(),
        });
        if (!result.ok) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: result.error }) }], isError: true };
        }
        return { content: [{ type: 'text' as const, text: JSON.stringify(result.explanation, null, 2) }] };
      }
    );
  }

  /**
   * Sprint 71 (BL-012, D9): `tool.metrics`, a platform-only read tool over tool_metrics_aggregates.
   * - With toolId: that tool's full aggregate (recomputed first when stale), or `aggregate: null`.
   * - Without: the top N tools (default 10, max 50) by current errorRate or p95LatencyMs, worst first by
   *   default, among tools with at least minExecutions (default 10) in the current hour. Only the
   *   selected tools are refreshed when stale, so a call recomputes at most N aggregates.
   */
  private registerToolMetricsTool(): void {
    this.registerTool(
      'tool.metrics',
      'Tool execution metrics: error rates (current hour and 7 daily buckets), latency percentiles and error ' +
        'breakdown. Pass toolId for one tool, or omit it to rank tools by errorRate or p95LatencyMs.',
      z.object({
        toolId: z.string().min(1).optional().describe('Tool ID; omit to rank tools'),
        sortBy: z.enum(['errorRate', 'p95LatencyMs']).optional().describe('Ranking metric (default errorRate)'),
        order: z.enum(['desc', 'asc']).optional().describe('desc = worst first (default)'),
        limit: z.number().int().min(1).max(TOP_TOOLS_MAX_LIMIT).optional().describe('Number of tools (default 10, max 50)'),
        minExecutions: z.number().int().min(0).optional().describe('Minimum executions in the current hour (default 10)'),
      }),
      async (args) => {
        const tracker = this.metricsTracker;
        if (!tracker) throw new Error('Tool metrics not initialized');
        const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });

        if (args.toolId) {
          return ok({ mode: 'tool', toolId: args.toolId, aggregate: await tracker.getAggregate(args.toolId) });
        }

        const query = {
          sortBy: args.sortBy ?? TOP_TOOLS_DEFAULTS.sortBy,
          order: args.order ?? TOP_TOOLS_DEFAULTS.order,
          limit: args.limit ?? TOP_TOOLS_DEFAULTS.limit,
          minExecutions: args.minExecutions ?? TOP_TOOLS_DEFAULTS.minExecutions,
        };
        const selected = selectTopTools(await tracker.listAggregates(), query);
        // Refresh the selected tools (stale ones recompute), then rank again on fresh numbers.
        const refreshed = (await Promise.all(selected.map((a) => tracker.getAggregate(a.toolId))))
          .filter((a): a is NonNullable<typeof a> => !!a);
        const tools = selectTopTools(refreshed, query).map(summarizeAggregate);
        return ok({ mode: 'top', ...query, count: tools.length, tools });
      },
      { scopes: ['bit:read'] },
    );
  }

  /** Sprint 71 (BL-010/011): metrics tracker with settings from env (validated, code defaults). */
  private createMetricsTracker(store: IDocumentStore): ToolMetricsTracker {
    const logger = this.getLogger();
    return new ToolMetricsTracker({
      store,
      logger: logger as any,
      aggregateIntervalMs: readNumericSetting(TOOL_METRICS_AGGREGATE_INTERVAL_MS, process.env, logger),
      retentionDays: readNumericSetting(TOOL_METRICS_RETENTION_DAYS, process.env, logger),
    });
  }

  /**
   * Sprint 71 (BL-009): ToolEventPublisher over the message bus. Sprint 72 (BL-021, D18): InternalEventV2 on
   * internal.tool.*.v2 with service-event bus attributes (idempotencyKey = the event's eventId).
   */
  private createToolEventPublisher(): ToolEventPublisher {
    const prefix = this.getConfig().busPrefix || '';
    return new ToolEventPublisher({
      publish: async (topic, event, attrs) => {
        await createMessagePublisher(`${prefix}${topic}`).publishJson(event, attrs);
      },
      enabled: () => features.enabled(FF_TOOL_LIFECYCLE_EVENTS),
      logger: this.getLogger() as any,
      timeoutMs: Number(process.env.BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS) || 3000,
      actor: this.serviceName,
    });
  }

  /**
   * Sprint 71 (BL-007): start the heartbeat timeout monitor when tool.heartbeat.monitor.enabled
   * (ENABLE_TOOL_HEARTBEAT_MONITOR) is on. Called only when the lifecycle subscriptions exist: without
   * the discovery flag no heartbeats are recorded, and every monitored Bit would look silent.
   * @returns true when the monitor was started.
   */
  private startHeartbeatMonitor(store: IDocumentStore): boolean {
    if (!features.enabled(FF_TOOL_HEARTBEAT_MONITOR) || !this.bitLifecycle) {
      this.getLogger().info('tool_orchestrator.heartbeat_monitor.disabled', { flag: FF_TOOL_HEARTBEAT_MONITOR });
      return false;
    }
    const logger = this.getLogger();
    this.heartbeatMonitor = new HeartbeatMonitor({
      store,
      coordinator: this.bitLifecycle,
      logger: logger as any,
      baseTimeoutMs: readNumericSetting(BIT_HEARTBEAT_TIMEOUT_MS, process.env, logger),
      checkIntervalMs: readNumericSetting(HEARTBEAT_CHECK_INTERVAL_MS, process.env, logger),
    });
    this.heartbeatMonitor.start();
    return true;
  }

  /** RegistryWatcher callback: a server record became active (new, changed, or seen at boot). */
  private async handleRegistryServerActive(config: { name: string; url?: string; [key: string]: any }): Promise<void> {
    if (this.isSelfImport(config.name, 'registry-watcher', { url: config.url })) {
      return;
    }

    this.getLogger().info('tool_orchestrator.server_discovered', {
      name: config.name,
      url: config.url,
    });

    // Connect to discovered MCP server
    await this.mcpClientManager!.connectServer(config as any);

    // Tools are automatically registered via McpClientManager → ToolRegistry adapter
    // After connection, reload tool cache to include newly discovered tools
    await this.loadToolsFromRegistry();
  }

  /** RegistryWatcher callback: a server record became inactive or was removed. */
  private async handleRegistryServerInactive(name: string): Promise<void> {
    this.getLogger().info('tool_orchestrator.server_inactive', { name });
    await this.mcpClientManager!.disconnectServer(name);

    // Reload tool cache to remove tools from disconnected server
    await this.loadToolsFromRegistry();
  }

  /**
   * Sprint 65: Handle incoming MCP registration events by upserting the server configuration
   * into PostgreSQL. The RegistryWatcher will then automatically pick up the change
   * and establish/update the connection.
   */
  private async handleMcpRegistration(event: InternalEventV2) {
    const payload = event.payload;
    if (!payload || !payload.name || !payload.url) {
      this.getLogger().warn('tool_orchestrator.registration.invalid_payload', {
        payload,
        correlationId: event.correlationId
      });
      return;
    }

    // Sprint 70 (BL-004): never store our own registration; the RegistryWatcher would connect to it
    if (this.isSelfImport(payload.name, INTERNAL_MCP_REGISTRATION_V1, { correlationId: event.correlationId })) {
      return;
    }

    // Deduplication signature to prevent redundant writes
    const signature = JSON.stringify({
      url: payload.url,
      transport: payload.transport,
      requiredRoles: payload.requiredRoles,
      context: payload.context,
    });

    if (this.registrationSignatures.get(payload.name) === signature) {
      this.getLogger().debug('tool_orchestrator.registration.unchanged', {
        name: payload.name
      });
      return;
    }

    try {
      const doc: McpServerDocument = {
        name: payload.name,
        transport: payload.transport || 'sse',
        url: payload.url,
        status: payload.status || 'active',
        env: payload.env || {},
        requiredRoles: payload.requiredRoles || [],
        contextPacks: payload.context?.packs || [],
        contextBindings: payload.context?.bindings || [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        discoverySource: 'internal.mcp.registration.v1',
        correlationId: event.correlationId || `reg-${payload.name}-${Date.now()}`,
      };

      await this.mcpServerStore.upsert(payload.name, doc);
      this.registrationSignatures.set(payload.name, signature);

      this.getLogger().info('tool_orchestrator.registration.stored', {
        name: payload.name,
        url: payload.url,
        correlationId: event.correlationId,
      });
    } catch (err) {
      this.getLogger().error('tool_orchestrator.registration.store_failed', {
        name: payload.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Getter methods for modules (used externally if needed)
  public getToolRegistry(): ToolRegistry | undefined {
    return this.toolRegistry;
  }

  public getModelRegistry(): ModelRegistry | undefined {
    return this.modelRegistry;
  }
}

if (require.main === module) {
  const server = new ToolOrchestratorServer();
  const port = parseInt(process.env.PORT || '3000', 10);
  server.start(port).catch((err) => {
    console.error('Failed to start tool-orchestrator:', err);
    process.exit(1);
  });
}
