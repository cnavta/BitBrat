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
  INTERNAL_BIT_STOPPED_V1,
  isBitLifecycleEventV1,
  type BitCategory,
  type BitMcpExposure,
  type BitStartedEventV1,
  type BitStoppedEventV1,
} from '../../../../types/events';
import type { ToolRegistryDocument } from '../types';
import {
  DEPRECATED_BY_BIT_STOPPED,
  lifecycleForBitStopped,
  lifecycleForReactivation,
} from './tool-status-policy';

export const BIT_REGISTRY_COLLECTION = 'bit_registry';
export const TOOL_REGISTRY_COLLECTION = 'platform_tool_registry';
/** Collection backing DocumentStoreMcpServerStore (createMcpServerStore default). */
export const SERVER_REGISTRY_COLLECTION = 'service_registry';
/** Auth reference identical to internal.mcp.registration.v1 (resolved by McpClientManager; never the value). */
export const MCP_AUTH_ENV_REFERENCE = { Authorization: 'Bearer ${MCP_AUTH_TOKEN}' } as const;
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

export type StoppedOutcome =
  | 'invalid'
  | 'self'
  | 'unknown'      // no bit_registry record: cannot verify the instance, so nothing is changed
  | 'stale'        // instanceId differs from the current instance (D6)
  | 'duplicate'    // current instance already marked stopped
  | 'stopped';

/** Marker stored in ToolRegistryDocument.lifecycle.deprecatedBy for lifecycle-driven deprecations. */
export const LIFECYCLE_DEPRECATED_BY = DEPRECATED_BY_BIT_STOPPED;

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
  /** Tail of each Bit's processing chain (see runExclusive). Entries are removed once idle. */
  private readonly bitQueues = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: BitLifecycleCoordinatorDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Run `fn` after every earlier event for the same Bit has finished; different Bits run concurrently.
   *
   * The started and stopped subscriptions deliver concurrently. Without this, stopped(old instance) and
   * started(new instance) — e.g. both queued in JetStream while tool-orchestrator restarts — interleave:
   * both read bit_registry before either writes, the stop passes the stale-instance check, and it
   * deprecates the running instance's tools and deactivates its server record (observed on staging).
   * Serializing makes the D6 instanceId/timestamp guards see the latest state. A failed handler does not
   * block later events. Guarantee is per process; tool-orchestrator runs as a single replica.
   */
  private runExclusive<T>(bitName: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.bitQueues.get(bitName) ?? Promise.resolve();
    const run = prior.then(fn);
    const tail = run.then(() => undefined, () => undefined);
    this.bitQueues.set(bitName, tail);
    void tail.then(() => {
      if (this.bitQueues.get(bitName) === tail) this.bitQueues.delete(bitName);
    });
    return run;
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

    return this.runExclusive(event.bitName, () => this.applyStarted(event, ctx));
  }

  private async applyStarted(event: BitStartedEventV1, ctx: Record<string, unknown>): Promise<StartedOutcome> {
    const { logger } = this.deps;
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
   * Handle internal.bit.stopped.v1 (BL-006).
   * Marks the Bit stopped, deprecates (never deletes) its active tools, and marks its service_registry
   * record inactive so the RegistryWatcher disconnects and stops reconnect attempts.
   * Ignores stops that don't belong to the Bit's current instance (rolling restarts, redelivery).
   */
  async handleStopped(raw: unknown): Promise<StoppedOutcome> {
    const { logger } = this.deps;
    if (!isBitLifecycleEventV1(raw) || raw.eventType !== 'stopped' || typeof (raw as any).metadata?.reason !== 'string') {
      logger.warn('bit_lifecycle.invalid_event', { topic: INTERNAL_BIT_STOPPED_V1, eventType: (raw as any)?.eventType });
      return 'invalid';
    }
    const event = raw as BitStoppedEventV1;
    const ctx = { bitName: event.bitName, instanceId: event.instanceId, correlationId: event.correlationId };

    if (this.deps.isSelf(event.bitName, INTERNAL_BIT_STOPPED_V1, ctx)) return 'self';

    logger.info('bit_lifecycle.stopped_received', {
      ...ctx,
      reason: event.metadata.reason,
      graceful: event.metadata.graceful,
    });

    return this.runExclusive(event.bitName, () => this.applyStopped(event, ctx));
  }

  private async applyStopped(event: BitStoppedEventV1, ctx: Record<string, unknown>): Promise<StoppedOutcome> {
    const { logger } = this.deps;
    const prev = await this.deps.store.get<BitRegistryDocument>(BIT_REGISTRY_COLLECTION, event.bitName);
    if (!prev) {
      logger.warn('bit_lifecycle.stop_unknown_bit', ctx);
      return 'unknown';
    }
    if (prev.instanceId !== event.instanceId) {
      logger.warn('bit_lifecycle.stale_stop_ignored', { ...ctx, currentInstanceId: prev.instanceId });
      return 'stale';
    }
    if (prev.status === 'stopped') {
      logger.debug('bit_lifecycle.duplicate_stopped_ignored', ctx);
      return 'duplicate';
    }

    const nowIso = this.now().toISOString();
    await this.deps.store.set(BIT_REGISTRY_COLLECTION, event.bitName, {
      status: 'stopped',
      stoppedAt: event.timestamp,
      stopReason: event.metadata.reason,
      lastEventAt: event.timestamp,
      updatedAt: nowIso,
    }, true);

    const deprecated = await this.deprecateActiveTools(event, nowIso);

    if (prev.mcpEndpoint) {
      await this.deps.mcpServerStore.upsert(event.bitName, {
        name: event.bitName,
        status: 'inactive',
        updatedAt: nowIso,
        discoverySource: INTERNAL_BIT_STOPPED_V1,
        correlationId: event.correlationId,
        lifecycleInstanceId: event.instanceId,
      });
    }

    logger.info('bit_lifecycle.bit_stopped', { ...ctx, deprecatedTools: deprecated });
    return 'stopped';
  }

  /**
   * Deprecate this Bit's ACTIVE tools (already-deprecated or disabled tools keep their state and
   * reason). Tagged lifecycle.deprecatedBy so a restart can reactivate exactly these.
   */
  private async deprecateActiveTools(event: BitStoppedEventV1, nowIso: string): Promise<number> {
    const tools = await this.deps.store.query<ToolRegistryDocument>(TOOL_REGISTRY_COLLECTION, {
      filters: [
        { field: TOOL_ORIGIN_FIELD, operator: '==', value: event.bitName },
        { field: 'status', operator: '==', value: 'active' },
      ],
    });
    if (tools.length > 0) {
      const ops: BatchOperation[] = tools.map((tool) => ({
        type: 'set',
        collection: TOOL_REGISTRY_COLLECTION,
        id: tool.id,
        data: {
          status: 'deprecated',
          // Complete object: the merge replaces `lifecycle` wholesale (tool-status-policy.ts).
          lifecycle: lifecycleForBitStopped(tool.lifecycle, {
            at: nowIso,
            reason: `Source Bit stopped: ${event.metadata.reason}`,
            instanceId: event.instanceId,
          }),
          lastUpdatedAt: nowIso,
        },
        merge: true,
      }));
      await this.deps.store.batch(ops);
    }
    this.deps.logger.info('bit_lifecycle.tools_deprecated', {
      bitName: event.bitName,
      instanceId: event.instanceId,
      count: tools.length,
    });
    await this.deps.reloadTools();
    return tools.length;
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
      const authSatisfied = event.mcpAuth !== 'bearer'
        || existing?.env?.Authorization === MCP_AUTH_ENV_REFERENCE.Authorization;
      if (existing && (existing.status ?? 'active') === 'active' && existing.url === event.mcpEndpoint && authSatisfied) {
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
      ...(event.mcpAuth === 'bearer' && { env: { ...MCP_AUTH_ENV_REFERENCE } }),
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
        { field: 'lifecycle.deprecatedBy', operator: '==', value: LIFECYCLE_DEPRECATED_BY },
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
        lifecycle: lifecycleForReactivation(tool.lifecycle, { at: nowIso, instanceId }),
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
