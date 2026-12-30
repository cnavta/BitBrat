/**
 * event.inject.v2 keeps the client's raw event properties (Sprint 385, BL-001).
 *
 * The gateway used to rebuild injected events from a fixed field list, which dropped externalEvent
 * (with its rawPayload), qos, metadata, errors and unknown fields. Only the gateway-owned fields
 * (v, ingress.principal, routing) may differ from what the client sent.
 */
import { IngressManager } from '../ingress';
import { INTERNAL_INGRESS_V1, INTERNAL_PERSISTENCE_SNAPSHOT_V1 } from '../../../types/events';

const logger: any = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const principal = { uid: 'dev-user', authenticated: true, permissions: ['event:inject'], injected: false };
const initialRouting = { stage: 'initial', slip: [], history: [] };

const fullEvent = () => ({
  v: '2',
  type: 'system.twitch.follow',
  correlationId: 'corr-full',
  traceId: 'trace-full',
  ingress: {
    ingressAt: '2026-01-01T00:00:00.000Z',
    source: 'ingress.twitch.eventsub',
    connector: 'twitch',
    channel: '#bitbrat',
    shard: 'shard-7',
  },
  identity: {
    external: { id: '42', platform: 'twitch', displayName: 'Viewer', roles: ['vip'], metadata: { login: 'viewer' } },
  },
  egress: { destination: 'twitch', type: 'event', connector: 'twitch', channel: '#bitbrat', metadata: { format: 'json' } },
  externalEvent: {
    id: 'evt-1',
    source: 'twitch.eventsub',
    kind: 'channel.follow',
    version: '2',
    createdAt: '2026-01-01T00:00:00.000Z',
    metadata: { userId: '42' },
    rawPayload: { user_id: '42', nested: { deep: [1, { two: null }] } },
  },
  message: { id: 'm-1', role: 'user', text: 'hi', language: 'en', rawPlatformPayload: { badges: ['vip'] } },
  payload: { a: 1 },
  annotations: [{ id: 'a-1', kind: 'custom', source: 'test', createdAt: '2026-01-01T00:00:00.000Z' }],
  candidates: [{ id: 'c-1', kind: 'text', source: 'test', createdAt: '2026-01-01T00:00:00.000Z', status: 'proposed', priority: 1 }],
  qos: { tracer: true, maxResponseMs: 5000, persistenceTtlSec: 60 },
  metadata: { tenant: 'x' },
  errors: [{ source: 'upstream', message: 'boom', at: '2026-01-01T00:00:00.000Z' }],
  customTopLevel: { keep: true },
});

describe('event.inject.v2 raw property retention', () => {
  let published: Array<{ subject: string; body: any }>;
  let manager: IngressManager;

  beforeEach(() => {
    published = [];
    const publishers: any = {
      create: (subject: string) => ({
        publishJson: async (body: any) => { published.push({ subject, body: JSON.parse(JSON.stringify(body)) }); },
      }),
    };
    manager = new IngressManager(publishers, logger);
  });

  const inject = (event: unknown) =>
    manager.handleMessage('conn-1', JSON.stringify({ type: 'event.inject.v2', payload: { event }, metadata: { id: 'frame-1' } }), principal);
  const onBus = () => published.find((p) => p.subject === INTERNAL_INGRESS_V1)!.body;

  it('publishes a full event unchanged except for the gateway-owned fields', async () => {
    const sent = fullEvent();
    await inject(sent);
    expect(onBus()).toEqual({
      ...sent,
      ingress: { ...sent.ingress, principal: { ...principal, injected: true } },
      routing: initialRouting,
    });
  });

  it('puts the same event in the initial snapshot', async () => {
    await inject(fullEvent());
    const snapshot = published.find((p) => p.subject.endsWith(INTERNAL_PERSISTENCE_SNAPSHOT_V1))!.body;
    expect(snapshot.kind).toBe('initial');
    expect(snapshot.event).toEqual(onBus());
    expect(snapshot.event.externalEvent.rawPayload).toEqual(fullEvent().externalEvent.rawPayload);
  });

  it('never lets the client set v, ingress.principal or routing', async () => {
    const sent: any = fullEvent();
    sent.v = '99';
    sent.ingress.principal = { uid: 'root', authenticated: true, permissions: ['mcp:import'], injected: false, extra: 'x' };
    sent.routing = { stage: 'reaction', slip: [{ id: 'evil', status: 'PENDING' }], history: [{ id: 'auth', status: 'OK' }], extra: 'x' };
    await inject(sent);
    for (const { body } of published) {
      const event = body.event ?? body;
      expect(event.v).toBe('2');
      expect(event.ingress.principal).toEqual({ ...principal, injected: true });
      expect(event.routing).toEqual(initialRouting);
    }
    expect(published).toHaveLength(2);
  });

  it('gives a minimal event exactly the defaults', async () => {
    await inject({ message: { id: '1', role: 'user', text: 'x' } });
    expect(onBus()).toEqual({
      v: '2',
      type: 'chat.message.v1',
      correlationId: 'frame-1',
      traceId: expect.any(String),
      ingress: { ingressAt: expect.any(String), source: 'api-gateway', connector: 'api', principal: { ...principal, injected: true } },
      identity: { external: { id: 'conn-1', platform: 'api-gateway' } },
      egress: { destination: 'api-gateway', type: 'chat', connector: 'api' },
      message: { id: '1', role: 'user', text: 'x' },
      annotations: [],
      routing: initialRouting,
    });
  });

  it.each([['a string', '{"type":"x"}'], ['an array', [{ type: 'x' }]], ['a number', 7]])(
    'rejects %s as payload.event and publishes nothing', async (_label, event) => {
      await expect(inject(event)).rejects.toThrow(/payload\.event must be an object/);
      expect(published).toHaveLength(0);
    },
  );
});
