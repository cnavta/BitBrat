/**
 * Sprint 71 (BL-018): per-message TTL in the NATS driver.
 *
 * The fake JetStream below mirrors NATS 2.15.3 as observed against a real server (request-log REQ-018):
 * a `Nats-TTL` publish to a stream without `allow_msg_ttl` fails with API error 10166, and
 * streams.update() merges the given fields into the current config. `serverIgnoresTtl` mirrors
 * NATS 2.10, which accepts the update but drops the unknown field.
 */
import { jest } from '@jest/globals';

type FakeOpts = { allowMsgTtl?: boolean; serverIgnoresTtl?: boolean; updateError?: string };
const SEVEN_DAYS_NS = 604_800 * 1e9;

describe('NatsPublisher per-message TTL (Sprint 71, BL-018)', () => {
  const OLD_ENV = process.env;
  let log: { debug: jest.Mock; info: jest.Mock; warn: jest.Mock; error: jest.Mock; trace: jest.Mock };

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...OLD_ENV, BUS_PREFIX: 'test.' };
    log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), trace: jest.fn() };
    jest.doMock('../../../common/logging', () => ({ logger: log }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  function fakeNats(opts: FakeOpts = {}) {
    const config: Record<string, unknown> = {
      // max_age is already the 7-day default (BL-019), so these tests only see the TTL update.
      name: 'BITBRAT', subjects: ['test.>'], retention: 'limits', max_age: SEVEN_DAYS_NS, allow_msg_ttl: opts.allowMsgTtl ?? false,
    };
    const published: Array<{ subject: string; ttl?: string; type?: string }> = [];
    const info = jest.fn(async () => ({ config: { ...config } }));
    const update = jest.fn(async (_name: string, cfg: Record<string, unknown>) => {
      if (opts.updateError) throw new Error(opts.updateError);
      const { allow_msg_ttl, ...rest } = cfg;
      Object.assign(config, opts.serverIgnoresTtl ? rest : cfg);
      if (opts.serverIgnoresTtl) delete config.allow_msg_ttl;
      return { config: { ...config } };
    });
    const publish = jest.fn(async (subject: string, _data: Uint8Array, o: any) => {
      const ttl = o?.headers?.get('Nats-TTL');
      if (ttl && config.allow_msg_ttl !== true && !opts.serverIgnoresTtl) {
        const e: any = new Error('per-message ttl is disabled');
        e.api_error = { code: 400, err_code: 10166, description: 'per-message ttl is disabled' };
        throw e;
      }
      published.push({ subject, ttl, type: o?.headers?.get('type') });
      return { seq: published.length };
    });
    jest.doMock('nats', () => ({
      connect: async () => ({
        jetstream: () => ({ publish }),
        jetstreamManager: async () => ({
          streams: { list: () => ({ next: async () => [{ config: { ...config } }] }), info, update },
        }),
        flush: async () => {},
      }),
      StringCodec: () => ({ encode: (s: string) => Buffer.from(s) }),
      headers: () => {
        const m = new Map<string, string>();
        return { set: (k: string, v: string) => m.set(k, v), get: (k: string) => m.get(k), encode: () => new Uint8Array() };
      },
      consumerOpts: () => ({}),
      createInbox: () => 'inbox',
    }));
    return { config, published, info, update, publish };
  }

  const load = async () => (await import('../nats-driver')).NatsPublisher;

  it('enables allow_msg_ttl on first use (with the stream max_age, nothing else) and sends Nats-TTL', async () => {
    const nats = fakeNats();
    const NatsPublisher = await load();
    const pub = new NatsPublisher('internal.bit.heartbeat.v1');

    await pub.publishJson({ n: 1 }, { type: 'internal.bit.heartbeat.v1' }, { ttlSeconds: 300 });
    await pub.publishJson({ n: 2 }, { type: 'internal.bit.heartbeat.v1' }, { ttlSeconds: 300 });

    expect(nats.update).toHaveBeenCalledTimes(1);
    // max_age is written too, so a concurrent read-modify-write cannot put back an old value (BL-019).
    expect(nats.update).toHaveBeenCalledWith('BITBRAT', { allow_msg_ttl: true, max_age: SEVEN_DAYS_NS });
    expect(nats.config).toMatchObject({ allow_msg_ttl: true, max_age: SEVEN_DAYS_NS, retention: 'limits', subjects: ['test.>'] });
    expect(nats.published).toEqual([
      { subject: 'test.internal.bit.heartbeat.v1', ttl: '300s', type: 'internal.bit.heartbeat.v1' },
      { subject: 'test.internal.bit.heartbeat.v1', ttl: '300s', type: 'internal.bit.heartbeat.v1' },
    ]);
    expect(nats.info).toHaveBeenCalledTimes(1); // enabled state is cached per process
    expect(log.info).toHaveBeenCalledWith('nats.stream.msg_ttl_enabled', { stream: 'BITBRAT' });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('does not update a stream that already allows TTLs', async () => {
    const nats = fakeNats({ allowMsgTtl: true });
    const pub = new (await load())('internal.bit.heartbeat.v1');
    await pub.publishJson({}, {}, { ttlSeconds: 300 });
    expect(nats.update).not.toHaveBeenCalled();
    expect(nats.published[0].ttl).toBe('300s');
    expect(log.info).not.toHaveBeenCalledWith('nats.stream.msg_ttl_enabled', expect.anything());
  });

  it('adds the TTL header even when there are no attributes', async () => {
    const nats = fakeNats({ allowMsgTtl: true });
    const pub = new (await load())('internal.bit.heartbeat.v1');
    await pub.publishJson({}, undefined, { ttlSeconds: 60 });
    expect(nats.published[0].ttl).toBe('60s');
  });

  it.each([
    ['no options', undefined],
    ['ttlSeconds 0', { ttlSeconds: 0 }],
    ['negative ttlSeconds', { ttlSeconds: -5 }],
    ['NaN ttlSeconds', { ttlSeconds: Number.NaN }],
  ])('publishes without a TTL and never touches the stream for %s', async (_label, options) => {
    const nats = fakeNats();
    const pub = new (await load())('internal.ingress.v1');
    await pub.publishJson({}, { type: 'x' }, options as any);
    expect(nats.published).toEqual([{ subject: 'test.internal.ingress.v1', ttl: undefined, type: 'x' }]);
    expect(nats.info).not.toHaveBeenCalled();
    expect(nats.update).not.toHaveBeenCalled();
  });

  it('rounds a fractional TTL up to whole seconds (minimum 1)', async () => {
    const nats = fakeNats({ allowMsgTtl: true });
    const pub = new (await load())('internal.bit.heartbeat.v1');
    await pub.publishJson({}, {}, { ttlSeconds: 2.5 });
    await pub.publishJson({}, {}, { ttlSeconds: 0.2 });
    expect(nats.published.map((p) => p.ttl)).toEqual(['3s', '1s']);
  });

  it('concurrent first publishes share one enable attempt', async () => {
    const nats = fakeNats();
    const NatsPublisher = await load();
    const a = new NatsPublisher('internal.bit.heartbeat.v1');
    const b = new NatsPublisher('internal.other.v1');
    await Promise.all([1, 2, 3].flatMap(() => [
      a.publishJson({}, {}, { ttlSeconds: 300 }),
      b.publishJson({}, {}, { ttlSeconds: 30 }),
    ]));
    expect(nats.info).toHaveBeenCalledTimes(1);
    expect(nats.update).toHaveBeenCalledTimes(1);
    expect(nats.published).toHaveLength(6);
    expect(nats.published.every((p) => p.ttl)).toBe(true);
  });

  it('server ignores the field (NATS < 2.11): publishes without a TTL, warns once, retries after 60 s', async () => {
    const nats = fakeNats({ serverIgnoresTtl: true });
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const pub = new (await load())('internal.bit.heartbeat.v1');

    await pub.publishJson({}, {}, { ttlSeconds: 300 });
    expect(nats.published).toEqual([{ subject: 'test.internal.bit.heartbeat.v1', ttl: undefined, type: undefined }]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith('nats.stream.msg_ttl_unavailable', expect.objectContaining({
      stream: 'BITBRAT', error: expect.stringContaining('NATS 2.11+'), effect: 'messages are published without a TTL',
    }));

    now += 59_999;
    await pub.publishJson({}, {}, { ttlSeconds: 300 });
    expect(nats.info).toHaveBeenCalledTimes(1); // still backing off

    now += 1;
    await pub.publishJson({}, {}, { ttlSeconds: 300 });
    expect(nats.info).toHaveBeenCalledTimes(2); // retried
    expect(log.warn).toHaveBeenCalledTimes(1); // later failures log at debug
    expect(log.debug).toHaveBeenCalledWith('nats.stream.msg_ttl_unavailable', expect.anything());
    expect(nats.published).toHaveLength(3);
    expect(nats.published.every((p) => p.ttl === undefined)).toBe(true);
  });

  it('a failing stream update never blocks the publish', async () => {
    const nats = fakeNats({ updateError: 'permission denied' });
    const pub = new (await load())('internal.bit.heartbeat.v1');
    await expect(pub.publishJson({}, {}, { ttlSeconds: 300 })).resolves.toBe('1');
    expect(nats.published[0].ttl).toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith('nats.stream.msg_ttl_unavailable', expect.objectContaining({ error: 'permission denied' }));
  });

  it('without BUS_PREFIX there is no managed stream: no TTL, no stream calls', async () => {
    delete process.env.BUS_PREFIX;
    const nats = fakeNats();
    const pub = new (await load())('internal.bit.heartbeat.v1');
    await pub.publishJson({}, {}, { ttlSeconds: 300 });
    expect(nats.info).not.toHaveBeenCalled();
    expect(nats.published[0]).toEqual({ subject: 'internal.bit.heartbeat.v1', ttl: undefined, type: undefined });
    expect(log.warn).toHaveBeenCalledWith('nats.stream.msg_ttl_unavailable', expect.objectContaining({
      error: expect.stringContaining('BUS_PREFIX'),
    }));
  });

  it('re-enables and resends once when the stream lost allow_msg_ttl (error 10166)', async () => {
    const nats = fakeNats();
    const pub = new (await load())('internal.bit.heartbeat.v1');
    await pub.publishJson({}, {}, { ttlSeconds: 300 });
    expect(nats.update).toHaveBeenCalledTimes(1);

    nats.config.allow_msg_ttl = false; // e.g. the stream was deleted and re-created
    await expect(pub.publishJson({ n: 2 }, {}, { ttlSeconds: 300 })).resolves.toBe('2');
    expect(log.warn).toHaveBeenCalledWith('nats.stream.msg_ttl_lost', expect.objectContaining({ stream: 'BITBRAT' }));
    expect(nats.update).toHaveBeenCalledTimes(2);
    expect(nats.publish).toHaveBeenCalledTimes(3); // 1 + failed attempt + resend
    expect(nats.published.map((p) => p.ttl)).toEqual(['300s', '300s']);
  });

  it('other publish errors still propagate', async () => {
    const nats = fakeNats({ allowMsgTtl: true });
    nats.publish.mockImplementationOnce(async () => { throw new Error('no responders'); });
    const pub = new (await load())('internal.bit.heartbeat.v1');
    await expect(pub.publishJson({}, {}, { ttlSeconds: 300 })).rejects.toThrow('no responders');
    expect(nats.publish).toHaveBeenCalledTimes(1);
  });
});

describe('Drivers without message TTL accept and ignore the option (BL-018)', () => {
  it('NoopPublisher', async () => {
    const { NoopPublisher } = await import('../noop-driver');
    await expect(new NoopPublisher('internal.bit.heartbeat.v1').publishJson({}, {}, { ttlSeconds: 300 })).resolves.toBeNull();
  });
});
