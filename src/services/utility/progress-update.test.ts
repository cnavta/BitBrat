import { ProgressUpdateSender } from './progress-update';

const ORIGINAL: any = {
  v: '2',
  correlationId: 'req-1',
  type: 'chat.message.v1',
  ingress: { source: 'ingress.discord', connector: 'discord', channel: 'c-9' },
  identity: { external: { id: '42', platform: 'discord' }, user: { id: 'user-a' } },
  egress: { destination: 'discord', connector: 'discord' },
  message: { id: 'm', role: 'user', text: 'draw a cat' },
  routing: { stage: 'analysis', slip: [{ id: 'llm-bot' }], history: [] },
};
const logger: any = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };

function setup(events: Record<string, any> = { 'req-1': ORIGINAL }) {
  const keys = new Map<string, string>();
  const expiries: Array<number | undefined> = [];
  const redis: any = {
    set: jest.fn(async (key: string, value: string, opts: any) => {
      if (opts?.NX && keys.has(key)) return null;
      keys.set(key, value);
      expiries.push(opts?.EX);
      return 'OK';
    }),
    incr: jest.fn(async (key: string) => { const n = Number(keys.get(key) ?? 0) + 1; keys.set(key, String(n)); return n; }),
    decr: jest.fn(async (key: string) => { const n = Number(keys.get(key) ?? 0) - 1; keys.set(key, String(n)); return n; }),
    del: jest.fn(async (key: string) => Number(keys.delete(key))),
  };
  const claims = { retrieveEventClaim: jest.fn(async (id: string) => (events[id] ? { event: events[id] } : null) as any) };
  const publish = jest.fn().mockResolvedValue(undefined);
  return { sender: new ProgressUpdateSender(claims, redis, publish, 'utility', logger), publish, claims, redis, expiries };
}
const send = (s: ProgressUpdateSender, over: any = {}) =>
  s.send({ message: 'Drawing', correlationId: 'req-1', userId: 'user-a', ...over });

describe('ProgressUpdateSender', () => {
  it('publishes to the channel of the original request as a new, linked event', async () => {
    const { sender, publish } = setup();
    expect(await send(sender, { emoji: '🎨' })).toEqual({ sent: true });

    const [topic, event] = publish.mock.calls[0];
    expect(topic).toBe('internal.egress.v1');
    expect(event).toMatchObject({
      type: 'chat.message.v1',
      ingress: ORIGINAL.ingress,
      identity: ORIGINAL.identity,
      egress: ORIGINAL.egress,
      routing: { stage: 'response', slip: [] },
    });
    expect(event.message).toBeUndefined();
    expect(event.candidates.map((c: any) => c.text)).toEqual(['🎨 Drawing']);
    expect(event.correlationId).toBeTruthy();
    expect(event.correlationId).not.toBe('req-1');
    const link = event.annotations.find((a: any) => a.kind === 'derived_from');
    expect(JSON.parse(link.value)).toMatchObject({ correlationId: 'req-1', source: 'utility' });
  });

  it.each(['user-a', '42', 'discord:42'])('accepts the owner named as %s', async (userId) => {
    expect(await send(setup().sender, { userId })).toEqual({ sent: true });
  });

  it.each([
    ['no correlation ID', { correlationId: undefined }, 'no_correlation_id'],
    ['no user', { userId: undefined }, 'no_user'],
    ['an expired request', { correlationId: 'gone' }, 'request_not_found'],
    ["another user's request", { userId: 'user-b' }, 'not_your_request'],
    ['the same ID on another platform', { userId: 'twitch:42' }, 'not_your_request'],
  ])('refuses %s without publishing', async (_name, over, reason) => {
    const { sender, publish } = setup();
    expect(await send(sender, over)).toEqual({ sent: false, reason });
    expect(publish).not.toHaveBeenCalled();
  });

  it('never looks up an empty correlation ID', async () => {
    const { sender, claims } = setup({ undefined: ORIGINAL });
    await send(sender, { correlationId: undefined });
    expect(claims.retrieveEventClaim).not.toHaveBeenCalled();
  });

  it('refuses a request without an identity', async () => {
    const { sender } = setup({ 'req-1': { ...ORIGINAL, identity: undefined } });
    expect(await send(sender)).toEqual({ sent: false, reason: 'not_your_request' });
  });

  it('sends an identical message once, even when called at the same time', async () => {
    const { sender, publish } = setup();
    const results = await Promise.all([send(sender), send(sender)]);
    expect(results).toEqual([{ sent: true }, { sent: false, reason: 'already_sent' }]);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('sends at most 3 per request, and counts each request separately', async () => {
    const { sender, publish, expiries } = setup({ 'req-1': ORIGINAL, 'req-2': { ...ORIGINAL, correlationId: 'req-2' } });
    for (const message of ['1', '2', '3']) expect(await send(sender, { message })).toEqual({ sent: true });
    expect(await send(sender, { message: '4' })).toEqual({ sent: false, reason: 'limit_reached' });
    expect(await send(sender, { message: '4', correlationId: 'req-2' })).toEqual({ sent: true });
    expect(publish).toHaveBeenCalledTimes(4);
    expect(expiries.every((ex) => ex! > 0)).toBe(true);
  });

  it('reports a publish failure, and a retry can still send and is counted once', async () => {
    const { sender, publish } = setup();
    publish.mockRejectedValueOnce(new Error('bus down'));
    expect(await send(sender)).toEqual({ sent: false, reason: 'unavailable' });
    expect(await send(sender)).toEqual({ sent: true });
    expect(await send(sender, { message: '2' })).toEqual({ sent: true });
    expect(await send(sender, { message: '3' })).toEqual({ sent: true });
  });

  it('reports a Redis failure instead of throwing', async () => {
    const { sender, redis, publish } = setup();
    redis.set.mockRejectedValue(new Error('redis down'));
    expect(await send(sender)).toEqual({ sent: false, reason: 'unavailable' });
    expect(publish).not.toHaveBeenCalled();
  });
});
