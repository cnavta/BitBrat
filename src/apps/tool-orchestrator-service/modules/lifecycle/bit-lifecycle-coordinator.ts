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
 * Sprint 71 (planning/sprint-71-ygjyxw/execution-plan.md):
 * - D2  Liveness is tracked per Bit: each heartbeat is ONE bit_registry merge, never per-tool writes.
 * - D5  A heartbeat from the current instance of a degraded Bit, or a restart, restores exactly the
 *       tools the heartbeat monitor degraded (lifecycle.degradedBy = heartbeat.timeout).
 * - Every tool status transition is reported through `onToolTransitions` after the write succeeds
 *   (tool-cache invalidation, tool lifecycle events).
 *
 * All persistence goes through IDocumentStore. Handlers are idempotent under at-least-once delivery.
 */

import type { IDocumentStore, BatchOperation } from '../../../../common/persistence/interfaces';
import type { IMcpServerStore, McpServerDocument } from '../../../../common/mcp/mcp-server-store';
import {
  INTERNAL_BIT_STARTED_V1,
  INTERNAL_BIT_STOPPED_V1,
  INTERNAL_BIT_HEARTBEAT_V1,
  isBitLifecycleEventV1,
  isBitHeartbeatEventV1,
  type BitCategory,
  type BitHeartbeatEventV1,
  type BitHeartbeatHealth,
  type BitMcpExposure,
  type BitStartedEventV1,
  type BitStoppedEventV1,
} from '../../../../types/events';
import type { ToolRegistryDocument, ToolStatus } from '../types';
import {
  DEPRECATED_BY_BIT_STOPPED,
  DEGRADED_BY_HEARTBEAT_TIMEOUT,
  canTransition,
  lifecycleForBitStopped,
  lifecycleForDegradation,
  lifecycleForReactivation,
  lifecycleForRecovery,
  type StatusTransitionTrigger,
} from './tool-status-policy';
import { effectiveHeartbeatTimeoutMs } from '../../../../common/tool-lifecycle-config';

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
  /** `degraded` (Sprint 71): the current instance stopped heartbeating without publishing `stopped`. */
  status: 'active' | 'stopped' | 'degraded';
  startedAt: string;          // event timestamp of the current instance's started
  stoppedAt?: string;
  stopReason?: string;
  restartCount: number;
  lastEventAt: string;        // timestamp of the last applied lifecycle event
  createdAt: string;
  updatedAt: string;
  // Sprint 71 liveness (written by heartbeats; one merge per heartbeat, D2)
  /** Heartbeat period the current instance advertised; absent = not heartbeat-capable, never monitored. */
  heartbeatIntervalMs?: number;
  /** Event timestamp of the last accepted heartbeat, clamped to the orchestrator's clock. */
  lastHeartbeatAt?: string;
  /** Orchestrator time the last accepted heartbeat was processed (diagnostics: delivery lag, clock skew). */
  lastHeartbeatReceivedAt?: string;
  health?: BitHeartbeatHealth;
  uptimeMs?: number;
  toolCount?: number;
  /** Last heartbeat-timeout degradation (kept as history after recovery). */
  degradedAt?: string;
  degradedReason?: string;
  /** Last recovery from `degraded` by a heartbeat of the same instance. */
  recoveredAt?: string;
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

export type HeartbeatOutcome =
  | 'invalid'
  | 'self'
  | 'unknown'        // no bit_registry record (lost started; see BL-013)
  | 'stale'          // not the registered instance
  | 'stopped'        // registered instance already stopped: a late heartbeat
  | 'out-of-order'   // not newer than the last accepted heartbeat (redelivery, reordering)
  | 'recorded'
  | 'recovered'      // degraded Bit heartbeated again: Bit and its heartbeat-degraded tools active
  | 'promoted';      // BL-013: unknown Bit or newer instance whose started was lost -> started path

/** Result of a heartbeat-timeout evaluation for one Bit (degradeIfSilent). */
export type DegradeOutcome =
  | 'degraded'
  | 'missing'       // no bit_registry record
  | 'changed'       // a different instance registered since the monitor looked
  | 'not-active'    // already degraded or stopped
  | 'not-monitored' // the instance does not advertise heartbeatIntervalMs
  | 'not-silent';   // a heartbeat arrived in time (it won the race with the monitor)

/**
 * One status transition applied to a set of tools, reported AFTER the registry write succeeded.
 * Consumers: the tool cache (invalidate), the tool lifecycle event publisher (one event per tool).
 */
export interface ToolTransitionBatch {
  bitName: string;
  instanceId: string;
  trigger: StatusTransitionTrigger;
  /** Correlation id of the triggering Bit lifecycle event (or a monitor-generated id). */
  correlationId: string;
  to: ToolStatus;
  /** Human/LLM-readable cause. */
  reason?: string;
  at: string;
  tools: Array<{ id: string; from: ToolStatus; origin?: string }>;
}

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
  /**
   * Sprint 71: tool-orchestrator's own service name. Heartbeats from it are ignored with a debug log
   * (isSelf warns, which would be noise every heartbeat interval).
   */
  selfName?: string;
  /** Sprint 71: notified after each tool status transition is written. Fail-open (errors are logged). */
  onToolTransitions?: (batch: ToolTransitionBatch) => void | Promise<void>;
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
      // Sprint 71: only heartbeat-capable instances are monitored (absent = never degraded).
      ...(typeof event.heartbeatIntervalMs === 'number' && { heartbeatIntervalMs: event.heartbeatIntervalMs }),
    };
    // Full replace (not merge): drops stoppedAt/stopReason and the previous instance's liveness fields.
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
      await this.reactivateLifecycleDeprecatedTools(event.bitName, event.instanceId, event.correlationId);
      // Sprint 71 (D5): a restart also ends a heartbeat-timeout degradation.
      await this.recoverHeartbeatDegradedTools(event.bitName, event.instanceId, event.correlationId, 'bit.started');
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
   * Deprecate this Bit's ACTIVE and heartbeat-DEGRADED tools (already-deprecated or disabled tools keep
   * their state and reason). Tagged lifecycle.deprecatedBy so a restart can reactivate exactly these.
   */
  private async deprecateActiveTools(event: BitStoppedEventV1, nowIso: string): Promise<number> {
    const candidates = await this.deps.store.query<ToolRegistryDocument>(TOOL_REGISTRY_COLLECTION, {
      filters: [
        { field: TOOL_ORIGIN_FIELD, operator: '==', value: event.bitName },
        { field: 'status', operator: 'in', value: ['active', 'degraded'] },
      ],
    });
    // Policy check: degraded tools qualify only when the heartbeat monitor degraded them.
    const tools = candidates.filter((t) => canTransition(t, 'deprecated', 'bit.stopped'));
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
      await this.notifyTransitions({
        bitName: event.bitName,
        instanceId: event.instanceId,
        trigger: 'bit.stopped',
        correlationId: event.correlationId,
        to: 'deprecated',
        reason: `Source Bit stopped: ${event.metadata.reason}`,
        at: nowIso,
        tools: tools.map((t) => ({ id: t.id, from: t.status, origin: event.bitName })),
      });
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
  private async reactivateLifecycleDeprecatedTools(bitName: string, instanceId: string, correlationId: string): Promise<number> {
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
    await this.notifyTransitions({
      bitName,
      instanceId,
      trigger: 'bit.started',
      correlationId,
      to: 'active',
      reason: 'Source Bit restarted',
      at: nowIso,
      tools: tools.map((t) => ({ id: t.id, from: t.status, origin: bitName })),
    });
    logger.info('bit_lifecycle.tools_reactivated', { bitName, instanceId, count: tools.length });

    await this.deps.reloadTools();
    return tools.length;
  }

  // -------------------------------------------------------------------------------------------
  // Sprint 71: heartbeats (BL-006)
  // -------------------------------------------------------------------------------------------

  /**
   * Handle internal.bit.heartbeat.v1: record liveness for the Bit's current instance with ONE
   * bit_registry merge (D2), and recover a degraded Bit (D5). Ignored, with a debug log and no write,
   * when the heartbeat is from tool-orchestrator itself, from another or a stopped instance, or not
   * newer than the last accepted one.
   */
  async handleHeartbeat(raw: unknown): Promise<HeartbeatOutcome> {
    const { logger } = this.deps;
    if (!isBitHeartbeatEventV1(raw)) {
      logger.warn('bit_lifecycle.invalid_event', { topic: INTERNAL_BIT_HEARTBEAT_V1, eventType: (raw as any)?.eventType });
      return 'invalid';
    }
    const event = raw;
    const ctx = { bitName: event.bitName, instanceId: event.instanceId, correlationId: event.correlationId };
    if (this.deps.selfName ? event.bitName === this.deps.selfName : this.deps.isSelf(event.bitName, INTERNAL_BIT_HEARTBEAT_V1, ctx)) {
      logger.debug('bit_lifecycle.heartbeat_ignored', { ...ctx, why: 'self' });
      return 'self';
    }
    return this.runExclusive(event.bitName, () => this.applyHeartbeat(event, ctx));
  }

  private async applyHeartbeat(event: BitHeartbeatEventV1, ctx: Record<string, unknown>): Promise<HeartbeatOutcome> {
    const { logger } = this.deps;
    const startedMs = Date.now();
    const prev = await this.deps.store.get<BitRegistryDocument>(BIT_REGISTRY_COLLECTION, event.bitName);

    const ignore = (outcome: HeartbeatOutcome, extra: Record<string, unknown> = {}): HeartbeatOutcome => {
      logger.debug('bit_lifecycle.heartbeat_ignored', { ...ctx, why: outcome, ...extra });
      return outcome;
    };
    if (!prev) {
      // BL-013: the Bit's started was lost (publish timeout is fail-open); heal from its heartbeat.
      return this.canPromote(event) ? this.promoteHeartbeat(event, ctx, undefined, startedMs) : ignore('unknown');
    }
    if (prev.instanceId !== event.instanceId) {
      // BL-013: promote only a STRICTLY NEWER instance; an older one is still shutting down.
      const newer = !!event.instanceStartedAt
        && Date.parse(event.instanceStartedAt) > Date.parse(prev.startedAt);
      return newer && this.canPromote(event)
        ? this.promoteHeartbeat(event, ctx, prev, startedMs)
        : ignore('stale', { currentInstanceId: prev.instanceId, instanceStartedAt: event.instanceStartedAt ?? null });
    }
    if (prev.status === 'stopped') return ignore('stopped');

    const nowMs = this.now().getTime();
    // Clamp to our clock: a Bit with a fast clock must not push lastHeartbeatAt into the future (it
    // would mask a later silence). Liveness uses event time so a backlog of old heartbeats redelivered
    // after an orchestrator restart cannot make a dead Bit look alive.
    const beatMs = Math.min(Date.parse(event.timestamp), nowMs);
    if (prev.lastHeartbeatAt && beatMs <= Date.parse(prev.lastHeartbeatAt)) {
      return ignore('out-of-order', { lastHeartbeatAt: prev.lastHeartbeatAt, eventTimestamp: event.timestamp });
    }

    const nowIso = new Date(nowMs).toISOString();
    const recovering = prev.status === 'degraded';
    await this.deps.store.set(BIT_REGISTRY_COLLECTION, event.bitName, {
      ...this.livenessFields(event, nowMs),
      ...(recovering && { status: 'active', recoveredAt: nowIso, lastEventAt: event.timestamp, updatedAt: nowIso }),
    }, true);

    if (!recovering) {
      logger.debug('bit_lifecycle.heartbeat_recorded', {
        ...ctx, health: event.metadata.health, durationMs: Date.now() - startedMs,
      });
      return 'recorded';
    }

    const restored = await this.recoverHeartbeatDegradedTools(event.bitName, event.instanceId, event.correlationId, 'bit.heartbeat');
    logger.info('bit_lifecycle.bit_recovered', {
      ...ctx,
      degradedAt: prev.degradedAt,
      restoredTools: restored,
      durationMs: Date.now() - startedMs,
    });
    return 'recovered';
  }

  /** bit_registry liveness fields for an accepted heartbeat (event time clamped to our clock). */
  private livenessFields(event: BitHeartbeatEventV1, nowMs: number): Partial<BitRegistryDocument> {
    return {
      lastHeartbeatAt: new Date(Math.min(Date.parse(event.timestamp), nowMs)).toISOString(),
      lastHeartbeatReceivedAt: new Date(nowMs).toISOString(),
      heartbeatIntervalMs: event.heartbeatIntervalMs,
      health: event.metadata.health,
      uptimeMs: event.metadata.uptime,
      toolCount: event.metadata.toolCount,
    };
  }

  /** A heartbeat can stand in for `started` only with the discovery data `started` would carry. */
  private canPromote(event: BitHeartbeatEventV1): boolean {
    return event.mcpExposure === 'none' || !!event.mcpEndpoint;
  }

  /**
   * BL-013 self-healing: run the started path (bit_registry, server record, restart detection,
   * reactivation and recovery) for a heartbeat whose `started` never arrived, then record its liveness.
   * Runs inside the caller's runExclusive. If the real `started` arrives later it is a 'duplicate'
   * (same instanceId) and changes nothing.
   */
  private async promoteHeartbeat(
    event: BitHeartbeatEventV1,
    ctx: Record<string, unknown>,
    prev: BitRegistryDocument | undefined,
    startedMs: number,
  ): Promise<HeartbeatOutcome> {
    const synthetic: BitStartedEventV1 = {
      v: '1',
      eventType: 'started',
      correlationId: `bit-${event.bitName}-${event.instanceId}-started`,
      instanceId: event.instanceId,
      bitName: event.bitName,
      bitCategory: event.bitCategory,
      bitProfile: event.bitProfile,
      mcpExposure: event.mcpExposure,
      host: event.host,
      port: event.port,
      ...(event.mcpEndpoint && { mcpEndpoint: event.mcpEndpoint }),
      healthEndpoint: event.healthEndpoint,
      timestamp: event.instanceStartedAt ?? event.timestamp,
      heartbeatIntervalMs: event.heartbeatIntervalMs,
      ...(event.instanceStartedAt && { instanceStartedAt: event.instanceStartedAt }),
      ...(event.mcpAuth && { mcpAuth: event.mcpAuth }),
      ...(event.mcpEndpoint && { mcpCapabilities: { tools: event.metadata.toolCount, resources: 0, prompts: 0 } }),
    };
    this.deps.logger.info('bit_lifecycle.heartbeat_promoted', {
      ...ctx,
      why: prev ? 'newer-instance' : 'unknown-bit',
      previousInstanceId: prev?.instanceId ?? null,
      instanceStartedAt: event.instanceStartedAt ?? null,
    });
    const startedOutcome = await this.applyStarted(synthetic, { ...ctx, promotedFrom: 'heartbeat' });
    if (startedOutcome === 'registered' || startedOutcome === 'restarted') {
      await this.deps.store.set(BIT_REGISTRY_COLLECTION, event.bitName, this.livenessFields(event, this.now().getTime()), true);
    }
    this.deps.logger.debug('bit_lifecycle.heartbeat_recorded', {
      ...ctx, health: event.metadata.health, promoted: startedOutcome, durationMs: Date.now() - startedMs,
    });
    return 'promoted';
  }

  /**
   * Restore exactly the tools the heartbeat monitor degraded (lifecycle.degradedBy = heartbeat.timeout).
   * Deprecated and disabled tools are never touched.
   */
  private async recoverHeartbeatDegradedTools(
    bitName: string,
    instanceId: string,
    correlationId: string,
    trigger: 'bit.heartbeat' | 'bit.started',
  ): Promise<number> {
    const tools = await this.deps.store.query<ToolRegistryDocument>(TOOL_REGISTRY_COLLECTION, {
      filters: [
        { field: TOOL_ORIGIN_FIELD, operator: '==', value: bitName },
        { field: 'status', operator: '==', value: 'degraded' },
        { field: 'lifecycle.degradedBy', operator: '==', value: DEGRADED_BY_HEARTBEAT_TIMEOUT },
      ],
    });
    if (tools.length === 0) return 0;

    const nowIso = this.now().toISOString();
    await this.deps.store.batch(tools.map((tool): BatchOperation => ({
      type: 'set',
      collection: TOOL_REGISTRY_COLLECTION,
      id: tool.id,
      data: {
        status: 'active',
        lifecycle: lifecycleForRecovery(tool.lifecycle, { at: nowIso, instanceId }),
        lastUpdatedAt: nowIso,
      },
      merge: true,
    })));
    await this.notifyTransitions({
      bitName,
      instanceId,
      trigger,
      correlationId,
      to: 'active',
      reason: trigger === 'bit.heartbeat' ? 'Source Bit heartbeating again' : 'Source Bit restarted',
      at: nowIso,
      tools: tools.map((t) => ({ id: t.id, from: t.status, origin: bitName })),
    });
    this.deps.logger.info('bit_lifecycle.tools_recovered', { bitName, instanceId, trigger, count: tools.length });
    await this.deps.reloadTools();
    return tools.length;
  }

  // -------------------------------------------------------------------------------------------
  // Sprint 71: heartbeat timeout (BL-007, called by HeartbeatMonitor)
  // -------------------------------------------------------------------------------------------

  /**
   * Degrade a Bit that has been silent for longer than its effective timeout
   * (max(baseTimeoutMs, 3 × its heartbeatIntervalMs)), together with its ACTIVE tools.
   *
   * Runs inside runExclusive(bitName) and re-reads bit_registry, so it serializes with that Bit's
   * heartbeat/started/stopped handling: a heartbeat processed first refreshes lastHeartbeatAt and this
   * returns 'not-silent'; a heartbeat processed after sees status=degraded and recovers the Bit.
   * Deprecated and disabled tools are never touched.
   */
  async degradeIfSilent(bitName: string, check: { instanceId: string; baseTimeoutMs: number }): Promise<DegradeOutcome> {
    return this.runExclusive(bitName, async () => {
      const { logger } = this.deps;
      const doc = await this.deps.store.get<BitRegistryDocument>(BIT_REGISTRY_COLLECTION, bitName);
      if (!doc) return 'missing';
      if (doc.instanceId !== check.instanceId) return 'changed';
      if (doc.status !== 'active') return 'not-active';
      if (!(typeof doc.heartbeatIntervalMs === 'number' && doc.heartbeatIntervalMs > 0)) return 'not-monitored';

      const nowMs = this.now().getTime();
      const lastSeenMs = Date.parse(doc.lastHeartbeatAt ?? doc.startedAt);
      const timeoutMs = effectiveHeartbeatTimeoutMs(check.baseTimeoutMs, doc.heartbeatIntervalMs);
      const silenceMs = nowMs - lastSeenMs;
      if (!(silenceMs > timeoutMs)) return 'not-silent';

      const nowIso = new Date(nowMs).toISOString();
      const reason = `No heartbeat from ${bitName} for ${Math.round(silenceMs / 1000)}s (timeout ${Math.round(timeoutMs / 1000)}s)`;
      await this.deps.store.set(BIT_REGISTRY_COLLECTION, bitName, {
        status: 'degraded',
        degradedAt: nowIso,
        degradedReason: reason,
        updatedAt: nowIso,
      }, true);

      const tools = (await this.deps.store.query<ToolRegistryDocument>(TOOL_REGISTRY_COLLECTION, {
        filters: [
          { field: TOOL_ORIGIN_FIELD, operator: '==', value: bitName },
          { field: 'status', operator: '==', value: 'active' },
        ],
      })).filter((t) => canTransition(t, 'degraded', 'heartbeat.timeout'));

      if (tools.length > 0) {
        await this.deps.store.batch(tools.map((tool): BatchOperation => ({
          type: 'set',
          collection: TOOL_REGISTRY_COLLECTION,
          id: tool.id,
          data: {
            status: 'degraded',
            lifecycle: lifecycleForDegradation(tool.lifecycle, { at: nowIso, reason, instanceId: doc.instanceId }),
            lastUpdatedAt: nowIso,
          },
          merge: true,
        })));
        await this.notifyTransitions({
          bitName,
          instanceId: doc.instanceId,
          trigger: 'heartbeat.timeout',
          correlationId: `heartbeat-timeout-${bitName}-${doc.instanceId}-${nowMs}`,
          to: 'degraded',
          reason,
          at: nowIso,
          tools: tools.map((t) => ({ id: t.id, from: t.status, origin: bitName })),
        });
      }

      logger.warn('bit_lifecycle.bit_degraded', {
        bitName,
        instanceId: doc.instanceId,
        lastHeartbeatAt: doc.lastHeartbeatAt ?? null,
        silenceMs,
        timeoutMs,
        degradedTools: tools.length,
      });
      await this.deps.reloadTools();
      return 'degraded';
    });
  }

  /** Report a written transition to observers (cache invalidation, events). Never throws. */
  private async notifyTransitions(batch: ToolTransitionBatch): Promise<void> {
    if (!this.deps.onToolTransitions || batch.tools.length === 0) return;
    try {
      await this.deps.onToolTransitions(batch);
    } catch (err) {
      this.deps.logger.warn('bit_lifecycle.transition_observer_failed', {
        bitName: batch.bitName,
        trigger: batch.trigger,
        count: batch.tools.length,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
