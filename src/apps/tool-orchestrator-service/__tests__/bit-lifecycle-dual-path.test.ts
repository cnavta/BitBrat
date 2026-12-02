/**
 * Sprint 70 (BL-007): backward compatibility and dual-path parity.
 *
 * Old path: internal.mcp.registration.v1 -> handleMcpRegistration -> service_registry
 * New path: internal.bit.started.v1     -> BitLifecycleCoordinator -> service_registry
 * Both feed RegistryWatcher -> McpClientManager -> registry adapter -> ToolRegistry.
 *
 * Uses real components end to end: events are produced by a real Bit (with MCP_AUTH_TOKEN set, as on
 * staging); the real orchestrator handlers, coordinator, DocumentStoreMcpServerStore, registry adapter,
 * McpBridge and ToolRegistry all run against one FakeDocumentStore. RegistryWatcher reconnects whenever
 * a record's JSON changes, so service_registry write counts are the reconnect counts.
 */
import { Bit } from '../../../common/base-server';
import { features, FF_BIT_LIFECYCLE_EVENTS } from '../../../common/feature-flags';
import { createMcpServerStore } from '../../../common/mcp/mcp-server-store';
import { McpBridge } from '../../../common/mcp/bridge';
import { INTERNAL_BIT_STARTED_V1, INTERNAL_MCP_REGISTRATION_V1 } from '../../../types/events';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { ToolRegistry } from '../modules/registry/tool-registry';
import { BitLifecycleCoordinator, SERVER_REGISTRY_COLLECTION, TOOL_REGISTRY_COLLECTION } from '../modules/lifecycle/bit-lifecycle-coordinator';
import { FakeDocumentStore } from '../modules/lifecycle/__fixtures__/fake-document-store';

const BIT = 'utility';
const FAKE_MCP_TOOLS = [
  { name: 'bit.health', description: 'Health', inputSchema: { type: 'object', properties: {} } },
  { name: 'bit.info', description: 'Info', inputSchema: { type: 'object', properties: {} } },
  { name: 'counter.get', description: 'Get a counter', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } },
];

const messageBus = require('../../../services/message-bus');

/** Start a real Bit and capture the registration + started payloads it publishes. */
async function produceEvents(instanceLabel: string): Promise<{ registration: any; started: any }> {
  const captured: Array<{ payload: any; attrs: any }> = [];
  const original = messageBus.createMessagePublisher;
  messageBus.createMessagePublisher = jest.fn(() => ({
    publishJson: async (payload: any, attrs: any) => { captured.push({ payload, attrs }); },
  }));
  try {
    const bit = new Bit({ serviceName: BIT, mcpExposure: 'platform-only' });
    (bit as any).app.listen = (_p: number, _h: string, cb: () => void) => { cb(); return { close() {} }; };
    await bit.start(3020);
    // Bit.close() would publish stopped; not needed here. Release resources without publishing:
    (bit as any).lifecycleStartedPublished = false;
    await bit.close(`test-${instanceLabel}`);
  } finally {
    messageBus.createMessagePublisher = original;
  }
  const registration = captured.find((c) => c.attrs?.type === INTERNAL_MCP_REGISTRATION_V1)!.payload;
  const started = captured.find((c) => c.attrs?.type === INTERNAL_BIT_STARTED_V1)!.payload;
  return { registration, started };
}

const connectionView = (r: any) => ({ name: r?.name, transport: r?.transport, url: r?.url, status: r?.status, env: r?.env });

describe('dual-path parity: internal.mcp.registration.v1 + internal.bit.started.v1 (BL-007)', () => {
  const saved = { SERVICE_NAME: process.env.SERVICE_NAME, MCP_AUTH_TOKEN: process.env.MCP_AUTH_TOKEN };
  let store: FakeDocumentStore;
  let orchestrator: ToolOrchestratorServer;
  let s: any;
  let writes: jest.SpyInstance;
  let coordinator: BitLifecycleCoordinator;
  let events: { registration: any; started: any };

  /** Simulate RegistryWatcher -> McpClientManager discovery for the current record. */
  const discover = async () => {
    const record = await store.get<any>(SERVER_REGISTRY_COLLECTION, BIT);
    if (!record || record.status !== 'active') return;
    const adapter = s.createToolRegistryAdapter();
    const bridge = new McpBridge({} as any, BIT);
    for (const t of FAKE_MCP_TOOLS) await adapter.registerTool(bridge.translateTool(t));
    await new Promise((r) => setImmediate(r)); // let ToolRegistry's async namespace bookkeeping settle
  };

  const toolIds = () => [...(store.collections.get(TOOL_REGISTRY_COLLECTION)?.keys() ?? [])].sort();

  beforeAll(async () => {
    process.env.MCP_AUTH_TOKEN = 'staging-like-secret';
    features.reset();
    features.setOverride(FF_BIT_LIFECYCLE_EVENTS, 'true');
    events = await produceEvents('i1');
    features.reset();
  });

  beforeEach(() => {
    process.env.SERVICE_NAME = 'tool-orchestrator';
    store = new FakeDocumentStore();
    orchestrator = new ToolOrchestratorServer();
    s = orchestrator as any;
    s.mcpServerStore = createMcpServerStore(store);
    s.toolRegistry = new ToolRegistry(store, { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as any);
    writes = jest.spyOn(s.mcpServerStore, 'upsert');
    coordinator = new BitLifecycleCoordinator({
      store,
      mcpServerStore: s.mcpServerStore,
      logger: s.getLogger(),
      isSelf: (n, p, c) => s.isSelfImport(n, p, c),
      reloadTools: jest.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(async () => {
    await orchestrator.close('test');
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (process.env as any)[k];
      else (process.env as any)[k] = v;
    }
  });

  it('the real Bit emits matching endpoints and auth on both paths (token value never sent)', () => {
    expect(events.started.mcpEndpoint).toBe(events.registration.payload.url);
    expect(events.started.mcpAuth).toBe('bearer');
    expect(events.registration.payload.env).toEqual({ Authorization: 'Bearer ${MCP_AUTH_TOKEN}' });
    expect(JSON.stringify(events)).not.toContain('staging-like-secret');
  });

  it('normal order (registration, then started): one record, ONE write (one reconnect)', async () => {
    await s.handleMcpRegistration(events.registration);
    await discover();
    expect(await coordinator.handleStarted(events.started)).toBe('registered');
    await discover();

    expect(writes).toHaveBeenCalledTimes(1);
    expect(store.collections.get(SERVER_REGISTRY_COLLECTION)!.size).toBe(1);
    expect(connectionView(store.peek(SERVER_REGISTRY_COLLECTION, BIT))).toEqual({
      name: BIT, transport: 'sse', url: events.started.mcpEndpoint, status: 'active',
      env: { Authorization: 'Bearer ${MCP_AUTH_TOKEN}' },
    });
  });

  it('reordered (started, then registration): converges to one record with identical connection config', async () => {
    await coordinator.handleStarted(events.started);
    await discover();
    const afterStarted = connectionView(store.peek(SERVER_REGISTRY_COLLECTION, BIT));
    await s.handleMcpRegistration(events.registration);
    await discover();

    expect(writes.mock.calls.length).toBeLessThanOrEqual(2);
    expect(store.collections.get(SERVER_REGISTRY_COLLECTION)!.size).toBe(1);
    // The connection-relevant fields were already correct (incl. auth) before the registration landed.
    expect(connectionView(store.peek(SERVER_REGISTRY_COLLECTION, BIT))).toEqual(afterStarted);
    expect(afterStarted.env).toEqual({ Authorization: 'Bearer ${MCP_AUTH_TOKEN}' });
  });

  it.each([
    ['registration first', ['registration', 'started']],
    ['started first', ['started', 'registration']],
  ])('no flapping (%s): redelivering both events after convergence writes nothing', async (_label, order) => {
    const deliver = async (which: string) =>
      which === 'registration' ? s.handleMcpRegistration(events.registration) : coordinator.handleStarted(events.started);
    for (const w of order) await deliver(w);
    const settled = writes.mock.calls.length;
    for (const w of order) await deliver(w);
    for (const w of [...order].reverse()) await deliver(w);
    expect(writes).toHaveBeenCalledTimes(settled);
  });

  it('restart: one forced write for re-discovery; the re-sent registration is skipped (signature unchanged)', async () => {
    await s.handleMcpRegistration(events.registration);
    await coordinator.handleStarted(events.started);
    writes.mockClear();

    features.setOverride(FF_BIT_LIFECYCLE_EVENTS, 'true');
    const second = await produceEvents('i2');
    features.reset();
    expect(second.started.instanceId).not.toBe(events.started.instanceId);

    await s.handleMcpRegistration(second.registration);
    expect(writes).toHaveBeenCalledTimes(0); // old path alone would never re-discover a restarted Bit
    expect(await coordinator.handleStarted(second.started)).toBe('restarted');
    expect(writes).toHaveBeenCalledTimes(1);
    expect(store.peek(SERVER_REGISTRY_COLLECTION, BIT).env).toEqual({ Authorization: 'Bearer ${MCP_AUTH_TOKEN}' });
  });

  it('no duplicate tool ids when discovery is triggered by both paths, in either order', async () => {
    await coordinator.handleStarted(events.started);
    await discover();
    await s.handleMcpRegistration(events.registration);
    await discover();
    await discover(); // extra reconnect for good measure
    expect(toolIds()).toEqual(['mcp:counter.get', 'mcp:utility/bit.health', 'mcp:utility/bit.info']);
    for (const id of toolIds()) expect(store.peek(TOOL_REGISTRY_COLLECTION, id).status).toBe('active');
  });

  it('parity: old-path-only and new-path-only produce the same connection config and the same tool set', async () => {
    // Old path only (as today, lifecycle discovery disabled)
    await s.handleMcpRegistration(events.registration);
    await discover();
    const oldConn = connectionView(store.peek(SERVER_REGISTRY_COLLECTION, BIT));
    const oldTools = toolIds();

    // New path only, on a fresh store
    await orchestrator.close('test');
    store = new FakeDocumentStore();
    orchestrator = new ToolOrchestratorServer();
    s = orchestrator as any;
    s.mcpServerStore = createMcpServerStore(store);
    s.toolRegistry = new ToolRegistry(store, { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as any);
    coordinator = new BitLifecycleCoordinator({
      store, mcpServerStore: s.mcpServerStore, logger: s.getLogger(),
      isSelf: (n, p, c) => s.isSelfImport(n, p, c), reloadTools: jest.fn().mockResolvedValue(undefined),
    });
    await coordinator.handleStarted(events.started);
    await discover();
    const newConn = connectionView(store.peek(SERVER_REGISTRY_COLLECTION, BIT));

    expect(newConn).toEqual(oldConn);
    expect(toolIds()).toEqual(oldTools);
    expect(oldTools).toHaveLength(FAKE_MCP_TOOLS.length);
  });
});
