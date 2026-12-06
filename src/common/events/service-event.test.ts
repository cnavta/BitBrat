import { buildServiceEvent, serviceEventBusAttrs } from './service-event';
import { isInternalEventV2Envelope } from '../../types/events';

describe('buildServiceEvent (Sprint 72, D18)', () => {
  const at = '2026-12-04T15:00:00.000Z';

  it('builds the service-originated InternalEventV2 envelope', () => {
    const event = buildServiceEvent({ service: 'tool-orchestrator', type: 'tool.removed.v2', correlationId: 'cause-1', payload: { a: 1 }, at, traceId: 't1' });
    expect(event).toEqual({
      v: '2',
      correlationId: 'cause-1',
      traceId: 't1',
      type: 'tool.removed.v2',
      ingress: { ingressAt: at, source: 'tool-orchestrator', connector: 'system' },
      identity: { external: { id: 'system', platform: 'bitbrat' } },
      egress: { destination: 'internal', connector: 'system' },
      payload: { a: 1 },
      routing: { stage: 'meta', slip: [], history: [] },
    });
    expect(isInternalEventV2Envelope(event)).toBe(true);
  });

  it('defaults ingressAt to now and traceId to a UUID; accepts a Date', () => {
    const before = Date.now();
    const event = buildServiceEvent({ service: 's', type: 't', correlationId: 'c', payload: {} });
    expect(Date.parse(event.ingress.ingressAt)).toBeGreaterThanOrEqual(before);
    expect(event.traceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(buildServiceEvent({ service: 's', type: 't', correlationId: 'c', payload: {}, at: new Date(at) }).ingress.ingressAt).toBe(at);
  });

  it('includes annotations only when given', () => {
    const ann = { id: 'a1', kind: 'mcp.import.result', source: 's', createdAt: at };
    expect(buildServiceEvent({ service: 's', type: 't', correlationId: 'c', payload: {}, annotations: [ann] }).annotations).toEqual([ann]);
    expect(buildServiceEvent({ service: 's', type: 't', correlationId: 'c', payload: {}, annotations: [] })).not.toHaveProperty('annotations');
  });
});

describe('serviceEventBusAttrs', () => {
  const event = buildServiceEvent({ service: 'tool-orchestrator', type: 'tool.updated.v2', correlationId: 'cause-1', payload: {}, traceId: 't1' });

  it('derives the standard attributes (idempotencyKey = correlationId by default)', () => {
    expect(serviceEventBusAttrs(event)).toEqual({
      type: 'tool.updated.v2', correlationId: 'cause-1', idempotencyKey: 'cause-1', source: 'tool-orchestrator', traceId: 't1',
    });
  });

  it('overrides idempotencyKey per event when several events share a correlationId', () => {
    expect(serviceEventBusAttrs(event, 'event-7')).toMatchObject({ correlationId: 'cause-1', idempotencyKey: 'event-7' });
  });
});
