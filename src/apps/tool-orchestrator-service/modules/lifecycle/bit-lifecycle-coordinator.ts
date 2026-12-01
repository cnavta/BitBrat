/**
 * BitLifecycleCoordinator (Sprint 70)
 *
 * tool-orchestrator's reaction to Bit lifecycle events (internal.bit.started.v1 / internal.bit.stopped.v1).
 *
 * Design (planning/sprint-70-5nkkqh/execution-plan.md):
 * - D1  Uses the real ToolRegistryDocument schema: top-level `status`, origin = sourceMetadata.mcpServer.name.
 * - D2  Restarts are detected here: same bitName, different instanceId than bit_registry.
 * - D3  Discovery reuses the existing pipeline: upsert the service_registry record and the
 *       RegistryWatcher → McpClientManager performs the connection and tool import.
 * - D6  Ordering guards: late events from an older instance never override a newer one.
 * - D7  Origin lookups are server-side nested-path queries (BL-012).
 *
 * All persistence goes through IDocumentStore. Handlers are idempotent under at-least-once delivery.
 */

import type { IDocumentStore, BatchOperation } from '../../../../common/persistence/interfaces';
import type { IMcpServerStore, McpServerDocument } from '../../../../common/mcp/mcp-server-store';
import {
  INTERNAL_BIT_STARTED_V1,
  isBitLifecycleEventV1,
  type BitCategory,
  type BitMcpExposure,
  type BitStartedEventV1,
} from '../../../../types/events';
import type { ToolRegistryDocument } from '../types';

export const BIT_REGISTRY_COLLECTION = 'bit_registry';
export const TOOL_REGISTRY_COLLECTION = 'platform_tool_registry';
/** Collection backing DocumentStoreMcpServerStore (createMcpServerStore default). */
export const SERVER_REGISTRY_COLLECTION = 'service_registry';
/** Field path identifying which MCP server (Bit) a tool came from. */
export const TOOL_ORIGIN_FIELD = 'sourceMetadata.mcpServer.name';

/** bit_registry document (one per Bit, id = bitName). */
export interface BitRegistryDocument {
  bitName: string;
  instanceId: string;
  previousInstanceId?: string;
  category: BitCategory;
  profile: string;
  mcpExposure: BitMcpExposure;
  host: string;
  port: number;
  mcpEndpoint?: string;
  healthEndpoint: string;
  status: 'active' | 'stopped';
  startedAt: string;          // event timestamp of the current instance's started
  stoppedAt?: string;
  stopReason?: string;
  restartCount: number;
  lastEventAt: string;        // timestamp of the last applied lifecycle event
  createdAt: string;
  updatedAt: string;
}

export type StartedOutcome =
  | 'invalid'
  | 'self'
  | 'duplicate'
  | 'stale'
  | 'registered'   // first time this Bit is seen by the lifecycle path
  | 'restarted';   // new instance of a known Bit

interface Logger {
  info: (msg: string, ctx?: Record<string, unknown>) => void;
  warn: (msg: string, ctx?: Record<string, unknown>) => void;
  debug: (msg: string, ctx?: Record<string, unknown>) => void;
  error: (msg: string, ctx?: Record<string, unknown>) => void;
}

export interface BitLifecycleCoordinatorDeps {
  store: IDocumentStore;
  mcpServerStore: IMcpServerStore;
  logger: Logger;
  /** Circular-import guard (tool-orchestrator's isSelfImport); returns true to skip. */
  isSelf: (name: string, path: string, context?: Record<string, unknown>) => boolean;
  /** Refresh tool-orchestrator's in-memory tool cache after registry changes. */
  reloadTools: () => Promise<void>;
  now?: () => Date;
}

export class BitLifecycleCoordinator {
  private readonly now: () => Date;

  constructor(private readonly deps: BitLifecycleCoordinatorDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Handle internal.bit.started.v1.
   * Records the Bit, triggers (re)discovery when needed, and reactivates lifecycle-deprecated tools
   * of a restarted Bit.
   */
  async handleStarted(raw: unknown): Promise<StartedOutcome> {
    const { logger } = this.deps;
    if (!isBitLifecycleEventV1(raw) || raw.eventType !== 'started') {
      logger.warn('bit_lifecycle.invalid_event', { topic: INTERNAL_BIT_STARTED_V1, eventType: (raw as any)?.eventType });
      return 'invalid';
    }
    const event = raw as BitStartedEventV1;
    const ctx = { bitName: event.bitName, instanceId: event.instanceId, correlationId: event.correlationId };

    if (this.deps.isSelf(event.bitName, INTERNAL_BIT_STARTED_V1, ctx)) return 'self';

    logger.info('bit_lifecycle.started_received', {
      ...ctx,
      mcpExposure: event.mcpExposure,
      toolCount: event.mcpCapabilities?.tools,
    });

    const prev = await this.deps.store.get<BitRegistryDocument>(BIT_REGISTRY_COLLECTION, event.bitName);

    if (prev && prev.instanceId === event.instanceId) {
      // Redelivery of the current instance's started (or a started arriving after its own stopped).
      logger.debug('bit_lifecycle.duplicate_started_ignored', { ...ctx, status: prev.status });
      return 'duplicate';
    }
    if (prev && Date.parse(event.timestamp) < Date.parse(prev.startedAt)) {
      // An older instance's started delivered after a newer instance's (D6).
      logger.warn('bit_lifecycle.stale_start_ignored', {
        ...ctx,
        currentInstanceId: prev.instanceId,
        currentStartedAt: prev.startedAt,
        eventTimestamp: event.timestamp,
      });
      return 'stale';
    }

    const isRestart = !!prev;
    const nowIso = this.now().toISOString();
    const doc: BitRegistryDocument = {
      bitName: event.bitName,
      instanceId: event.instanceId,
      ...(prev && { previousInstanceId: prev.instanceId }),
      category: event.bitCategory,
      profile: event.bitProfile,
      mcpExposure: event.mcpExposure,
      host: event.host,
      port: event.port,
      ...(event.mcpEndpoint && { mcpEndpoint: event.mcpEndpoint }),
      healthEndpoint: event.healthEndpoint,
      status: 'active',
      startedAt: event.timestamp,
      restartCount: prev ? (prev.restartCount ?? 0) + 1 : 0,
      lastEventAt: event.timestamp,
      createdAt: prev?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    // Full replace (not merge): drops stoppedAt/stopReason from the previous instance.
    await this.deps.store.set(BIT_REGISTRY_COLLECTION, event.bitName, doc);

    if (isRestart) {
      logger.info('bit_lifecycle.restart_detected', {
        ...ctx,
        previousInstanceId: prev!.instanceId,
        previousStatus: prev!.status,
        restartCount: doc.restartCount,
      });
    }

    if (!event.mcpEndpoint || event.mcpExposure === 'none') {
      logger.debug('bit_lifecycle.no_mcp_exposure', ctx);
      return isRestart ? 'restarted' : 'registered';
    }

    // A restart (new instance) always forces a write so the RegistryWatcher reconnects and re-imports;
    // this also covers endpoint changes, which only happen with a new instance. First-seen Bits only
    // write when the registration path hasn't already produced a matching active record.
    await this.ensureServerRecord(event, isRestart);

    if (isRestart) {
      await this.reactivateLifecycleDeprecatedTools(event.bitName, event.instanceId);
    }
    return isRestart ? 'restarted' : 'registered';
  }

  /**
   * Make sure service_registry has an active record for the Bit so RegistryWatcher connects and
   * imports its tools. The watcher reconnects whenever the record's JSON changes, so we only write
   * when it matters (forced on restart/endpoint change, or when missing/inactive/different URL).
   * Merge mode preserves fields owned by the registration path (env, requiredRoles, context).
   */
  private async ensureServerRecord(event: BitStartedEventV1, force: boolean): Promise<void> {
    const { logger } = this.deps;
    const ctx = { bitName: event.bitName, instanceId: event.instanceId, url: event.mcpEndpoint };

    if (!force) {
      const existing = await this.deps.store.get<McpServerDocument>(SERVER_REGISTRY_COLLECTION, event.bitName);
      if (existing && (existing.status ?? 'active') === 'active' && existing.url === event.mcpEndpoint) {
        logger.debug('bit_lifecycle.server_record_current', ctx);
        return;
      }
    }

    const nowIso = this.now().toISOString();
    await this.deps.mcpServerStore.upsert(event.bitName, {
      name: event.bitName,
      transport: 'sse',
      url: event.mcpEndpoint,
      status: 'active',
      updatedAt: nowIso,
      discoverySource: INTERNAL_BIT_STARTED_V1,
      correlationId: event.correlationId,
      lifecycleInstanceId: event.instanceId,
    });
    logger.info('bit_lifecycle.server_record_upserted', { ...ctx, forced: force });
  }

  /**
   * Reactivate tools that lifecycle handling deprecated when this Bit stopped. Tools deprecated for
   * any other reason (manual/admin) are left untouched.
   */
  private async reactivateLifecycleDeprecatedTools(bitName: string, instanceId: string): Promise<number> {
    const { logger } = this.deps;
    const tools = await this.deps.store.query<ToolRegistryDocument>(TOOL_REGISTRY_COLLECTION, {
      filters: [
        { field: TOOL_ORIGIN_FIELD, operator: '==', value: bitName },
        { field: 'status', operator: '==', value: 'deprecated' },
        { field: 'lifecycle.deprecatedBy', operator: '==', value: 'bit.stopped' },
      ],
    });
    if (tools.length === 0) return 0;

    const nowIso = this.now().toISOString();
    const ops: BatchOperation[] = tools.map((tool) => ({
      type: 'set',
      collection: TOOL_REGISTRY_COLLECTION,
      id: tool.id,
      data: {
        status: 'active',
        lifecycle: { instanceId, reactivatedAt: nowIso },
        lastUpdatedAt: nowIso,
      },
      merge: true,
    }));
    await this.deps.store.batch(ops);
    logger.info('bit_lifecycle.tools_reactivated', { bitName, instanceId, count: tools.length });

    await this.deps.reloadTools();
    return tools.length;
  }
}
