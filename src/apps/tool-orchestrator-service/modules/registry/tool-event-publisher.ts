/**
 * ToolEventPublisher (Sprint 71, BL-009; Sprint 72, BL-021)
 *
 * Publishes internal.tool.{registered,updated,deprecated,removed}.v2 for tool registry transitions:
 * InternalEventV2 events of type 'tool.<eventType>.v2' (planning/sprint-72-5vrcoa/execution-plan.md D18).
 * The v1 plain-JSON topics are no longer published. The envelope follows the service-event convention
 * (src/common/events/service-event.ts); the payload is the Sprint 71 body; the Sprint 71 timestamp is
 * ingress.ingressAt; correlationId is the cause's; the bus idempotencyKey is the per-event eventId.
 *
 * Design (planning/sprint-71-ygjyxw/execution-plan.md D7, unchanged in Sprint 72):
 * - Called only AFTER the registry write succeeded; a failed write publishes nothing.
 * - Gated by tool.lifecycle.events.enabled (checked per call, so the flag can be toggled at runtime).
 * - Fail-open: every publish is bounded by a timeout, failures are logged at warn and never thrown,
 *   so a broken bus never fails a lifecycle transition.
 * - One event per tool. A batch publishes its events in parallel, so a stalled bus costs at most one
 *   timeout per batch.
 * - Every event is checked with isToolLifecycleEventV2 before it is sent.
 *
 * Emission map: registered = new registry row (discovery); updated = status transition
 * (active<->degraded, deprecated->active); deprecated = source Bit stopped; removed = row deleted.
 * A heartbeat timeout publishes `updated` (status degraded), never `deprecated`.
 */

import { randomUUID } from 'crypto';
import {
  TOOL_LIFECYCLE_EVENT_TYPES_V2,
  TOOL_LIFECYCLE_TOPICS_V2,
  isToolLifecycleEventV2,
  type AnyToolLifecyclePayloadV2,
  type ToolDeprecatedPayloadV2,
  type ToolLifecycleEventV2,
  type ToolLifecycleTriggerV2,
  type ToolRegisteredPayloadV2,
  type ToolRemovedPayloadV2,
  type ToolUpdatedPayloadV2,
} from '../../../../types/events';
import { buildServiceEvent, serviceEventBusAttrs } from '../../../../common/events/service-event';
import type { AttributeMap } from '../../../../services/message-bus';
import type { ToolRegistryDocument } from '../types';
import type { ToolTransitionBatch } from '../lifecycle/bit-lifecycle-coordinator';

interface Logger {
  info: (msg: string, ctx?: Record<string, unknown>) => void;
  warn: (msg: string, ctx?: Record<string, unknown>) => void;
  debug: (msg: string, ctx?: Record<string, unknown>) => void;
}

export interface ToolEventPublisherDeps {
  /** Publish one InternalEventV2 to `topic` with `attrs` (the caller adds the bus prefix). */
  publish: (topic: string, event: ToolLifecycleEventV2, attrs: AttributeMap) => Promise<void>;
  /** Feature flag check (tool.lifecycle.events.enabled). */
  enabled: () => boolean;
  logger: Logger;
  /** Per-publish timeout; default 3000 (same as BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Value for registeredBy/updatedBy and the envelope's ingress.source; default 'tool-orchestrator'. */
  actor?: string;
  now?: () => Date;
}

export interface RemovedToolInfo {
  id: string;
  origin?: string;
}

export interface RemovalContext {
  reason: string;
  removedBy: string;
  trigger: ToolLifecycleTriggerV2;
  correlationId?: string;
}

/** One payload plus the envelope data the publisher needs. */
interface PendingEvent {
  payload: AnyToolLifecyclePayloadV2;
  correlationId: string;
  at: string;
}

export class ToolEventPublisher {
  private readonly actor: string;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(private readonly deps: ToolEventPublisherDeps) {
    this.actor = deps.actor ?? 'tool-orchestrator';
    this.timeoutMs = deps.timeoutMs ?? 3000;
    this.now = deps.now ?? (() => new Date());
  }

  /** A new registry row was created by discovery. */
  async publishRegistered(tool: ToolRegistryDocument, opts: { trigger?: ToolLifecycleTriggerV2; correlationId?: string } = {}): Promise<boolean> {
    if (!this.deps.enabled()) return false;
    const eventId = randomUUID();
    const at = this.now().toISOString();
    const origin = tool.sourceMetadata?.mcpServer?.name;
    const payload: ToolRegisteredPayloadV2 = {
      eventType: 'registered',
      eventId,
      toolId: tool.id,
      ...(origin && { origin }),
      trigger: opts.trigger ?? 'discovery',
      canonicalName: tool.canonicalName,
      description: tool.description ?? '',
      inputSchema: (tool.inputSchema && typeof tool.inputSchema === 'object') ? tool.inputSchema : {},
      namespaces: tool.namespaces ?? [],
      source: { type: tool.source, ...(origin && { name: origin }) },
      status: tool.status,
      registeredAt: at,
      registeredBy: this.actor,
    };
    return this.send({ payload, correlationId: opts.correlationId ?? `tool-registered-${eventId}`, at });
  }

  /**
   * One event per tool for a status transition written by the coordinator or heartbeat monitor:
   * `deprecated` when the target status is deprecated, otherwise `updated` with a status change.
   * @returns the number of events published.
   */
  async publishTransitionBatch(batch: ToolTransitionBatch): Promise<number> {
    if (!this.deps.enabled() || batch.tools.length === 0) return 0;
    const results = await Promise.all(batch.tools.map((tool) => {
      const at = this.now().toISOString();
      const base = {
        eventId: randomUUID(),
        toolId: tool.id,
        ...((tool.origin ?? batch.bitName) && { origin: tool.origin ?? batch.bitName }),
        trigger: batch.trigger as ToolLifecycleTriggerV2,
      };
      if (batch.to === 'deprecated') {
        const payload: ToolDeprecatedPayloadV2 = {
          ...base,
          eventType: 'deprecated',
          reason: batch.reason ?? 'deprecated',
          deprecatedAt: batch.at,
        };
        return this.send({ payload, correlationId: batch.correlationId, at });
      }
      const payload: ToolUpdatedPayloadV2 = {
        ...base,
        eventType: 'updated',
        changes: [{ field: 'status', oldValue: tool.from, newValue: batch.to }],
        ...(batch.reason && { reason: batch.reason }),
        updatedAt: batch.at,
        updatedBy: this.actor,
      };
      return this.send({ payload, correlationId: batch.correlationId, at });
    }));
    const published = results.filter(Boolean).length;
    this.deps.logger.debug('tool_events.batch_published', {
      bitName: batch.bitName, trigger: batch.trigger, to: batch.to, tools: batch.tools.length, published,
    });
    return published;
  }

  /**
   * Sprint 72 (BL-006/BL-008): a row's fields changed without a status transition (an external tool's
   * description, inputSchema or required roles refreshed by a re-import or a re-discovery).
   */
  async publishFieldChanges(
    tool: { id: string; origin?: string },
    changes: Array<{ field: string; oldValue: unknown; newValue: unknown }>,
    ctx: { trigger: ToolLifecycleTriggerV2; correlationId?: string; reason?: string },
  ): Promise<boolean> {
    if (!this.deps.enabled() || changes.length === 0) return false;
    const eventId = randomUUID();
    const at = this.now().toISOString();
    const payload: ToolUpdatedPayloadV2 = {
      eventType: 'updated',
      eventId,
      toolId: tool.id,
      ...(tool.origin && { origin: tool.origin }),
      trigger: ctx.trigger,
      changes,
      ...(ctx.reason && { reason: ctx.reason }),
      updatedAt: at,
      updatedBy: this.actor,
    };
    return this.send({ payload, correlationId: ctx.correlationId ?? `tool-updated-${eventId}`, at });
  }

  /** A registry row was deleted. */
  async publishRemoved(tool: RemovedToolInfo, ctx: RemovalContext): Promise<boolean> {
    if (!this.deps.enabled()) return false;
    const eventId = randomUUID();
    const at = this.now().toISOString();
    const payload: ToolRemovedPayloadV2 = {
      eventType: 'removed',
      eventId,
      toolId: tool.id,
      ...(tool.origin && { origin: tool.origin }),
      trigger: ctx.trigger,
      reason: ctx.reason,
      removedAt: at,
      removedBy: ctx.removedBy,
    };
    return this.send({ payload, correlationId: ctx.correlationId ?? `tool-removed-${eventId}`, at });
  }

  /** Wrap in the service-event envelope, validate, publish with a timeout, never throw. */
  private async send({ payload, correlationId, at }: PendingEvent): Promise<boolean> {
    const topic = TOOL_LIFECYCLE_TOPICS_V2[payload.eventType];
    const { toolId, eventType, trigger } = payload;
    const event = buildServiceEvent({
      service: this.actor,
      type: TOOL_LIFECYCLE_EVENT_TYPES_V2[eventType],
      correlationId,
      payload,
      at,
    }) as ToolLifecycleEventV2;
    if (!isToolLifecycleEventV2(event)) {
      this.deps.logger.warn('tool_events.invalid_payload_skipped', { topic, toolId, eventType });
      return false;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.deps.publish(topic, event, serviceEventBusAttrs(event, payload.eventId)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`publish timed out after ${this.timeoutMs}ms`)), this.timeoutMs);
        }),
      ]);
      this.deps.logger.debug('tool_events.published', {
        topic, toolId, trigger, correlationId,
      });
      return true;
    } catch (err) {
      this.deps.logger.warn('tool_events.publish_failed', {
        topic,
        toolId,
        trigger,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
