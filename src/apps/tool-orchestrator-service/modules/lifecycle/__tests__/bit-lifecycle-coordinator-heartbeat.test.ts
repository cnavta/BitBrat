/**
 * BitLifecycleCoordinator heartbeat handling (Sprint 71, BL-006).
 * D2: one bit_registry merge per heartbeat, no per-tool writes.
 * D5: recovery restores exactly the heartbeat-degraded tools; ignore rules for self/stale/stopped/out-of-order.
 */
import {
  BitLifecycleCoordinator,
  BIT_REGISTRY_COLLECTION,
  SERVER_REGISTRY_COLLECTION,
  TOOL_REGISTRY_COLLECTION,
  type ToolTransitionBatch,
} from '../bit-lifecycle-coordinator';
import { FakeDocumentStore } from '../__fixtures__/fake-document-store';
import type { BitHeartbeatEventV1, BitStartedEventV1, BitStoppedEventV1 } from '../../../../../types/events';

const SELF = 'tool-orchestrator';
const NOW = new Date('2026-12-02T12:00:00.000Z');
const iso = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

function started(bitName: string, instanceId: string, timestamp: string, over: Partial<BitStartedEventV1> = {}): BitStartedEventV1 {
  return {
    v: '1',
    eventType: 'started',
    correlationId: `bit-${bitName}-${instanceId}-started`,
    instanceId,
    bitName,
    bitCategory: 'platform',
    bitProfile: 'core',
    mcpExposure: 'platform-only',
    host: `${bitName}.bitbrat.local`,
    port: 3000,
    mcpEndpoint: `http://${bitName}.bitbrat.local:3000/mcp`,
    healthEndpoint: `http://${bitName}:3000/healthz`,
    timestamp,
    heartbeatIntervalMs: 30000,
    mcpCapabilities: { tools: 3, resources: 0, prompts: 0 },
    ...over,
  };
}

let seq = 0;
function heartbeat(bitName: string, instanceId: string, timestamp: string, over: Partial<BitHeartbeatEventV1> = {}): BitHeartbeatEventV1 {
  const { mcpCapabilities: _m, ...base } = started(bitName, instanceId, timestamp);
  return {
    ...base,
    eventType: 'heartbeat',
    correlationId: `bit-${bitName}-${instanceId}-heartbeat-${++seq}`,
    heartbeatIntervalMs: 30000,
    metadata: { uptime: 60000, health: 'healthy', toolCount: 3 },
    ...over,
  } as BitHeartbeatEventV1;
}

function stopped(bitName: string, instanceId: string, timestamp: string): BitStoppedEventV1 {
  const { mcpCapabilities: _m, heartbeatIntervalMs: _h, ...base } = started(bitName, instanceId, timestamp);
  return {
    ...base,
    eventType: 'stopped',
    correlationId: `bit-${bitName}-${instanceId}-stopped`,
    metadata: { reason: 'signal:SIGTERM', graceful: true, uptime: 1000 },
  } as BitStoppedEventV1;
}

function tool(id: string, origin: string, status: string, lifecycle?: Record<string, unknown>) {
  return { id, canonicalName: id.split('/').pop(), status, sourceMetadata: { mcpServer: { name: origin } }, ...(lifecycle && { lifecycle }) };
}

function registry(bitName: string, instanceId: string, over: Record<string, unknown> = {}) {
  return {
    bitName, instanceId, category: 'platform', profile: 'core', mcpExposure: 'platform-only',
    host: `${bitName}.bitbrat.local`, port: 3000, mcpEndpoint: `http://${bitName}.bitbrat.local:3000/mcp`,
    healthEndpoint: `http://${bitName}:3000/healthz`, status: 'active', startedAt: iso(-600_000),
    restartCount: 0, lastEventAt: iso(-600_000), createdAt: iso(-600_000), updatedAt: iso(-600_000),
    heartbeatIntervalMs: 30000, ...over,
  };
}

describe('BitLifecycleCoordinator heartbeats (BL-006)', () => {
  let store: FakeDocumentStore;
  let reloadTools: jest.Mock;
  let isSelf: jest.Mock;
  let transitions: ToolTransitionBatch[];
  let onToolTransitions: jest.Mock;
  let logger: { info: jest.Mock; warn: jest.Mock; debug: jest.Mock; error: jest.Mock };
  let coordinator: BitLifecycleCoordinator;

  beforeEach(() => {
    store = new FakeDocumentStore();
    reloadTools = jest.fn().mockResolvedValue(undefined);
    isSelf = jest.fn((name: string) => name === SELF);
    transitions = [];
    onToolTransitions = jest.fn((b: ToolTransitionBatch) => { transitions.push(b); });
    logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
    coordinator = new BitLifecycleCoordinator({
      store,
      mcpServerStore: { upsert: jest.fn((n: string, d: any) => store.set(SERVER_REGISTRY_COLLECTION, n, d, true)), watch: () => () => {} },
      logger,
      isSelf,
      selfName: SELF,
      reloadTools,
      onToolTransitions,
      now: () => NOW,
    });
  });

  const bitDoc = (name: string) => store.peek(BIT_REGISTRY_COLLECTION, name);
  const toolDoc = (id: string) => store.peek(TOOL_REGISTRY_COLLECTION, id);

  describe('recording liveness', () => {
    it('writes exactly one bit_registry merge and no tool rows per heartbeat', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1'));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:a', tool('mcp:a', 'utility', 'active'));
      const set = jest.spyOn(store, 'set');
      const batch = jest.spyOn(store, 'batch');

      expect(await coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(-1000), {
        metadata: { uptime: 123456, health: 'degraded', toolCount: 25 },
      }))).toBe('recorded');

      expect(set).toHaveBeenCalledTimes(1);
      expect(set).toHaveBeenCalledWith(BIT_REGISTRY_COLLECTION, 'utility', expect.any(Object), true);
      expect(batch).not.toHaveBeenCalled();
      expect(bitDoc('utility')).toMatchObject({
        status: 'active',
        lastHeartbeatAt: iso(-1000),
        lastHeartbeatReceivedAt: NOW.toISOString(),
        heartbeatIntervalMs: 30000,
        health: 'degraded',
        uptimeMs: 123456,
        toolCount: 25,
        instanceId: 'i1',
        restartCount: 0, // unrelated fields preserved by the merge
      });
      expect(toolDoc('mcp:a')).toEqual(tool('mcp:a', 'utility', 'active'));
      expect(reloadTools).not.toHaveBeenCalled();
      expect(onToolTransitions).not.toHaveBeenCalled();
    });

    it('clamps a future event timestamp to the orchestrator clock', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1'));
      await coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(120_000)));
      expect(bitDoc('utility').lastHeartbeatAt).toBe(NOW.toISOString());
    });

    it('logs handler duration at debug (p95 measurement)', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1'));
      await coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(-1000)));
      expect(logger.debug).toHaveBeenCalledWith('bit_lifecycle.heartbeat_recorded', expect.objectContaining({
        bitName: 'utility', durationMs: expect.any(Number), health: 'healthy',
      }));
      expect(logger.info).not.toHaveBeenCalled();
    });
  });

  describe('ignore rules (debug log, no write)', () => {
    const expectIgnored = (why: string) => {
      expect(logger.debug).toHaveBeenCalledWith('bit_lifecycle.heartbeat_ignored', expect.objectContaining({ why }));
      expect(logger.warn).not.toHaveBeenCalled();
    };

    it('ignores its own heartbeats quietly (no isSelf warn)', async () => {
      const set = jest.spyOn(store, 'set');
      expect(await coordinator.handleHeartbeat(heartbeat(SELF, 'o1', iso(-1000)))).toBe('self');
      expect(isSelf).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
      expectIgnored('self');
    });

    it('ignores a Bit with no bit_registry record when it cannot be promoted (BL-013: no mcpEndpoint)', async () => {
      expect(await coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(-1000), { mcpEndpoint: undefined }))).toBe('unknown');
      expect(bitDoc('utility')).toBeUndefined();
      expectIgnored('unknown');
    });

    it('ignores a heartbeat from an instance other than the registered one', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i2'));
      const before = bitDoc('utility');
      expect(await coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(-1000)))).toBe('stale');
      expect(bitDoc('utility')).toEqual(before);
      expectIgnored('stale');
    });

    it('ignores a late heartbeat from an instance recorded as stopped', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1', { status: 'stopped', stoppedAt: iso(-5000) }));
      const before = bitDoc('utility');
      expect(await coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(-6000)))).toBe('stopped');
      expect(bitDoc('utility')).toEqual(before);
      expectIgnored('stopped');
    });

    it.each([['older', -40_000], ['equal (redelivery)', -30_000]])('ignores a heartbeat %s than the last accepted one', async (_l, offset) => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1', { lastHeartbeatAt: iso(-30_000) }));
      const before = bitDoc('utility');
      expect(await coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(offset as number)))).toBe('out-of-order');
      expect(bitDoc('utility')).toEqual(before);
      expectIgnored('out-of-order');
    });

    it('rejects malformed heartbeats (missing interval or metadata)', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1'));
      const hb: any = heartbeat('utility', 'i1', iso(-1000));
      expect(await coordinator.handleHeartbeat({ ...hb, heartbeatIntervalMs: undefined })).toBe('invalid');
      expect(await coordinator.handleHeartbeat({ ...hb, metadata: undefined })).toBe('invalid');
      expect(await coordinator.handleHeartbeat({ ...hb, eventType: 'started' })).toBe('invalid');
      expect(bitDoc('utility').lastHeartbeatAt).toBeUndefined();
    });
  });

  describe('recovery (D5)', () => {
    function seedDegradedUtility() {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1', {
        status: 'degraded', degradedAt: iso(-60_000), degradedReason: 'No heartbeat', lastHeartbeatAt: iso(-200_000),
      }));
      const hbDegraded = { degradedBy: 'heartbeat.timeout', degradedAt: iso(-60_000), degradedReason: 'No heartbeat', instanceId: 'i1', reactivatedAt: 'earlier' };
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:a', tool('mcp:a', 'utility', 'degraded', hbDegraded));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:b', tool('mcp:b', 'utility', 'degraded', hbDegraded));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:manual', tool('mcp:manual', 'utility', 'deprecated'));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:stopped', tool('mcp:stopped', 'utility', 'deprecated', { deprecatedBy: 'bit.stopped' }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:off', tool('mcp:off', 'utility', 'disabled'));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:other-degraded', tool('mcp:other-degraded', 'utility', 'degraded'));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:other-bit', tool('mcp:other-bit', 'scheduler', 'degraded', hbDegraded));
    }
    const untouched = ['mcp:manual', 'mcp:stopped', 'mcp:off', 'mcp:other-degraded', 'mcp:other-bit'];

    it('a heartbeat from the current instance restores the Bit and exactly its heartbeat-degraded tools', async () => {
      seedDegradedUtility();
      const before = Object.fromEntries(untouched.map((id) => [id, toolDoc(id)]));

      expect(await coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(-1000)))).toBe('recovered');

      expect(bitDoc('utility')).toMatchObject({ status: 'active', recoveredAt: NOW.toISOString(), lastHeartbeatAt: iso(-1000) });
      for (const id of ['mcp:a', 'mcp:b']) {
        expect(toolDoc(id).status).toBe('active');
        // Complete lifecycle object: degradation markers removed, unrelated fields kept.
        expect(toolDoc(id).lifecycle).toEqual({ instanceId: 'i1', reactivatedAt: 'earlier', recoveredAt: NOW.toISOString() });
      }
      for (const id of untouched) expect(toolDoc(id)).toEqual(before[id]);
      expect(reloadTools).toHaveBeenCalledTimes(1);
      expect(transitions).toEqual([expect.objectContaining({
        bitName: 'utility', instanceId: 'i1', trigger: 'bit.heartbeat', to: 'active',
        correlationId: expect.stringMatching(/^bit-utility-i1-heartbeat-\d+$/),
        tools: [{ id: 'mcp:a', from: 'degraded', origin: 'utility' }, { id: 'mcp:b', from: 'degraded', origin: 'utility' }],
      })]);
      expect(logger.info).toHaveBeenCalledWith('bit_lifecycle.bit_recovered', expect.objectContaining({ bitName: 'utility', restoredTools: 2 }));
    });

    it('a started event from a new instance also restores heartbeat-degraded tools (with Sprint 70 reactivation)', async () => {
      seedDegradedUtility();
      expect(await coordinator.handleStarted(started('utility', 'i2', iso(-1000)))).toBe('restarted');
      expect(bitDoc('utility')).toMatchObject({ status: 'active', instanceId: 'i2', heartbeatIntervalMs: 30000 });
      expect(toolDoc('mcp:a')).toMatchObject({ status: 'active', lifecycle: { instanceId: 'i2', recoveredAt: NOW.toISOString() } });
      expect(toolDoc('mcp:stopped')).toMatchObject({ status: 'active', lifecycle: { instanceId: 'i2', reactivatedAt: NOW.toISOString() } });
      expect(toolDoc('mcp:manual').status).toBe('deprecated');
      expect(toolDoc('mcp:off').status).toBe('disabled');
      expect(toolDoc('mcp:other-degraded').status).toBe('degraded');
      expect(transitions.map((t) => [t.trigger, t.to, t.tools.map((x) => x.id)])).toEqual([
        ['bit.started', 'active', ['mcp:stopped']],
        ['bit.started', 'active', ['mcp:a', 'mcp:b']],
      ]);
    });
  });

  describe('started records heartbeat capability', () => {
    it('stores heartbeatIntervalMs when advertised; omits it for pre-Sprint-71 Bits; a restart drops stale liveness', async () => {
      await coordinator.handleStarted(started('utility', 'i1', iso(-10_000)));
      expect(bitDoc('utility').heartbeatIntervalMs).toBe(30000);
      await coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(-5000)));
      expect(bitDoc('utility').lastHeartbeatAt).toBe(iso(-5000));

      await coordinator.handleStarted(started('utility', 'i2', iso(-1000), { heartbeatIntervalMs: undefined }));
      expect(bitDoc('utility')).not.toHaveProperty('heartbeatIntervalMs');
      expect(bitDoc('utility')).not.toHaveProperty('lastHeartbeatAt');
    });
  });

  describe('stopped while degraded', () => {
    it('deprecates active and heartbeat-degraded tools (complete lifecycle), not other degraded ones', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1', { status: 'degraded' }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:a', tool('mcp:a', 'utility', 'active'));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:b', tool('mcp:b', 'utility', 'degraded', { degradedBy: 'heartbeat.timeout', degradedAt: 'x', degradedReason: 'y', instanceId: 'i1' }));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:c', tool('mcp:c', 'utility', 'degraded'));

      expect(await coordinator.handleStopped(stopped('utility', 'i1', iso(-1000)))).toBe('stopped');
      const expected = { deprecatedBy: 'bit.stopped', deprecatedAt: NOW.toISOString(), deprecatedReason: 'Source Bit stopped: signal:SIGTERM', instanceId: 'i1' };
      expect(toolDoc('mcp:a')).toMatchObject({ status: 'deprecated', lifecycle: expected });
      expect(toolDoc('mcp:b').status).toBe('deprecated');
      expect(toolDoc('mcp:b').lifecycle).toEqual(expected);
      expect(toolDoc('mcp:c').status).toBe('degraded');
      expect(transitions).toEqual([expect.objectContaining({
        trigger: 'bit.stopped', to: 'deprecated', correlationId: 'bit-utility-i1-stopped',
        tools: [{ id: 'mcp:a', from: 'active', origin: 'utility' }, { id: 'mcp:b', from: 'degraded', origin: 'utility' }],
      })]);
    });
  });

  describe('races (runExclusive per Bit, LEARN-007)', () => {
    it.each([['heartbeat first', true], ['stopped first', false]])('heartbeat vs stopped for the same Bit (%s) ends stopped', async (_l, heartbeatFirst) => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1'));
      store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:a', tool('mcp:a', 'utility', 'active'));
      const hb = () => coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(-2000)));
      const stop = () => coordinator.handleStopped(stopped('utility', 'i1', iso(-1000)));

      const [first, second] = await Promise.all(heartbeatFirst ? [hb(), stop()] : [stop(), hb()]);
      const hbOutcome = heartbeatFirst ? first : second;
      expect(hbOutcome).toBe(heartbeatFirst ? 'recorded' : 'stopped');
      expect(bitDoc('utility').status).toBe('stopped');
      expect(toolDoc('mcp:a').status).toBe('deprecated');
    });

    it('a heartbeat for one Bit does not wait on another Bit', async () => {
      store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1'));
      store.seed(BIT_REGISTRY_COLLECTION, 'scheduler', registry('scheduler', 's1'));
      const outcomes = await Promise.all([
        coordinator.handleHeartbeat(heartbeat('utility', 'i1', iso(-1000))),
        coordinator.handleHeartbeat(heartbeat('scheduler', 's1', iso(-1000))),
      ]);
      expect(outcomes).toEqual(['recorded', 'recorded']);
    });
  });

  it('a failing transition observer never fails the transition', async () => {
    onToolTransitions.mockImplementation(() => { throw new Error('publisher down'); });
    store.seed(BIT_REGISTRY_COLLECTION, 'utility', registry('utility', 'i1'));
    store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:a', tool('mcp:a', 'utility', 'active'));
    expect(await coordinator.handleStopped(stopped('utility', 'i1', iso(-1000)))).toBe('stopped');
    expect(toolDoc('mcp:a').status).toBe('deprecated');
    expect(logger.warn).toHaveBeenCalledWith('bit_lifecycle.transition_observer_failed', expect.objectContaining({ error: 'publisher down' }));
    expect(reloadTools).toHaveBeenCalled();
  });
});
