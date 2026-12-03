/**
 * Sprint 71 (BL-005): Bit heartbeat publishing from the Bit base class.
 *
 * Covers: interval and payload, unique per-beat correlationId (Redis idempotency), health from the
 * readiness check, flag/interval gating, started advertising heartbeatIntervalMs, close() ordering
 * (no heartbeat after stopped), unref'd timer, fail-open publishing, no overlapping publishes, and the
 * api-gateway start() override path.
 */

import { Bit } from '../base-server';
import { features, FF_BIT_LIFECYCLE_EVENTS } from '../feature-flags';
import {
  INTERNAL_BIT_HEARTBEAT_V1,
  INTERNAL_BIT_STARTED_V1,
  INTERNAL_BIT_STOPPED_V1,
  isBitHeartbeatEventV1,
} from '../../types/events';

type Published = { subject: string; payload: any; attrs: any; opts?: any };

describe('Bit heartbeats (Sprint 71, BL-005)', () => {
  const messageBus = require('../../services/message-bus');
  const originalCreatePublisher = messageBus.createMessagePublisher;
  const savedEnv = { ...process.env };
  let published: Published[];
  let publishImpl: (subject: string, payload: any, attrs: any, opts?: any) => Promise<void>;
  const bits: Bit[] = [];

  beforeEach(() => {
    jest.useFakeTimers();
    published = [];
    publishImpl = async (subject, payload, attrs, opts) => { published.push({ subject, payload, attrs, opts }); };
    messageBus.createMessagePublisher = jest.fn((subject: string) => ({
      publishJson: (payload: any, attrs: any, opts?: any) => publishImpl(subject, payload, attrs, opts),
    }));
    delete process.env.BIT_HEARTBEAT_INTERVAL_MS;
    delete process.env.BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS;
    features.reset();
    features.setOverride(FF_BIT_LIFECYCLE_EVENTS, 'true');
  });

  afterEach(async () => {
    publishImpl = async () => undefined;
    for (const b of bits.splice(0)) {
      try { await b.close('test-cleanup'); } catch { /* ignore */ }
    }
    jest.useRealTimers();
    messageBus.createMessagePublisher = originalCreatePublisher;
    features.reset();
    process.env = { ...savedEnv };
  });

  function makeBit(serviceName: string, opts: Record<string, unknown> = {}): Bit {
    const bit = new Bit({ serviceName, mcpExposure: 'platform-only', ...opts } as any);
    (bit as any).app.listen = (_port: number, _host: string, cb: () => void) => { cb(); return { close() {} }; };
    bits.push(bit);
    return bit;
  }

  const ofType = (topic: string) => published.filter((p) => p.attrs?.type === topic);
  const heartbeats = () => ofType(INTERNAL_BIT_HEARTBEAT_V1);

  it('publishes a valid heartbeat every BIT_HEARTBEAT_INTERVAL_MS (default 30000)', async () => {
    const bit = makeBit('hb-default');
    await bit.start(3201);
    expect(heartbeats()).toHaveLength(0);

    await jest.advanceTimersByTimeAsync(29_999);
    expect(heartbeats()).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(1);
    expect(heartbeats()).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(heartbeats()).toHaveLength(3);

    const hb = heartbeats()[0];
    expect(hb.subject).toBe(`${(bit as any).config.busPrefix || ''}${INTERNAL_BIT_HEARTBEAT_V1}`);
    expect(hb.attrs).toEqual({ source: 'hb-default', type: INTERNAL_BIT_HEARTBEAT_V1 });
    const e = hb.payload;
    expect(isBitHeartbeatEventV1(e)).toBe(true);
    expect(e).toMatchObject({
      v: '1',
      eventType: 'heartbeat',
      bitName: 'hb-default',
      mcpExposure: 'platform-only',
      port: 3201,
      heartbeatIntervalMs: 30000,
      metadata: { health: 'healthy', uptime: 30000 },
    });
    expect(e.metadata.toolCount).toBeGreaterThan(0); // bit.* control plane
    const started = ofType(INTERNAL_BIT_STARTED_V1)[0].payload;
    expect(e.instanceId).toBe(started.instanceId);
  });

  it('gives every heartbeat a unique correlationId (Redis idempotency keys on it)', async () => {
    const bit = makeBit('hb-ids');
    await bit.start(3202);
    await jest.advanceTimersByTimeAsync(90_000);
    const ids = heartbeats().map((h) => h.payload.correlationId);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    const instanceId = heartbeats()[0].payload.instanceId;
    expect(ids).toEqual([1, 2, 3].map((n) => `bit-hb-ids-${instanceId}-heartbeat-${n}`));
  });

  it('BL-018: heartbeats carry a message TTL of max(300 s, 3 x interval); started and stopped do not', async () => {
    const bit = makeBit('hb-ttl');
    await bit.start(3210);
    await jest.advanceTimersByTimeAsync(60_000);
    await bit.close('test');
    expect(heartbeats()).toHaveLength(2);
    for (const hb of heartbeats()) expect(hb.opts).toEqual({ ttlSeconds: 300 });
    expect(ofType(INTERNAL_BIT_STARTED_V1)[0].opts).toBeUndefined();
    expect(ofType(INTERNAL_BIT_STOPPED_V1)[0].opts).toBeUndefined();
  });

  it('BL-018: a long interval stretches the heartbeat TTL to three intervals', async () => {
    process.env.BIT_HEARTBEAT_INTERVAL_MS = '200000';
    const bit = makeBit('hb-ttl-long');
    await bit.start(3211);
    await jest.advanceTimersByTimeAsync(200_000);
    expect(heartbeats()).toHaveLength(1);
    expect(heartbeats()[0].opts).toEqual({ ttlSeconds: 600 });
  });

  it('honors a custom interval and advertises it on started', async () => {
    process.env.BIT_HEARTBEAT_INTERVAL_MS = '5000';
    const bit = makeBit('hb-custom');
    await bit.start(3203);
    expect(ofType(INTERNAL_BIT_STARTED_V1)[0].payload.heartbeatIntervalMs).toBe(5000);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(heartbeats()).toHaveLength(3);
    expect(heartbeats()[0].payload.heartbeatIntervalMs).toBe(5000);
  });

  it('BIT_HEARTBEAT_INTERVAL_MS=0 disables heartbeats; started does not advertise an interval', async () => {
    process.env.BIT_HEARTBEAT_INTERVAL_MS = '0';
    const bit = makeBit('hb-zero');
    await bit.start(3204);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(heartbeats()).toHaveLength(0);
    expect(ofType(INTERNAL_BIT_STARTED_V1)[0].payload).not.toHaveProperty('heartbeatIntervalMs');
    expect((bit as any).heartbeatTimer).toBeUndefined();
  });

  it('flag off: no timer, no heartbeats', async () => {
    features.setOverride(FF_BIT_LIFECYCLE_EVENTS, 'false');
    const bit = makeBit('hb-off');
    await bit.start(3205);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(heartbeats()).toHaveLength(0);
    expect((bit as any).heartbeatTimer).toBeUndefined();
  });

  it.each([
    ['healthy', () => true],
    ['degraded', () => false],
    ['degraded', async () => false],
    ['unhealthy', () => { throw new Error('db down'); }],
    ['unhealthy', () => Promise.reject(new Error('db down'))],
  ])('reports health=%s from the readiness check', async (expected, readinessCheck) => {
    const bit = makeBit(`hb-health-${expected}`, { readinessCheck });
    await bit.start(3206);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(heartbeats()[0].payload.metadata.health).toBe(expected);
  });

  it('reports unhealthy when the readiness check hangs past the publish timeout', async () => {
    process.env.BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS = '1000';
    const bit = makeBit('hb-hang', { readinessCheck: () => new Promise<boolean>(() => undefined) });
    await bit.start(3207);
    await jest.advanceTimersByTimeAsync(31_000);
    expect(heartbeats()).toHaveLength(1);
    expect(heartbeats()[0].payload.metadata.health).toBe('unhealthy');
  });

  it('close() stops heartbeats before publishing stopped; none follows stopped', async () => {
    const bit = makeBit('hb-close');
    await bit.start(3208);
    await jest.advanceTimersByTimeAsync(30_000);
    await bit.close('signal:SIGTERM');
    await jest.advanceTimersByTimeAsync(120_000);

    const types = published.map((p) => p.attrs?.type).filter((t) => t !== 'internal.mcp.registration.v1');
    expect(types).toEqual([INTERNAL_BIT_STARTED_V1, INTERNAL_BIT_HEARTBEAT_V1, INTERNAL_BIT_STOPPED_V1]);
    expect((bit as any).heartbeatTimer).toBeUndefined();
  });

  it('close() waits for an in-flight heartbeat, so stopped is always published last', async () => {
    const bit = makeBit('hb-inflight');
    await bit.start(3209);
    let release!: () => void;
    publishImpl = (subject, payload, attrs) => {
      if (attrs?.type === INTERNAL_BIT_HEARTBEAT_V1) {
        return new Promise<void>((resolve) => { release = () => { published.push({ subject, payload, attrs }); resolve(); }; });
      }
      published.push({ subject, payload, attrs });
      return Promise.resolve();
    };
    await jest.advanceTimersByTimeAsync(30_000); // heartbeat publish now pending
    const closing = bit.close('signal:SIGTERM');
    await jest.advanceTimersByTimeAsync(10);
    expect(ofType(INTERNAL_BIT_STOPPED_V1)).toHaveLength(0); // close() is waiting
    release();
    await closing;
    const order = published.map((p) => p.attrs?.type).filter((t) => t === INTERNAL_BIT_HEARTBEAT_V1 || t === INTERNAL_BIT_STOPPED_V1);
    expect(order).toEqual([INTERNAL_BIT_HEARTBEAT_V1, INTERNAL_BIT_STOPPED_V1]);
  });

  it('unref()s the timer so heartbeats never keep the process alive', async () => {
    const unref = jest.fn();
    const realSetInterval = global.setInterval;
    const spy = jest.spyOn(global, 'setInterval').mockImplementation(((fn: any, ms: number) => {
      const t: any = realSetInterval(fn, ms);
      t.unref = unref;
      return t;
    }) as any);
    try {
      const bit = makeBit('hb-unref');
      await bit.start(3210);
      expect(unref).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('a throwing or hanging publisher never throws out of the timer, and later beats still run', async () => {
    process.env.BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS = '1000';
    const bit = makeBit('hb-failing');
    await bit.start(3211);
    const warn = jest.spyOn(bit.getLogger(), 'warn');

    publishImpl = async () => { throw new Error('bus down'); };
    await jest.advanceTimersByTimeAsync(30_000);
    expect(warn).toHaveBeenCalledWith('bit_lifecycle.event_publish_failed', expect.objectContaining({
      eventType: 'heartbeat', consecutiveFailures: 1,
    }));

    publishImpl = () => new Promise<void>(() => undefined); // hangs; bounded by the publish timeout
    await jest.advanceTimersByTimeAsync(31_000);

    publishImpl = async (subject, payload, attrs, opts) => { published.push({ subject, payload, attrs, opts }); };
    await jest.advanceTimersByTimeAsync(30_000);
    expect(heartbeats()).toHaveLength(1);
    // Only the first failure of the streak warns; the second is debug.
    expect(warn.mock.calls.filter(([m]) => m === 'bit_lifecycle.event_publish_failed')).toHaveLength(1);
  });

  it('skips a tick while the previous heartbeat is still publishing (no pile-up)', async () => {
    process.env.BIT_HEARTBEAT_INTERVAL_MS = '1000';
    process.env.BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS = '10000';
    const bit = makeBit('hb-pileup');
    await bit.start(3212);
    let attempts = 0;
    publishImpl = (_s, _p, attrs) => {
      if (attrs?.type !== INTERNAL_BIT_HEARTBEAT_V1) return Promise.resolve();
      attempts++;
      return new Promise<void>(() => undefined);
    };
    await jest.advanceTimersByTimeAsync(5_000);
    expect(attempts).toBe(1);

    // close() waits for the stuck heartbeat, but only up to the publish timeout. The stuck publish began
    // on the first tick (t=1 s), so its 10 s timeout fires at t=11 s; now is t=5 s.
    let closed = false;
    const closing = bit.close('signal:SIGTERM').then(() => { closed = true; });
    await jest.advanceTimersByTimeAsync(5_000); // t=10 s
    expect(closed).toBe(false);
    await jest.advanceTimersByTimeAsync(1_000); // t=11 s
    await closing;
    expect(closed).toBe(true);
    expect(attempts).toBe(1);
  });

  it('logs each successful heartbeat at debug, not info', async () => {
    const bit = makeBit('hb-logs');
    await bit.start(3213);
    const info = jest.spyOn(bit.getLogger(), 'info');
    const debug = jest.spyOn(bit.getLogger(), 'debug');
    await jest.advanceTimersByTimeAsync(30_000);
    expect(debug).toHaveBeenCalledWith('bit_lifecycle.event_published', expect.objectContaining({ eventType: 'heartbeat' }));
    expect(info).not.toHaveBeenCalledWith('bit_lifecycle.event_published', expect.anything());
  });

  it('Bits that override start() and call publishLifecycleStarted() (api-gateway pattern) heartbeat too', async () => {
    class OwnListenerBit extends Bit {
      constructor() { super({ serviceName: 'hb-own-listener', mcpExposure: 'platform-only' }); }
      async start(port: number): Promise<void> {
        (this.getApp().locals as any).port = port;
        await this.publishLifecycleStarted();
        await this.publishLifecycleStarted(); // idempotent: one timer
      }
    }
    const bit = new OwnListenerBit();
    bits.push(bit);
    await bit.start(3214);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(heartbeats()).toHaveLength(2);
    expect(heartbeats()[0].payload.bitName).toBe('hb-own-listener');
  });

  it('BL-013: started and heartbeats carry the same instanceStartedAt; stopped does not', async () => {
    const bit = makeBit('hb-instance-start');
    await bit.start(3215);
    await jest.advanceTimersByTimeAsync(30_000);
    await bit.close('signal:SIGTERM');
    const started = ofType(INTERNAL_BIT_STARTED_V1)[0].payload;
    const hb = heartbeats()[0].payload;
    expect(started.instanceStartedAt).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
    expect(hb.instanceStartedAt).toBe(started.instanceStartedAt);
    expect(ofType(INTERNAL_BIT_STOPPED_V1)[0].payload).not.toHaveProperty('instanceStartedAt');
  });

  it('BL-013: heartbeats advertise mcpAuth=bearer exactly like started (never the token)', async () => {
    process.env.MCP_AUTH_TOKEN = 'super-secret-token-value';
    const bit = makeBit('hb-auth');
    await bit.start(3216);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(ofType(INTERNAL_BIT_STARTED_V1)[0].payload.mcpAuth).toBe('bearer');
    expect(heartbeats()[0].payload.mcpAuth).toBe('bearer');
    expect(JSON.stringify(heartbeats()[0].payload)).not.toContain('super-secret-token-value');
  });

  it('a Bit that never started never heartbeats', async () => {
    makeBit('hb-never-started');
    await jest.advanceTimersByTimeAsync(120_000);
    expect(heartbeats()).toHaveLength(0);
  });
});
