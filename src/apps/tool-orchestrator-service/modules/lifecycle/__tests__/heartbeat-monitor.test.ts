/**
 * HeartbeatMonitor + BitLifecycleCoordinator.degradeIfSilent (Sprint 71, BL-007, D4).
 * Uses the real coordinator over the in-memory store so degradation, recovery and races are end to end.
 */
import {
  BitLifecycleCoordinator,
  BIT_REGISTRY_COLLECTION,
  TOOL_REGISTRY_COLLECTION,
  type ToolTransitionBatch,
} from '../bit-lifecycle-coordinator';
import { HeartbeatMonitor } from '../heartbeat-monitor';
import { FakeDocumentStore } from '../__fixtures__/fake-document-store';
import type { BitHeartbeatEventV1 } from '../../../../../types/events';

const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const BASE_TIMEOUT = 90_000;

function registry(bitName: string, over: Record<string, unknown> = {}) {
  return {
    bitName, instanceId: `${bitName}-i1`, category: 'platform', profile: 'core', mcpExposure: 'platform-only',
    host: `${bitName}.bitbrat.local`, port: 3000, healthEndpoint: `http://${bitName}:3000/healthz`,
    status: 'active', startedAt: new Date(T0 - 3_600_000).toISOString(), restartCount: 0,
    lastEventAt: new Date(T0 - 3_600_000).toISOString(), createdAt: 'c', updatedAt: 'u',
    heartbeatIntervalMs: 30_000, ...over,
  };
}
const tool = (id: string, origin: string, status: string, lifecycle?: Record<string, unknown>) =>
  ({ id, status, sourceMetadata: { mcpServer: { name: origin } }, ...(lifecycle && { lifecycle }) });

let seq = 0;
function heartbeat(bitName: string, instanceId: string, atMs: number): BitHeartbeatEventV1 {
  return {
    v: '1', eventType: 'heartbeat', correlationId: `bit-${bitName}-${instanceId}-heartbeat-${++seq}`, instanceId, bitName,
    bitCategory: 'platform', bitProfile: 'core', mcpExposure: 'platform-only', host: `${bitName}.bitbrat.local`, port: 3000,
    healthEndpoint: `http://${bitName}:3000/healthz`, timestamp: new Date(atMs).toISOString(), heartbeatIntervalMs: 30_000,
    metadata: { uptime: 1, health: 'healthy', toolCount: 1 },
  };
}

describe('HeartbeatMonitor (BL-007)', () => {
  let nowMs: number;
  let store: FakeDocumentStore;
  let coordinator: BitLifecycleCoordinator;
  let monitor: HeartbeatMonitor;
  let transitions: ToolTransitionBatch[];
  let reloadTools: jest.Mock;
  let logger: { info: jest.Mock; warn: jest.Mock; debug: jest.Mock; error: jest.Mock };
  const now = () => new Date(nowMs);
  const advance = (ms: number) => { nowMs += ms; };

  beforeEach(() => {
    nowMs = T0;
    store = new FakeDocumentStore();
    transitions = [];
    reloadTools = jest.fn().mockResolvedValue(undefined);
    logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
    coordinator = new BitLifecycleCoordinator({
      store,
      mcpServerStore: { upsert: jest.fn(), watch: () => () => {} },
      logger,
      isSelf: () => false,
      selfName: 'tool-orchestrator',
      reloadTools,
      onToolTransitions: (b) => { transitions.push(b); },
      now,
    });
    monitor = new HeartbeatMonitor({ store, coordinator, logger, baseTimeoutMs: BASE_TIMEOUT, checkIntervalMs: 60_000, now });
  });

  afterEach(() => monitor.stop());

  const bitDoc = (n: string) => store.peek(BIT_REGISTRY_COLLECTION, n);
  const toolDoc = (id: string) => store.peek(TOOL_REGISTRY_COLLECTION, id);
  /** Start the monitor and move past the startup grace for a 90 s timeout. */
  const startPastGrace = (extraMs = 0) => { monitor.start(); advance(BASE_TIMEOUT + 1 + extraMs); };

  describe('staleness threshold', () => {
    it('degrades a Bit silent for longer than max(BIT_HEARTBEAT_TIMEOUT_MS, 3 x interval)', async () => {
      startPastGrace(90_000); // past the grace of the 180 s timeout too
      store.seed(BIT_REGISTRY_COLLECTION, 'fresh', registry('fresh', { lastHeartbeatAt: new Date(nowMs - 90_000).toISOString() }));
      store.seed(BIT_REGISTRY_COLLECTION, 'stale', registry('stale', { lastHeartbeatAt: new Date(nowMs - 90_001).toISOString() }));
      // 60 s interval -> 180 s timeout: 120 s of silence is fine.
      store.seed(BIT_REGISTRY_COLLECTION, 'slow', registry('slow', { heartbeatIntervalMs: 60_000, lastHeartbeatAt: new Date(nowMs - 120_000).toISOString() }));
      store.seed(BIT_REGISTRY_COLLECTION, 'slow-stale', registry('slow-stale', { heartbeatIntervalMs: 60_000, lastHeartbeatAt: new Date(nowMs - 180_001).toISOString() }));

      const r = await monitor.check();
      expect(r.degraded.sort()).toEqual(['slow-stale', 'stale']);
      expect(bitDoc('fresh').status).toBe('active');
      expect(bitDoc('slow').status).toBe('active');
    });

    it('uses startedAt when the instance has not heartbeated yet', async () => {
      startPastGrace(200_000);
      store.seed(BIT_REGISTRY_COLLECTION, 'young', registry('young', { startedAt: new Date(nowMs - 60_000).toISOString() }));
      store.seed(BIT_REGISTRY_COLLECTION, 'never', registry('never', { startedAt: new Date(nowMs - 100_000).toISOString() }));
      expect((await monitor.check()).degraded).toEqual(['never']);
    });

    it('never degrades Bits that do not advertise heartbeatIntervalMs (pre-Sprint-71)', async () => {
      startPastGrace();
      const { heartbeatIntervalMs: _h, ...legacy } = registry('legacy');
      store.seed(BIT_REGISTRY_COLLECTION, 'legacy', legacy);
      const r = await monitor.check();
      expect(r.candidates).toBe(0);
      expect(bitDoc('legacy').status).toBe('active');
    });

    it('only evaluates active Bits (stopped and already-degraded Bits are left alone)', async () => {
      startPastGrace();
      store.seed(BIT_REGISTRY_COLLECTION, 'stopped', registry('stopped', { status: 'stopped' }));
      store.seed(BIT_REGISTRY_COLLECTION, 'degraded', registry('degraded', { status: 'degraded', degradedAt: 'earlier' }));
      const r = await monitor.check();
      expect(r.candidates).toBe(0);
      expect(bitDoc('stopped').status).toBe('stopped');
      expect(bitDoc('degraded').degradedAt).toBe('earlier');
    });
  });

  describe('startup grace', () => {
    it('does not evaluate before one full timeout has passed since the monitor started', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'stale', registry('stale', { lastHeartbeatAt: new Date(T0 - 3_600_000).toISOString() }));
      monitor.start();
      advance(BASE_TIMEOUT);
      let r = await monitor.check();
      expect(r).toMatchObject({ candidates: 1, inGrace: 1, degraded: [] });
      expect(bitDoc('stale').status).toBe('active');

      advance(1);
      r = await monitor.check();
      expect(r.degraded).toEqual(['stale']);
    });

    it('a longer per-Bit timeout extends that Bit\'s grace', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'slow', registry('slow', { heartbeatIntervalMs: 60_000, lastHeartbeatAt: new Date(T0 - 3_600_000).toISOString() }));
      monitor.start();
      advance(150_000);
      expect((await monitor.check()).degraded).toEqual([]);
      advance(30_001);
      expect((await monitor.check()).degraded).toEqual(['slow']);
    });

    it('check() before start() does nothing', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'stale', registry('stale', { lastHeartbeatAt: new Date(T0 - 3_600_000).toISOString() }));
      expect(await monitor.check()).toMatchObject({ skipped: 'not-started' });
      expect(bitDoc('stale').status).toBe('active');
    });
  });

  describe('degradation scope', () => {
    it('degrades the Bit and only its ACTIVE tools, with complete lifecycle objects, then reloads', async () => {
      startPastGrace();
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', { lastHeartbeatAt: new Date(nowMs - 95_000).toISOString() }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:a', tool('mcp:a', 'utility', 'active', { reactivatedAt: 'earlier', instanceId: 'old' }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:b', tool('mcp:b', 'utility', 'active'));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:dep', tool('mcp:dep', 'utility', 'deprecated', { deprecatedBy: 'bit.stopped' }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:manual', tool('mcp:manual', 'utility', 'deprecated'));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:off', tool('mcp:off', 'utility', 'disabled'));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:other', tool('mcp:other', 'scheduler', 'active'));
      const untouched = ['mcp:dep', 'mcp:manual', 'mcp:off', 'mcp:other'].map((id) => [id, toolDoc(id)] as const);

      await monitor.check();

      const reason = 'No heartbeat from utility for 95s (timeout 90s)';
      expect(bitDoc('utility')).toMatchObject({ status: 'degraded', degradedAt: now().toISOString(), degradedReason: reason });
      expect(toolDoc('mcp:a')).toMatchObject({ status: 'degraded' });
      expect(toolDoc('mcp:a').lifecycle).toEqual({
        reactivatedAt: 'earlier', instanceId: 'utility-i1', degradedBy: 'heartbeat.timeout', degradedAt: now().toISOString(), degradedReason: reason,
      });
      expect(toolDoc('mcp:b').status).toBe('degraded');
      for (const [id, before] of untouched) expect(toolDoc(id)).toEqual(before);
      expect(reloadTools).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith('bit_lifecycle.bit_degraded', expect.objectContaining({ bitName: 'utility', degradedTools: 2, timeoutMs: 90_000 }));
      expect(transitions).toEqual([expect.objectContaining({
        trigger: 'heartbeat.timeout', to: 'degraded', reason,
        correlationId: `heartbeat-timeout-utility-utility-i1-${nowMs}`,
        tools: [{ id: 'mcp:a', from: 'active', origin: 'utility' }, { id: 'mcp:b', from: 'active', origin: 'utility' }],
      })]);
    });

    it('leaves other Bits unaffected', async () => {
      startPastGrace();
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', { lastHeartbeatAt: new Date(nowMs - 95_000).toISOString() }));
      store.seed(BIT_REGISTRY_COLLECTION, 'scheduler', registry('scheduler', { lastHeartbeatAt: new Date(nowMs - 10_000).toISOString() }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:s', tool('mcp:s', 'scheduler', 'active'));
      await monitor.check();
      expect(bitDoc('scheduler').status).toBe('active');
      expect(toolDoc('mcp:s').status).toBe('active');
    });

    it('is idempotent: a second check does not re-degrade or re-notify', async () => {
      startPastGrace();
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', { lastHeartbeatAt: new Date(nowMs - 95_000).toISOString() }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:a', tool('mcp:a', 'utility', 'active'));
      await monitor.check();
      advance(60_000);
      const r = await monitor.check();
      expect(r.candidates).toBe(0);
      expect(transitions).toHaveLength(1);
    });

    it('a failure for one Bit does not stop the others', async () => {
      startPastGrace();
      store.seed(BIT_REGISTRY_COLLECTION, 'a', registry('a', { lastHeartbeatAt: new Date(nowMs - 95_000).toISOString() }));
      store.seed(BIT_REGISTRY_COLLECTION, 'b', registry('b', { lastHeartbeatAt: new Date(nowMs - 95_000).toISOString() }));
      const real = coordinator.degradeIfSilent.bind(coordinator);
      jest.spyOn(coordinator, 'degradeIfSilent').mockImplementation(async (name, c) => {
        if (name === 'a') throw new Error('db hiccup');
        return real(name, c);
      });
      const r = await monitor.check();
      expect(r.degraded).toEqual(['b']);
      expect(logger.error).toHaveBeenCalledWith('heartbeat_monitor.degrade_failed', expect.objectContaining({ bitName: 'a' }));
    });
  });

  describe('races with heartbeats (runExclusive, LEARN-007)', () => {
    beforeEach(() => {
      startPastGrace();
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', { lastHeartbeatAt: new Date(nowMs - 95_000).toISOString() }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:a', tool('mcp:a', 'utility', 'active'));
    });

    it('heartbeat processed first: the monitor finds the Bit no longer silent', async () => {
      const [hb, deg] = await Promise.all([
        coordinator.handleHeartbeat(heartbeat('utility', 'utility-i1', nowMs - 1000)),
        coordinator.degradeIfSilent('utility', { instanceId: 'utility-i1', baseTimeoutMs: BASE_TIMEOUT }),
      ]);
      expect([hb, deg]).toEqual(['recorded', 'not-silent']);
      expect(bitDoc('utility').status).toBe('active');
      expect(toolDoc('mcp:a').status).toBe('active');
      expect(transitions).toHaveLength(0);
    });

    it('monitor first: degraded, then the heartbeat recovers the Bit and its tools', async () => {
      const [deg, hb] = await Promise.all([
        coordinator.degradeIfSilent('utility', { instanceId: 'utility-i1', baseTimeoutMs: BASE_TIMEOUT }),
        coordinator.handleHeartbeat(heartbeat('utility', 'utility-i1', nowMs - 1000)),
      ]);
      expect([deg, hb]).toEqual(['degraded', 'recovered']);
      expect(bitDoc('utility').status).toBe('active');
      expect(toolDoc('mcp:a').status).toBe('active');
      expect(transitions.map((t) => t.to)).toEqual(['degraded', 'active']);
    });

    it('check() racing a heartbeat ends consistent (heartbeat wins)', async () => {
      const [r] = await Promise.all([
        monitor.check(),
        coordinator.handleHeartbeat(heartbeat('utility', 'utility-i1', nowMs - 1000)),
      ]);
      expect(r.stale).toEqual(['utility']);
      expect(bitDoc('utility').status).toBe('active');
      expect(toolDoc('mcp:a').status).toBe('active');
    });

    it('a restart registered after the monitor looked is not degraded', async () => {
      await coordinator.handleStarted({
        v: '1', eventType: 'started', correlationId: 'bit-utility-i2-started', instanceId: 'utility-i2', bitName: 'utility',
        bitCategory: 'platform', bitProfile: 'core', mcpExposure: 'none', host: 'h', port: 3000, healthEndpoint: 'x',
        timestamp: new Date(nowMs - 500).toISOString(), heartbeatIntervalMs: 30_000,
      });
      expect(await coordinator.degradeIfSilent('utility', { instanceId: 'utility-i1', baseTimeoutMs: BASE_TIMEOUT })).toBe('changed');
      expect(bitDoc('utility').status).toBe('active');
    });
  });

  describe('timer', () => {
    afterEach(() => jest.useRealTimers());

    it('runs every checkIntervalMs, unref()s its timer, and stop() clears it', async () => {
      jest.useFakeTimers();
      const check = jest.spyOn(monitor, 'check').mockResolvedValue({ candidates: 0, inGrace: 0, stale: [], degraded: [], outcomes: {} });
      monitor.start();
      monitor.start(); // idempotent
      expect(monitor.isRunning()).toBe(true);
      expect(((monitor as any).timer as any).hasRef?.()).toBe(false);
      await jest.advanceTimersByTimeAsync(180_000);
      expect(check).toHaveBeenCalledTimes(3);
      monitor.stop();
      expect(monitor.isRunning()).toBe(false);
      await jest.advanceTimersByTimeAsync(180_000);
      expect(check).toHaveBeenCalledTimes(3);
    });

    it('skips a check while the previous one is still running', async () => {
      startPastGrace();
      let release!: () => void;
      jest.spyOn(store, 'query').mockImplementationOnce(() => new Promise((r) => { release = () => r([]); }));
      const first = monitor.check();
      expect(await monitor.check()).toMatchObject({ skipped: 'overlap' });
      release();
      await first;
      expect((await monitor.check()).skipped).toBeUndefined();
    });
  });
});
