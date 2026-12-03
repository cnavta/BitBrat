/**
 * Sprint 71 (BL-019): 7-day max_age on the BITBRAT stream.
 *
 * The fake JetStream manager behaves like nats.js 2.x and NATS 2.15.3 (request-log REQ-019/REQ-020):
 * streams.update() reads the current config, merges the given fields and sends the whole config back,
 * and the server refuses to turn allow_msg_ttl off once it is on. `between` runs after an update's read
 * and before its write, so a test can play another Bit updating the stream at the same moment.
 */
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { jest } from '@jest/globals';

type Config = Record<string, any>;
type FakeOpts = {
  initial?: Config | null; // null: the stream does not exist yet
  updateError?: string;
  between?: (call: number, read: Config, config: Config) => void;
};

const SEVEN_DAYS_S = 604_800;
const SEVEN_DAYS_NS = SEVEN_DAYS_S * 1e9;

describe('NATS driver stream max_age (Sprint 71, BL-019)', () => {
  const OLD_ENV = process.env;
  let log: { debug: jest.Mock; info: jest.Mock; warn: jest.Mock; error: jest.Mock; trace: jest.Mock };

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...OLD_ENV, BUS_PREFIX: 'test.' };
    delete process.env.NATS_STREAM_MAX_AGE_SECONDS;
    log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), trace: jest.fn() };
    jest.doMock('../../../common/logging', () => ({ logger: log }));
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  function fakeNats(opts: FakeOpts = {}) {
    const state: { config: Config | null } = {
      config: opts.initial === null ? null : {
        // How ensureStream() created staging's stream before BL-019 (server defaults).
        name: 'BITBRAT', subjects: ['test.>'], retention: 'limits', storage: 'file', discard: 'old',
        max_age: 0, max_msgs: -1, max_bytes: -1, duplicate_window: 120e9, allow_msg_ttl: false,
        ...opts.initial,
      },
    };
    const list = jest.fn(() => ({ next: async () => (state.config ? [{ config: { ...state.config } }] : []) }));
    const add = jest.fn(async (cfg: Config) => {
      state.config = { retention: 'limits', duplicate_window: 120e9, allow_msg_ttl: false, ...cfg };
      return { config: { ...state.config } };
    });
    const info = jest.fn(async () => ({ config: { ...state.config } }));
    const update = jest.fn(async (_name: string, cfg: Config) => {
      if (opts.updateError) throw new Error(opts.updateError);
      const read = { ...state.config };
      opts.between?.(update.mock.calls.length - 1, read, state.config!);
      const sent = { ...read, ...cfg };
      if (state.config!.allow_msg_ttl === true && sent.allow_msg_ttl !== true) {
        throw new Error('message TTL status can not be disabled');
      }
      state.config = sent;
      return { config: { ...state.config } };
    });
    const publish = jest.fn(async (_subject: string, _data: Uint8Array, o: any) => ({ seq: o?.headers ? 2 : 1 }));
    jest.doMock('nats', () => ({
      connect: async () => ({
        jetstream: () => ({ publish }),
        jetstreamManager: async () => ({ streams: { list, add, info, update } }),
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
    return { state, list, add, info, update, publish };
  }

  const load = async () => (await import('../nats-driver')).NatsPublisher;
  const changedKeys = (a: Config, b: Config) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));

  it('creates a missing stream with max_age 7 days', async () => {
    const nats = fakeNats({ initial: null });
    await new (await load())('internal.ingress.v1').publishJson({});
    expect(nats.add).toHaveBeenCalledWith({ name: 'BITBRAT', subjects: ['test.>'], max_age: SEVEN_DAYS_NS });
    expect(nats.update).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith('nats.stream.created', { stream: 'BITBRAT', subjects: ['test.>'], maxAgeSeconds: SEVEN_DAYS_S });
  });

  it.each([
    ['no max_age (how staging was created)', 0],
    ['a different max_age set by hand', 30 * 86_400 * 1e9],
  ])('sets max_age 7 days on an existing stream with %s, changing nothing else', async (_label, fromNs) => {
    const nats = fakeNats({ initial: { max_age: fromNs } });
    const before = { ...nats.state.config };
    await new (await load())('internal.ingress.v1').publishJson({});
    expect(nats.update).toHaveBeenCalledTimes(1);
    expect(nats.update).toHaveBeenCalledWith('BITBRAT', { max_age: SEVEN_DAYS_NS });
    expect(changedKeys(before, nats.state.config!)).toEqual(['max_age']);
    expect(nats.state.config!.max_age).toBe(SEVEN_DAYS_NS);
    expect(log.info).toHaveBeenCalledWith('nats.stream.max_age_updated', {
      stream: 'BITBRAT', fromSeconds: fromNs / 1e9, toSeconds: SEVEN_DAYS_S,
    });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('leaves a stream that already has the right max_age alone, and checks once per process', async () => {
    const nats = fakeNats({ initial: { max_age: SEVEN_DAYS_NS } });
    const NatsPublisher = await load();
    await new NatsPublisher('internal.ingress.v1').publishJson({});
    await new NatsPublisher('internal.egress.v1').publishJson({});
    expect(nats.update).not.toHaveBeenCalled();
    expect(nats.list).toHaveBeenCalledTimes(1);
    expect(log.info).not.toHaveBeenCalled();
  });

  it.each(['86400', ' 86400 ', '120', '31536000'])('NATS_STREAM_MAX_AGE_SECONDS=%p overrides the default', async (value) => {
    process.env.NATS_STREAM_MAX_AGE_SECONDS = value;
    const nats = fakeNats();
    await new (await load())('internal.ingress.v1').publishJson({});
    expect(nats.state.config!.max_age).toBe(Number(value) * 1e9);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each(['0', '-5', 'abc', '119', '1.5', '31536001', '1e20', 'Infinity'])(
    'an invalid NATS_STREAM_MAX_AGE_SECONDS=%p falls back to 7 days with a warning (never unlimited)',
    async (value) => {
      process.env.NATS_STREAM_MAX_AGE_SECONDS = value;
      const nats = fakeNats();
      await new (await load())('internal.ingress.v1').publishJson({});
      expect(nats.state.config!.max_age).toBe(SEVEN_DAYS_NS);
      expect(log.warn).toHaveBeenCalledWith('nats.stream.max_age_invalid', expect.objectContaining({
        value, usingSeconds: SEVEN_DAYS_S,
      }));
    },
  );

  it('retries once when another Bit turns on allow_msg_ttl between the read and the write', async () => {
    const nats = fakeNats({
      between: (call, _read, config) => { if (call === 0) config.allow_msg_ttl = true; },
    });
    await new (await load())('internal.ingress.v1').publishJson({});
    expect(nats.update).toHaveBeenCalledTimes(2);
    expect(log.debug).toHaveBeenCalledWith('nats.stream.max_age_retry', expect.objectContaining({
      error: 'message TTL status can not be disabled',
    }));
    expect(nats.state.config).toMatchObject({ allow_msg_ttl: true, max_age: SEVEN_DAYS_NS });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('the TTL update never puts back a max_age it read before another Bit set it', async () => {
    // Call 0: this Bit's max_age update. Call 1: the TTL update, whose read is stale (max_age 0).
    const nats = fakeNats({ between: (call, read) => { if (call === 1) read.max_age = 0; } });
    await new (await load())('internal.bit.heartbeat.v1').publishJson({}, {}, { ttlSeconds: 300 });
    expect(nats.update).toHaveBeenCalledTimes(2);
    expect(nats.state.config).toMatchObject({ allow_msg_ttl: true, max_age: SEVEN_DAYS_NS });
  });

  it('a failing update never blocks publishing, and the next publisher tries again', async () => {
    const nats = fakeNats({ updateError: 'permission denied' });
    const NatsPublisher = await load();
    await expect(new NatsPublisher('internal.ingress.v1').publishJson({})).resolves.toBe('1');
    expect(nats.update).toHaveBeenCalledTimes(2); // first try + one retry
    expect(log.warn).toHaveBeenCalledWith('nats.stream.ensure_failed', { stream: 'BITBRAT', error: 'permission denied' });

    await new NatsPublisher('internal.egress.v1').publishJson({});
    expect(nats.list).toHaveBeenCalledTimes(2);
    expect(nats.update).toHaveBeenCalledTimes(4);
  });

  it('without BUS_PREFIX the stream is not touched', async () => {
    delete process.env.BUS_PREFIX;
    const nats = fakeNats();
    await new (await load())('internal.ingress.v1').publishJson({});
    expect(nats.list).not.toHaveBeenCalled();
    expect(nats.update).not.toHaveBeenCalled();
  });
});

describe('Stream max_age default matches architecture.yaml (BL-019)', () => {
  it('DEFAULT_STREAM_MAX_AGE_SECONDS equals infrastructure.docker.messaging.config.retention', async () => {
    jest.resetModules();
    const { DEFAULT_STREAM_MAX_AGE_SECONDS } = await import('../nats-driver');
    const arch: any = yaml.load(fs.readFileSync(path.resolve(__dirname, '../../../../architecture.yaml'), 'utf8'));
    expect(arch.infrastructure.docker.messaging.config.retention).toBe(DEFAULT_STREAM_MAX_AGE_SECONDS);
    expect(DEFAULT_STREAM_MAX_AGE_SECONDS).toBe(SEVEN_DAYS_S);
  });
});
