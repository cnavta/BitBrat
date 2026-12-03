/**
 * ToolEventPublisher (Sprint 71, BL-009)
 *
 * Publishes internal.tool.{registered,updated,deprecated,removed}.v1 for tool registry transitions.
 * Design (planning/sprint-71-ygjyxw/execution-plan.md D7):
 * - Called only AFTER the registry write succeeded; a failed write publishes nothing.
 * - Gated by tool.lifecycle.events.enabled (checked per call, so the flag can be toggled at runtime).
 * - Fail-open: every publish is bounded by a timeout, failures are logged at warn and never thrown,
 *   so a broken bus never fails a lifecycle transition.
 * - One event per tool. A batch publishes its events in parallel, so a stalled bus costs at most one
 *   timeout per batch.
 * - Every payload is checked with isToolLifecycleEventV1 before it is sent.
 *
 * Emission map: registered = new registry row (discovery); updated = status transition
 * (active<->degraded, deprecated->active); deprecated = source Bit stopped; removed = row deleted.
 * A heartbeat timeout publishes `updated` (status degraded), never `deprecated`.
 */

import { randomUUID } from 'crypto';
import {
  TOOL_LIFECYCLE_TOPICS,
  isToolLifecycleEventV1,
  type AnyToolLifecycleEventV1,
  type ToolDeprecatedEventV1,
  type ToolLifecycleTrigger,
  type ToolRegisteredEventV1,
  type ToolRemovedEventV1,
  type ToolUpdatedEventV1,
} from '../../../../types/events';
import type { ToolRegistryDocument } from '../types';
import type { ToolTransitionBatch } from '../lifecycle/bit-lifecycle-coordinator';

interface Logger {
  info: (msg: string, ctx?: Record<string, unknown>) => void;
  warn: (msg: string, ctx?: Record<string, unknown>) => void;
  debug: (msg: string, ctx?: Record<string, unknown>) => void;
}

export interface ToolEventPublisherDeps {
  /** Publish one plain-JSON payload to `topic` (the caller adds the bus prefix). */
  publish: (topic: string, payload: AnyToolLifecycleEventV1) => Promise<void>;
  /** Feature flag check (tool.lifecycle.events.enabled). */
  enabled: () => boolean;
  logger: Logger;
  /** Per-publish timeout; default 3000 (same as BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Value for registeredBy/updatedBy; default 'tool-orchestrator'. */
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
  trigger: ToolLifecycleTrigger;
  correlationId?: string;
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
  async publishRegistered(tool: ToolRegistryDocument, opts: { trigger?: ToolLifecycleTrigger; correlationId?: string } = {}): Promise<boolean> {
    if (!this.deps.enabled()) return false;
    const eventId = randomUUID();
    const at = this.now().toISOString();
    const origin = tool.sourceMetadata?.mcpServer?.name;
    const event: ToolRegisteredEventV1 = {
      v: '1',
      eventType: 'registered',
      eventId,
      correlationId: opts.correlationId ?? `tool-registered-${eventId}`,
      timestamp: at,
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
    return this.send(event);
  }

  /**
   * One event per tool for a status transition written by the coordinator or heartbeat monitor:
   * `deprecated` when the target status is deprecated, otherwise `updated` with a status change.
   * @returns the number of events published.
   */
  async publishTransitionBatch(batch: ToolTransitionBatch): Promise<number> {
    if (!this.deps.enabled() || batch.tools.length === 0) return 0;
    const results = await Promise.all(batch.tools.map((tool) => {
      const eventId = randomUUID();
      const base = {
        v: '1' as const,
        eventId,
        correlationId: batch.correlationId,
        timestamp: this.now().toISOString(),
        toolId: tool.id,
        ...((tool.origin ?? batch.bitName) && { origin: tool.origin ?? batch.bitName }),
        trigger: batch.trigger as ToolLifecycleTrigger,
      };
      if (batch.to === 'deprecated') {
        const event: ToolDeprecatedEventV1 = {
          ...base,
          eventType: 'deprecated',
          reason: batch.reason ?? 'deprecated',
          deprecatedAt: batch.at,
        };
        return this.send(event);
      }
      const event: ToolUpdatedEventV1 = {
        ...base,
        eventType: 'updated',
        changes: [{ field: 'status', oldValue: tool.from, newValue: batch.to }],
        ...(batch.reason && { reason: batch.reason }),
        updatedAt: batch.at,
        updatedBy: this.actor,
      };
      return this.send(event);
    }));
    const published = results.filter(Boolean).length;
    this.deps.logger.debug('tool_events.batch_published', {
      bitName: batch.bitName, trigger: batch.trigger, to: batch.to, tools: batch.tools.length, published,
    });
    return published;
  }

  /** A registry row was deleted. */
  async publishRemoved(tool: RemovedToolInfo, ctx: RemovalContext): Promise<boolean> {
    if (!this.deps.enabled()) return false;
    const eventId = randomUUID();
    const at = this.now().toISOString();
    const event: ToolRemovedEventV1 = {
      v: '1',
      eventType: 'removed',
      eventId,
      correlationId: ctx.correlationId ?? `tool-removed-${eventId}`,
      timestamp: at,
      toolId: tool.id,
      ...(tool.origin && { origin: tool.origin }),
      trigger: ctx.trigger,
      reason: ctx.reason,
      removedAt: at,
      removedBy: ctx.removedBy,
    };
    return this.send(event);
  }

  /** Validate, publish with a timeout, never throw. */
  private async send(event: AnyToolLifecycleEventV1): Promise<boolean> {
    const topic = TOOL_LIFECYCLE_TOPICS[event.eventType];
    const { toolId, eventType } = event;
    if (!isToolLifecycleEventV1(event)) {
      this.deps.logger.warn('tool_events.invalid_payload_skipped', { topic, toolId, eventType });
      return false;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.deps.publish(topic, event),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`publish timed out after ${this.timeoutMs}ms`)), this.timeoutMs);
        }),
      ]);
      this.deps.logger.debug('tool_events.published', {
        topic, toolId: event.toolId, trigger: event.trigger, correlationId: event.correlationId,
      });
      return true;
    } catch (err) {
      this.deps.logger.warn('tool_events.publish_failed', {
        topic,
        toolId: event.toolId,
        trigger: event.trigger,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
