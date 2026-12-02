/**
 * BitLifecycleCoordinator heartbeat-driven self-healing (Sprint 71, BL-013).
 * A heartbeat stands in for a lost `started`: for an unknown Bit, or for an instance strictly NEWER than
 * the registered one (instanceStartedAt > registered startedAt). Older instances are ignored.
 */
import {
  BitLifecycleCoordinator,
  BIT_REGISTRY_COLLECTION,
  SERVER_REGISTRY_COLLECTION,
  TOOL_REGISTRY_COLLECTION,
  MCP_AUTH_ENV_REFERENCE,
} from '../bit-lifecycle-coordinator';
import { FakeDocumentStore } from '../__fixtures__/fake-document-store';
import type { BitHeartbeatEventV1, BitStartedEventV1 } from '../../../../../types/events';

const SELF = 'tool-orchestrator';
const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (offset: number) => new Date(NOW + offset).toISOString();

function heartbeat(bitName: string, instanceId: string, over: Partial<BitHeartbeatEventV1> = {}): BitHeartbeatEventV1 {
  return {
    v: '1', eventType: 'heartbeat', correlationId: `bit-${bitName}-${instanceId}-heartbeat-7`, instanceId, bitName,
    bitCategory: 'platform', bitProfile: 'core', mcpExposure: 'platform-only', host: `${bitName}.bitbrat.local`, port: 3000,
    mcpEndpoint: `http://${bitName}.bitbrat.local:3000/mcp`, healthEndpoint: `http://${bitName}:3000/healthz`,
    timestamp: iso(-1000), heartbeatIntervalMs: 30000, instanceStartedAt: iso(-200_000),
    metadata: { uptime: 199_000, health: 'healthy', toolCount: 12 }, ...over,
  } as BitHeartbeatEventV1;
}

describe('BitLifecycleCoordinator self-healing (BL-013)', () => {
  let store: FakeDocumentStore;
  let upsert: jest.Mock;
  let logger: { info: jest.Mock; warn: jest.Mock; debug: jest.Mock; error: jest.Mock };
  let coordinator: BitLifecycleCoordinator;

  beforeEach(() => {
    store = new FakeDocumentStore();
    upsert = jest.fn((n: string, d: any) => store.set(SERVER_REGISTRY_COLLECTION, n, d, true));
    logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
    coordinator = new BitLifecycleCoordinator({
      store, mcpServerStore: { upsert, watch: () => () => {} }, logger,
      isSelf: (n) => n === SELF, selfName: SELF, reloadTools: jest.fn().mockResolvedValue(undefined), now: () => new Date(NOW),
    });
  });

  const bitDoc = (n: string) => store.peek(BIT_REGISTRY_COLLECTION, n);

  it('promotes a heartbeat from an unknown Bit: registry, server record (with auth reference), liveness', async () => {
    expect(await coordinator.handleHeartbeat(heartbeat('utility', 'i1', { mcpAuth: 'bearer' }))).toBe('promoted');
    expect(bitDoc('utility')).toMatchObject({
      bitName: 'utility', instanceId: 'i1', status: 'active', startedAt: iso(-200_000), restartCount: 0,
      heartbeatIntervalMs: 30000, lastHeartbeatAt: iso(-1000), health: 'healthy', toolCount: 12,
    });
    expect(upsert).toHaveBeenCalledWith('utility', expect.objectContaining({
      url: 'http://utility.bitbrat.local:3000/mcp', status: 'active', env: { ...MCP_AUTH_ENV_REFERENCE },
      correlationId: 'bit-utility-i1-started', lifecycleInstanceId: 'i1',
    }));
    expect(logger.info).toHaveBeenCalledWith('bit_lifecycle.heartbeat_promoted', expect.objectContaining({
      bitName: 'utility', why: 'unknown-bit', previousInstanceId: null,
    }));
  });

  it('promotes a strictly newer instance as a restart (reactivation and recovery included)', async () => {
    store.seed(BIT_REGISTRY_COLLECTION, 'utility', {
      bitName: 'utility', instanceId: 'old', status: 'stopped', startedAt: iso(-3_600_000), restartCount: 2,
      mcpEndpoint: 'http://utility.bitbrat.local:3000/mcp', heartbeatIntervalMs: 30000,
    });
    store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:a', { id: 'mcp:a', status: 'deprecated', sourceMetadata: { mcpServer: { name: 'utility' } }, lifecycle: { deprecatedBy: 'bit.stopped' } });
    store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:b', { id: 'mcp:b', status: 'degraded', sourceMetadata: { mcpServer: { name: 'utility' } }, lifecycle: { degradedBy: 'heartbeat.timeout' } });

    expect(await coordinator.handleHeartbeat(heartbeat('utility', 'new'))).toBe('promoted');
    expect(bitDoc('utility')).toMatchObject({ instanceId: 'new', previousInstanceId: 'old', restartCount: 3, status: 'active', lastHeartbeatAt: iso(-1000) });
    expect(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:a').status).toBe('active');
    expect(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:b').status).toBe('active');
    expect(upsert).toHaveBeenCalledWith('utility', expect.objectContaining({ status: 'active', lifecycleInstanceId: 'new' }));
    expect(logger.info).toHaveBeenCalledWith('bit_lifecycle.heartbeat_promoted', expect.objectContaining({ why: 'newer-instance', previousInstanceId: 'old' }));
  });

  it.each([
    ['an older instance (still shutting down)', { instanceStartedAt: iso(-7_200_000) }],
    ['an instance with the same start time', { instanceStartedAt: iso(-3_600_000) }],
    ['an instance that does not send instanceStartedAt', { instanceStartedAt: undefined }],
  ])('ignores a heartbeat from %s', async (_l, over) => {
    store.seed(BIT_REGISTRY_COLLECTION, 'utility', { bitName: 'utility', instanceId: 'current', status: 'active', startedAt: iso(-3_600_000), restartCount: 0 });
    const before = bitDoc('utility');
    expect(await coordinator.handleHeartbeat(heartbeat('utility', 'other', over))).toBe('stale');
    expect(bitDoc('utility')).toEqual(before);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('honors mcpExposure none (registered without a server record)', async () => {
    expect(await coordinator.handleHeartbeat(heartbeat('reflex', 'r1', { mcpExposure: 'none', mcpEndpoint: undefined }))).toBe('promoted');
    expect(bitDoc('reflex')).toMatchObject({ instanceId: 'r1', mcpExposure: 'none', status: 'active' });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('does not promote an MCP-exposed heartbeat that lacks mcpEndpoint', async () => {
    expect(await coordinator.handleHeartbeat(heartbeat('utility', 'i1', { mcpEndpoint: undefined }))).toBe('unknown');
    expect(bitDoc('utility')).toBeUndefined();
  });

  it('never promotes its own heartbeats (self guard)', async () => {
    expect(await coordinator.handleHeartbeat(heartbeat(SELF, 'o1'))).toBe('self');
    expect(bitDoc(SELF)).toBeUndefined();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('the real started arriving later for the promoted instance is a duplicate', async () => {
    await coordinator.handleHeartbeat(heartbeat('utility', 'i1'));
    const promoted = bitDoc('utility');
    const real: BitStartedEventV1 = {
      v: '1', eventType: 'started', correlationId: 'bit-utility-i1-started', instanceId: 'i1', bitName: 'utility',
      bitCategory: 'platform', bitProfile: 'core', mcpExposure: 'platform-only', host: 'utility.bitbrat.local', port: 3000,
      mcpEndpoint: 'http://utility.bitbrat.local:3000/mcp', healthEndpoint: 'http://utility:3000/healthz',
      timestamp: iso(-199_000), heartbeatIntervalMs: 30000,
    };
    expect(await coordinator.handleStarted(real)).toBe('duplicate');
    expect(bitDoc('utility')).toEqual(promoted);
  });

  it('subsequent heartbeats from the promoted instance are recorded normally', async () => {
    await coordinator.handleHeartbeat(heartbeat('utility', 'i1'));
    expect(await coordinator.handleHeartbeat(heartbeat('utility', 'i1', { timestamp: iso(-500), correlationId: 'bit-utility-i1-heartbeat-8' }))).toBe('recorded');
    expect(bitDoc('utility').lastHeartbeatAt).toBe(iso(-500));
  });
});
