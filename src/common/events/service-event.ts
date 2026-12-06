/**
 * Service-originated InternalEventV2 events (Sprint 72, D18).
 *
 * Events a service publishes on its own behalf (not on behalf of a user message), such as tool
 * lifecycle events, use one envelope convention so consumers can recognise them:
 * - ingress   { ingressAt, source: <service>, connector: 'system' }
 * - identity  { external: { id: 'system', platform: 'bitbrat' } }
 * - egress    { destination: 'internal', connector: 'system' }
 * - routing   { stage: 'meta', slip: [], history: [] }   (never routed, never delivered to a user)
 * Precedent: event-stream-analyzer summary reports and auth's system events.
 *
 * The caller supplies the correlationId (normally the cause's), the type and the payload.
 */

import { randomUUID } from 'crypto';
import type { AnnotationV1, InternalEventV2 } from '../../types/events';
import type { AttributeMap } from '../../services/message-bus';
import { busAttrsFromEvent } from './attributes';

export const SERVICE_EVENT_PLATFORM = 'bitbrat';
export const SERVICE_EVENT_IDENTITY_ID = 'system';
export const SERVICE_EVENT_DESTINATION = 'internal';

export interface ServiceEventInit<P extends Record<string, any>> {
  /** Publishing service, e.g. 'tool-orchestrator' (becomes ingress.source). */
  service: string;
  /** InternalEventV2 type, e.g. 'tool.registered.v2'. */
  type: string;
  correlationId: string;
  payload: P;
  /** Event time (ingress.ingressAt); default now. */
  at?: Date | string;
  /** Default: a new UUID. */
  traceId?: string;
  annotations?: AnnotationV1[];
}

export type ServiceEvent<P extends Record<string, any>> = InternalEventV2 & { payload: P };

/** Builds a service-originated InternalEventV2 with the D18 envelope. Pure apart from defaults. */
export function buildServiceEvent<P extends Record<string, any>>(init: ServiceEventInit<P>): ServiceEvent<P> {
  const at = init.at === undefined ? new Date() : init.at;
  const ingressAt = typeof at === 'string' ? at : at.toISOString();
  return {
    v: '2',
    correlationId: init.correlationId,
    traceId: init.traceId ?? randomUUID(),
    type: init.type,
    ingress: { ingressAt, source: init.service, connector: 'system' },
    identity: { external: { id: SERVICE_EVENT_IDENTITY_ID, platform: SERVICE_EVENT_PLATFORM } },
    egress: { destination: SERVICE_EVENT_DESTINATION, connector: 'system' },
    payload: init.payload,
    ...(init.annotations && init.annotations.length > 0 && { annotations: init.annotations }),
    routing: { stage: 'meta', slip: [], history: [] },
  };
}

/**
 * Bus attributes for a service event. `busAttrsFromEvent` uses the correlationId as idempotencyKey;
 * pass `idempotencyKey` when several distinct events share one correlationId on the same topic
 * (e.g. one tool event per tool, all correlated to the same Bit lifecycle event), so consumer dedupe
 * (message-bus dedupe and Redis idempotency) does not drop the 2nd..Nth event as a redelivery.
 */
export function serviceEventBusAttrs(event: InternalEventV2, idempotencyKey?: string): AttributeMap {
  const attrs = busAttrsFromEvent(event);
  if (idempotencyKey) attrs.idempotencyKey = idempotencyKey;
  return attrs;
}
