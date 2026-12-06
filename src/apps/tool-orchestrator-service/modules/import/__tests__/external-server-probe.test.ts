/**
 * External server liveness probe (Sprint 72, BL-009, D10). Fake timers, the fake document store and the
 * real ToolRegistry; the status policy decides which rows may move.
 */
import { ExternalServerProbe, type ExternalServerProbeDeps } from '../external-server-probe';
import { ToolRegistry } from '../../registry/tool-registry';
import { FakeDocumentStore } from '../../lifecycle/__fixtures__/fake-document-store';
import { TOOL_REGISTRY_COLLECTION } from '../../lifecycle/bit-lifecycle-coordinator';
import { canTransition, executionPolicy } from '../../lifecycle/tool-status-policy';

const NOW = new Date('2026-12-04T16:00:00.000Z');
const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };

const ext = (server: string, name: string, over: Record<string, unknown> = {}) => ({
  id: `mcp:${server}/${name}`, canonicalName: `${server}.${name}`, status: 'active', namespaces: ['external'],
  sourceMetadata: { mcpServer: { name: server }, external: { remoteName: name, importedVia: 'internal.mcp.import.requested.v1', importedAt: 't' } },
  ...over,
});

function setup(over: Partial<ExternalServerProbeDeps> = {}) {
  const store = new FakeDocumentStore();
  const registry = new ToolRegistry(store as any, { debug() {}, info() {}, warn() {}, error() {} } as any);
  store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:ext-a/echo', ext('ext-a', 'echo', { lifecycle: { instanceId: 'keep-me' } }));
  store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:ext-a/add', ext('ext-a', 'add'));
  store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:ext-a/old', ext('ext-a', 'old', { status: 'deprecated', lifecycle: { deprecatedBy: 'cleanup.self-import' } }));
  store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:ext-a/off', ext('ext-a', 'off', { status: 'disabled' }));
  store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:ext-b/echo', ext('ext-b', 'echo'));
  store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:get_current_time', { id: 'mcp:get_current_time', status: 'active', sourceMetadata: { mcpServer: { name: 'utility' } } });
  let reachable = false;
  const deps: ExternalServerProbeDeps = {
    intervalMs: 60_000,
    failureThreshold: 3,
    logger,
    now: () => NOW,
    listServers: jest.fn(async () => [{ name: 'ext-a', kind: 'external', status: 'active' }]),
    ping: jest.fn(async () => { if (!reachable) throw new Error('fetch failed'); }),
    reconnect: jest.fn(async () => reachable),
    listRows: async (server) => ((await store.getAll(TOOL_REGISTRY_COLLECTION)) as any[])
      .filter((r) => r.sourceMetadata?.mcpServer?.name === server && r.sourceMetadata?.external),
    updateRow: (id, updates) => registry.updateTool(id, updates as any),
    onTransitions: jest.fn(async () => undefined),
    ...over,
  };
  const probe = new ExternalServerProbe(deps);
  const peek = (id: string) => store.peek(TOOL_REGISTRY_COLLECTION, id);
  const snapshot = (...ids: string[]) => JSON.stringify(ids.map(peek));
  return { probe, deps, store, peek, snapshot, setReachable: (v: boolean) => { reachable = v; } };
}

describe('ExternalServerProbe (BL-009)', () => {
  afterEach(() => jest.useRealTimers());

  it('is disabled with interval 0 and stops its timer', () => {
    jest.useFakeTimers();
    const off = setup({ intervalMs: 0 });
    expect(off.probe.start()).toBe(false);
    expect(off.probe.isRunning()).toBe(false);

    const on = setup();
    const run = jest.spyOn(on.probe, 'runOnce').mockResolvedValue('ran');
    expect(on.probe.start()).toBe(true);
    jest.advanceTimersByTime(60_000 * 2);
    expect(run).toHaveBeenCalledTimes(2);
    on.probe.stop();
    expect(on.probe.isRunning()).toBe(false);
    jest.advanceTimersByTime(60_000 * 3);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('degrades exactly the active tools after N consecutive failures, once', async () => {
    const t = setup();
    const untouched = t.snapshot('mcp:ext-a/old', 'mcp:ext-a/off', 'mcp:ext-b/echo', 'mcp:get_current_time');
    await t.probe.runOnce();
    await t.probe.runOnce();
    expect(t.peek('mcp:ext-a/echo').status).toBe('active');
    expect(t.deps.reconnect).toHaveBeenCalledTimes(2); // each failed ping tries one reconnect
    await t.probe.runOnce();

    for (const id of ['mcp:ext-a/echo', 'mcp:ext-a/add']) {
      expect(t.peek(id).status).toBe('degraded');
      expect(t.peek(id).lifecycle).toMatchObject({
        degradedBy: 'external.unreachable', degradedAt: NOW.toISOString(),
        degradedReason: "External MCP server 'ext-a' did not answer 3 consecutive liveness probes",
      });
    }
    expect(t.peek('mcp:ext-a/echo').lifecycle.instanceId).toBe('keep-me'); // complete object, other fields kept
    expect(t.snapshot('mcp:ext-a/old', 'mcp:ext-a/off', 'mcp:ext-b/echo', 'mcp:get_current_time')).toBe(untouched);
    expect(t.deps.onTransitions).toHaveBeenCalledTimes(1);
    expect(t.deps.onTransitions).toHaveBeenCalledWith(expect.objectContaining({
      bitName: 'ext-a', trigger: 'external.unreachable', to: 'degraded',
      tools: [{ id: 'mcp:ext-a/echo', from: 'active', origin: 'ext-a' }, { id: 'mcp:ext-a/add', from: 'active', origin: 'ext-a' }],
    }));

    await t.probe.runOnce(); // a fourth failure does not degrade again
    expect(t.deps.onTransitions).toHaveBeenCalledTimes(1);
    expect(t.probe.getState('ext-a')).toEqual({ failures: 4, degraded: true });
  });

  it('the first successful probe restores exactly the external.unreachable tools', async () => {
    const t = setup();
    t.store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:ext-a/hb', ext('ext-a', 'hb', { status: 'degraded', lifecycle: { degradedBy: 'heartbeat.timeout' } }));
    for (let i = 0; i < 3; i++) await t.probe.runOnce();
    const untouched = t.snapshot('mcp:ext-a/old', 'mcp:ext-a/off', 'mcp:ext-a/hb', 'mcp:ext-b/echo', 'mcp:get_current_time');
    (t.deps.onTransitions as jest.Mock).mockClear();

    t.setReachable(true);
    await t.probe.runOnce();
    for (const id of ['mcp:ext-a/echo', 'mcp:ext-a/add']) {
      expect(t.peek(id).status).toBe('active');
      expect(t.peek(id).lifecycle).toEqual(expect.objectContaining({ recoveredAt: NOW.toISOString() }));
      expect(t.peek(id).lifecycle).not.toHaveProperty('degradedBy');
    }
    expect(t.snapshot('mcp:ext-a/old', 'mcp:ext-a/off', 'mcp:ext-a/hb', 'mcp:ext-b/echo', 'mcp:get_current_time')).toBe(untouched);
    expect(t.deps.onTransitions).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'external.recovered', to: 'active' }));
    expect(t.probe.getState('ext-a')).toEqual({ failures: 0, degraded: false });
  });

  it('reconnects when the ping fails (D3 check runs inside connectServer), then pings again', async () => {
    const t = setup();
    let calls = 0;
    (t.deps.ping as jest.Mock).mockImplementation(async () => { if (calls++ === 0) throw new Error('session gone'); });
    (t.deps.reconnect as jest.Mock).mockResolvedValue(true);
    await t.probe.runOnce();
    expect(t.deps.reconnect).toHaveBeenCalledWith(expect.objectContaining({ name: 'ext-a' }));
    expect(t.deps.ping).toHaveBeenCalledTimes(2);
    expect(t.probe.getState('ext-a')).toEqual({ failures: 0, degraded: false });
  });

  it('a reconnect refused by the D3 guard counts as unreachable', async () => {
    const t = setup();
    (t.deps.reconnect as jest.Mock).mockResolvedValue(false);
    await t.probe.runOnce();
    expect(t.probe.getState('ext-a')?.failures).toBe(1);
  });

  it('recovers after a restart (state lost) from the rows themselves', async () => {
    const first = setup();
    for (let i = 0; i < 3; i++) await first.probe.runOnce();
    const restarted = new ExternalServerProbe({ ...first.deps, onTransitions: jest.fn(async () => undefined) });
    first.setReachable(true);
    await restarted.runOnce();
    expect(first.peek('mcp:ext-a/echo').status).toBe('active');
  });

  it('never overlaps rounds', async () => {
    let release!: () => void;
    const listServers = jest.fn(async () => [] as any[]);
    listServers.mockImplementationOnce(() => new Promise((r) => { release = () => r([]); }));
    const t = setup({ listServers });
    const first = t.probe.runOnce();
    await expect(t.probe.runOnce()).resolves.toBe('skipped');
    release();
    await expect(first).resolves.toBe('ran');
    await expect(t.probe.runOnce()).resolves.not.toBe('skipped');
  });

  it('forgets servers that are no longer listed (removed)', async () => {
    const t = setup();
    await t.probe.runOnce();
    expect(t.probe.getState('ext-a')).toBeDefined();
    (t.deps.listServers as jest.Mock).mockResolvedValue([]);
    await t.probe.runOnce();
    expect(t.probe.getState('ext-a')).toBeUndefined();
  });
});

describe('status policy for external.unreachable (BL-009)', () => {
  it('allows degrade from active and recovery only of its own marker', () => {
    expect(canTransition({ status: 'active' }, 'degraded', 'external.unreachable')).toBe(true);
    expect(canTransition({ status: 'deprecated' }, 'degraded', 'external.unreachable')).toBe(false);
    expect(canTransition({ status: 'disabled' }, 'degraded', 'external.unreachable')).toBe(false);
    expect(canTransition({ status: 'degraded', lifecycle: { degradedBy: 'external.unreachable' } }, 'active', 'external.recovered')).toBe(true);
    expect(canTransition({ status: 'degraded', lifecycle: { degradedBy: 'heartbeat.timeout' } }, 'active', 'external.recovered')).toBe(false);
    expect(canTransition({ status: 'degraded', lifecycle: { degradedBy: 'external.unreachable' } }, 'active', 'bit.heartbeat')).toBe(false);
  });

  it('degraded external tools still execute, with a warning', () => {
    const tool = { id: 'mcp:ext-a/echo', status: 'degraded' as const, sourceMetadata: { mcpServer: { name: 'ext-a' } } };
    expect(executionPolicy({ ...tool, lifecycle: { degradedBy: 'external.unreachable', degradedReason: 'probe says no' } })).toEqual({
      action: 'execute-with-warning', reason: 'probe says no',
    });
    expect(executionPolicy({ ...tool, lifecycle: { degradedBy: 'external.unreachable' } })).toEqual({
      action: 'execute-with-warning', reason: "External MCP server 'ext-a' did not answer its liveness probes",
    });
  });
});
