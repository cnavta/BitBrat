/**
 * Sprint 75 (BL-029, technical-architecture.md 5.4): registry rows for tool-orchestrator's own tools.
 * Pure builders, the startup sync over the in-memory store, the root plan inputs, the gateway handler, and the
 * lifecycle code (Bit lifecycle coordinator, heartbeat monitor) leaving these rows alone.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { z } from 'zod';
import type { ToolRegistryDocument } from '../types';
import { ToolNamespacesSchema } from '../../../../common/tool-namespaces/contract';
import { createNamespaceResolver } from '../../../../common/tool-namespaces/resolver';
import {
  OWN_TOOL_SERVICE,
  buildOwnToolRow,
  isOwnToolRow,
  ownToolGatewayHandler,
  ownToolInputSchema,
  ownToolRowId,
  ownToolZodSchema,
  rootPlanInputs,
  syncOwnToolRows,
  type OwnToolRowStore,
} from './own-tool-rows';
import { FakeDocumentStore } from '../lifecycle/__fixtures__/fake-document-store';
import { BIT_REGISTRY_COLLECTION, BitLifecycleCoordinator, TOOL_REGISTRY_COLLECTION } from '../lifecycle/bit-lifecycle-coordinator';
import { HeartbeatMonitor } from '../lifecycle/heartbeat-monitor';
import { isServableTool } from '../lifecycle/tool-status-policy';

const NOW = new Date('2026-12-12T03:00:00.000Z');
const LATER = new Date('2026-12-12T04:00:00.000Z');

const listSpec = { description: 'List tools', schema: z.object({ source: z.array(z.enum(['internal', 'mcp'])).optional(), q: z.string().describe('query') }) };
const infoSpec = { description: 'Bit identity', schema: z.object({}) };
const TOOLS = [['tool.list', listSpec], ['bit.info', infoSpec]] as const;

/** The store adapter the service uses, over the fake store: new rows with `set`, changes with a shallow merge. */
function storeOver(fake: FakeDocumentStore, over: Partial<OwnToolRowStore> = {}): OwnToolRowStore & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    listOwn: async () => (await fake.getAll<ToolRegistryDocument>(TOOL_REGISTRY_COLLECTION)).filter((r) => isOwnToolRow(r)),
    put: async (row) => { calls.push(`put ${row.id}`); await fake.set(TOOL_REGISTRY_COLLECTION, row.id, row); },
    merge: async (id, updates) => { calls.push(`merge ${id}`); await fake.set(TOOL_REGISTRY_COLLECTION, id, updates, true); },
    remove: async (id) => { calls.push(`remove ${id}`); await fake.delete(TOOL_REGISTRY_COLLECTION, id); },
    ...over,
  };
}

describe('identity', () => {
  it('row ID and service follow the architecture', () => {
    expect(ownToolRowId('tool.list')).toBe('internal:tool-orchestrator/tool.list');
    expect(OWN_TOOL_SERVICE).toBe('tool-orchestrator');
  });

  const own = buildOwnToolRow('bit.info', infoSpec, '1.2.3', NOW);
  it('isOwnToolRow: true only when ID prefix, source and Bit name all agree', () => {
    expect(isOwnToolRow(own)).toBe(true);
    expect(isOwnToolRow({ ...own, id: 'internal:other/bit.info' })).toBe(false);
    expect(isOwnToolRow({ ...own, source: 'mcp' })).toBe(false);
    expect(isOwnToolRow({ ...own, sourceMetadata: { bit: { name: 'other' } } })).toBe(false);
    expect(isOwnToolRow({ ...own, sourceMetadata: {} })).toBe(false);
    expect(isOwnToolRow({ id: 'mcp:scheduler/bit.info', source: 'mcp', sourceMetadata: { mcpServer: { name: 'scheduler' } } })).toBe(false);
    expect(isOwnToolRow(own, 'other')).toBe(false);
  });
});

describe('buildOwnToolRow', () => {
  it('has the fields of TA 5.4 and the defaults discovered tools get', () => {
    const row = buildOwnToolRow('tool.list', listSpec, '1.2.3', NOW);
    expect(row).toEqual({
      id: 'internal:tool-orchestrator/tool.list',
      canonicalName: 'tool.list',
      description: 'List tools',
      source: 'internal',
      sourceMetadata: { bit: { name: 'tool-orchestrator', version: '1.2.3' } },
      inputSchema: expect.objectContaining({ type: 'object' }),
      rbac: { userRoles: { required: [], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } },
      config: { timeoutMs: 30000, retryPolicy: { maxAttempts: 3, backoffMs: 1000 } },
      health: { status: 'healthy', consecutiveFailures: 0 },
      status: 'active',
      tags: [],
      relatedTools: [],
      namespaces: ['unassigned/tool-orchestrator'], // no resolver given: nothing is mapped (Sprint 381)
      importedAt: NOW,
      lastUpdatedAt: NOW,
    });
    expect(row.sourceMetadata.mcpServer).toBeUndefined(); // what lifecycle handling selects rows by
  });

  it('Sprint 381: takes namespaces from the resolver; bit.* goes to fleet/tool-orchestrator', () => {
    const resolver = createNamespaceResolver(
      ToolNamespacesSchema.parse({
        'admin/tools': { kind: 'capability', description: 'd', tools: ['tool-orchestrator:tool.*'] },
        'admin/diagnostics': { kind: 'view', description: 'd', tools: ['tool-orchestrator:tool.list'] },
      }),
      { services: ['tool-orchestrator'] },
    );
    expect(buildOwnToolRow('tool.list', listSpec, '1.2.3', NOW, OWN_TOOL_SERVICE, resolver).namespaces).toEqual(['admin/tools', 'admin/diagnostics']);
    expect(buildOwnToolRow('bit.info', infoSpec, '1.2.3', NOW, OWN_TOOL_SERVICE, resolver).namespaces).toEqual(['fleet/tool-orchestrator']);
    expect(buildOwnToolRow('bit.info', infoSpec, '1.2.3', NOW).namespaces).toEqual(['fleet/tool-orchestrator']);
  });
});

describe('input schema (zod 4 z.toJSONSchema, io input)', () => {
  it('is the JSON Schema of the tool\'s Zod schema, required fields and descriptions included', () => {
    expect(ownToolInputSchema(listSpec.schema)).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        source: { type: 'array', items: { type: 'string', enum: ['internal', 'mcp'] } },
        q: { type: 'string', description: 'query' },
      },
      required: ['q'],
    });
  });

  it('is the same document the SDK converts (the standard-schema hook with the same target)', () => {
    for (const [, spec] of TOOLS) {
      expect(ownToolInputSchema(spec.schema)).toEqual((spec.schema as any)['~standard'].jsonSchema.input({ target: 'draft-2020-12' }));
    }
  });

  it('input defaults stay optional (io: input), unlike the output form', () => {
    const schema = z.object({ limit: z.number().default(10) });
    expect(ownToolInputSchema(schema).required).toBeUndefined();
  });

  it('accepts a raw Zod shape and an empty shape, as registerTool does', () => {
    expect(ownToolInputSchema({ a: z.string() })).toMatchObject({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] });
    expect(ownToolInputSchema({})).toMatchObject({ type: 'object', properties: {} });
  });

  it.each([null, undefined, 'x', 42, [], { a: 1 }, { a: z.string(), b: 'no' }])('refuses %p', (schema) => {
    expect(ownToolZodSchema(schema)).toBeNull();
    expect(() => ownToolInputSchema(schema)).toThrow(/neither a Zod schema nor a raw Zod shape/);
  });

  it('refuses a schema that is not an object (MCP tools take objects)', () => {
    expect(() => ownToolInputSchema(z.string())).toThrow(/must describe an object/);
  });
});

describe('syncOwnToolRows', () => {
  let fake: FakeDocumentStore;
  beforeEach(() => { fake = new FakeDocumentStore(); });
  const rows = async () => (await fake.getAll<any>(TOOL_REGISTRY_COLLECTION)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const sync = (store: OwnToolRowStore, over: Partial<Parameters<typeof syncOwnToolRows>[0]> = {}) =>
    syncOwnToolRows({ tools: TOOLS, serviceVersion: '1.0.0', store, now: NOW, ...over });

  it('creates one row per own tool, even when another Bit\'s row has the same canonical name (no duplicate check)', async () => {
    fake.seed(TOOL_REGISTRY_COLLECTION, 'mcp:scheduler/bit.info', { id: 'mcp:scheduler/bit.info', canonicalName: 'bit.info', source: 'mcp', status: 'active', sourceMetadata: { mcpServer: { name: 'scheduler' } } });
    const result = await sync(storeOver(fake));
    expect(result.created.map((r) => r.id)).toEqual(['internal:tool-orchestrator/tool.list', 'internal:tool-orchestrator/bit.info']);
    expect(result.withRow).toEqual(['tool.list', 'bit.info']);
    expect(result.updated).toEqual([]);
    expect(result.deleted).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect((await rows()).map((r) => r.id)).toEqual(['internal:tool-orchestrator/bit.info', 'internal:tool-orchestrator/tool.list', 'mcp:scheduler/bit.info']);
  });

  it('is idempotent: a second sync writes nothing and creates nothing (stored JSONB key order does not matter)', async () => {
    await sync(storeOver(fake));
    const again = storeOver(fake);
    const result = await sync(again, { now: LATER });
    expect(again.calls).toEqual([]);
    expect(result.created).toEqual([]);
    expect(result.unchanged.sort()).toEqual(['internal:tool-orchestrator/bit.info', 'internal:tool-orchestrator/tool.list']);
  });

  it('refreshes only what the code determines and keeps what someone else changed', async () => {
    await sync(storeOver(fake));
    const id = 'internal:tool-orchestrator/tool.list';
    // An admin disabled the row and set a role (tool.update_config), and health was updated by the health updater.
    await fake.set(TOOL_REGISTRY_COLLECTION, id, {
      status: 'disabled', rbac: { userRoles: { required: ['admin'], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } },
      config: { timeoutMs: 5000, retryPolicy: { maxAttempts: 1, backoffMs: 10 } }, health: { status: 'unhealthy', consecutiveFailures: 7 }, tags: ['kept'],
    }, true);
    const before = (await fake.get<any>(TOOL_REGISTRY_COLLECTION, id))!;

    const changed = [['tool.list', { description: 'List tools (new text)', schema: z.object({ q: z.string() }) }], ['bit.info', infoSpec]] as const;
    const store = storeOver(fake);
    const result = await sync(store, { tools: changed, serviceVersion: '2.0.0', now: LATER });

    // The new version reaches every row's sourceMetadata; only tool.list's text and schema changed.
    expect(result.updated).toEqual([
      { id, fields: ['description', 'inputSchema', 'sourceMetadata'] },
      { id: 'internal:tool-orchestrator/bit.info', fields: ['sourceMetadata'] },
    ]);
    expect(store.calls).toEqual([`merge ${id}`, 'merge internal:tool-orchestrator/bit.info']);
    const after = (await fake.get<any>(TOOL_REGISTRY_COLLECTION, id))!;
    expect(after.description).toBe('List tools (new text)');
    expect(after.inputSchema.properties).toEqual({ q: { type: 'string' } });
    expect(after.sourceMetadata).toEqual({ bit: { name: 'tool-orchestrator', version: '2.0.0' } });
    expect(after.lastUpdatedAt).toBe(LATER.toISOString());
    for (const kept of ['status', 'rbac', 'config', 'health', 'tags', 'importedAt', 'namespaces', 'canonicalName', 'source'] as const) {
      expect(after[kept]).toEqual(before[kept]);
    }
    expect(after.status).toBe('disabled');
  });

  it('Sprint 381: leaves an existing row\'s namespaces to the namespace sync (TOOL_NAMESPACE_SYNC)', async () => {
    await sync(storeOver(fake));
    const id = 'internal:tool-orchestrator/bit.info';
    await fake.set(TOOL_REGISTRY_COLLECTION, id, { namespaces: ['elsewhere'] }, true);
    const result = await sync(storeOver(fake), { now: LATER });
    expect(result.updated).toEqual([]);
    expect((await fake.get<any>(TOOL_REGISTRY_COLLECTION, id))!.namespaces).toEqual(['elsewhere']);
  });

  it('deletes the rows of tools that no longer exist, and only own rows', async () => {
    await sync(storeOver(fake));
    fake.seed(TOOL_REGISTRY_COLLECTION, 'mcp:scheduler/tool.gone', { id: 'mcp:scheduler/tool.gone', canonicalName: 'tool.gone', source: 'mcp', status: 'active', sourceMetadata: { mcpServer: { name: 'scheduler' } } });
    fake.seed(TOOL_REGISTRY_COLLECTION, 'internal:other-bit/tool.gone', { id: 'internal:other-bit/tool.gone', canonicalName: 'tool.gone', source: 'internal', status: 'active', sourceMetadata: { bit: { name: 'other-bit' } } });
    const store = storeOver(fake);
    const result = await sync(store, { tools: [TOOLS[1]] }); // tool.list is gone
    expect(result.deleted).toEqual(['internal:tool-orchestrator/tool.list']);
    expect(store.calls).toEqual(['remove internal:tool-orchestrator/tool.list']);
    expect((await rows()).map((r) => r.id)).toEqual(['internal:other-bit/tool.gone', 'internal:tool-orchestrator/bit.info', 'mcp:scheduler/tool.gone']);
  });

  it('a tool whose schema cannot be converted gets no row, keeps an existing one, and does not stop the others', async () => {
    await sync(storeOver(fake));
    const broken = [['tool.list', { description: 'x', schema: 'not a schema' }], ['tool.new', { description: 'n', schema: z.object({}) }]] as const;
    const result = await sync(storeOver(fake), { tools: broken });
    expect(result.skipped).toEqual([{ name: 'tool.list', reason: 'schema', error: expect.stringMatching(/neither a Zod schema/) }]);
    expect(result.withRow).toEqual(['tool.new']);
    expect(result.created.map((r) => r.id)).toEqual(['internal:tool-orchestrator/tool.new']);
    // tool.list still exists as a tool, so its row stays; bit.info is gone as a tool, so its row goes.
    expect(result.deleted).toEqual(['internal:tool-orchestrator/bit.info']);
    expect((await rows()).map((r) => r.id)).toEqual(['internal:tool-orchestrator/tool.list', 'internal:tool-orchestrator/tool.new']);
  });

  it('one failing write is reported and the other rows are still written', async () => {
    const store = storeOver(fake, {
      put: async (row) => { if (row.id.endsWith('/tool.list')) throw new Error('store is down'); await fake.set(TOOL_REGISTRY_COLLECTION, row.id, row); },
    });
    const result = await sync(store);
    expect(result.skipped).toEqual([{ name: 'tool.list', reason: 'store', error: 'store is down' }]);
    expect(result.withRow).toEqual(['bit.info']);
    expect((await rows()).map((r) => r.id)).toEqual(['internal:tool-orchestrator/bit.info']);
  });

  it('throws when the existing rows cannot be listed (the caller is fail-open)', async () => {
    await expect(sync(storeOver(fake, { listOwn: async () => { throw new Error('no connection'); } }))).rejects.toThrow('no connection');
  });
});

describe('rootPlanInputs', () => {
  const ownRow = (name: string, over: Record<string, unknown> = {}) => ({ ...buildOwnToolRow(name, infoSpec, '1.0.0', NOW), ...over }) as ToolRegistryDocument;
  const mcp = (id: string, over: Record<string, unknown> = {}) =>
    ({ id, canonicalName: id, source: 'mcp', status: 'active', sourceMetadata: { mcpServer: { name: 'x' } }, ...over }) as unknown as ToolRegistryDocument;

  it('takes own-tool rows out of the registry tools and gives each own tool its row ID', () => {
    const rows = [mcp('a'), ownRow('bit.info'), mcp('b')];
    const { registryTools, ownTools } = rootPlanInputs(rows, ['bit.info', 'tool.list'], isServableTool);
    expect(registryTools.map((r) => r.id)).toEqual(['a', 'b']);
    expect(ownTools).toEqual([{ name: 'bit.info', toolId: 'internal:tool-orchestrator/bit.info' }, { name: 'tool.list' }]);
    expect('toolId' in ownTools[1]).toBe(false); // no row: no key at all
  });

  it('keeps only servable registry tools, and ignores the status of an own-tool row', () => {
    const rows = [mcp('on'), mcp('off', { status: 'disabled' }), ownRow('bit.info', { status: 'disabled' })];
    const { registryTools, ownTools } = rootPlanInputs(rows, ['bit.info'], isServableTool);
    expect(registryTools.map((r) => r.id)).toEqual(['on']);
    expect(ownTools).toEqual([{ name: 'bit.info', toolId: 'internal:tool-orchestrator/bit.info' }]);
  });

  it('an own-tool row of a tool that is not registered any more is not planned at all', () => {
    const { registryTools, ownTools } = rootPlanInputs([ownRow('tool.gone')], ['bit.info'], isServableTool);
    expect(registryTools).toEqual([]);
    expect(ownTools).toEqual([{ name: 'bit.info' }]);
  });
});

describe('ownToolGatewayHandler', () => {
  const ctx = { userId: 'u1', userRoles: ['admin'], sessionId: 's1' };

  it('parses the arguments with the tool\'s schema first (defaults applied, unknown keys dropped), then runs the handler with the context', async () => {
    const handler = jest.fn(async (args: any) => ({ content: [{ type: 'text', text: JSON.stringify(args) }] }));
    const run = ownToolGatewayHandler({ schema: z.object({ limit: z.number().default(10), q: z.string().optional() }), handler });
    const result = await run({ q: 'x', stray: true }, ctx);
    expect(handler).toHaveBeenCalledWith({ limit: 10, q: 'x' }, ctx);
    expect(result.content[0].text).toBe('{"limit":10,"q":"x"}');
  });

  it('answers invalid arguments with an error result and never calls the handler', async () => {
    const handler = jest.fn();
    const run = ownToolGatewayHandler({ schema: z.object({ toolId: z.string().min(1) }), handler });
    const result = await run({ toolId: 42 }, ctx);
    expect(handler).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text as string)).toEqual({ error: 'Invalid arguments', issues: [{ path: 'toolId', message: expect.any(String) }] });
  });

  it('missing arguments are {} (an empty schema accepts them)', async () => {
    const handler = jest.fn(async () => ({ content: [] }));
    await ownToolGatewayHandler({ schema: z.object({}), handler })(undefined, ctx);
    expect(handler).toHaveBeenCalledWith({}, ctx);
  });

  it('a handler error propagates (the gateway reports it)', async () => {
    const run = ownToolGatewayHandler({ schema: z.object({}), handler: async () => { throw new Error('boom'); } });
    await expect(run({}, ctx)).rejects.toThrow('boom');
  });
});

describe('lifecycle handling never touches own-tool rows', () => {
  const T0 = Date.parse('2026-12-12T12:00:00.000Z');
  let store: FakeDocumentStore;
  let coordinator: BitLifecycleCoordinator;
  let nowMs: number;
  const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
  const bit = (bitName: string, over: Record<string, unknown> = {}) => ({
    bitName, instanceId: `${bitName}-i1`, category: 'platform', profile: 'core', mcpExposure: 'platform-only',
    host: `${bitName}.bitbrat.local`, port: 3000, healthEndpoint: `http://${bitName}:3000/healthz`, status: 'active',
    startedAt: new Date(T0 - 3_600_000).toISOString(), restartCount: 0, lastEventAt: new Date(T0 - 3_600_000).toISOString(),
    createdAt: 'c', updatedAt: 'u', heartbeatIntervalMs: 30_000, lastHeartbeatAt: new Date(T0 - 3_600_000).toISOString(), ...over,
  });
  const ids = () => store.getAll<any>(TOOL_REGISTRY_COLLECTION);
  const snapshot = async () => JSON.stringify((await ids()).filter((r) => isOwnToolRow(r)).sort((a, b) => (a.id < b.id ? -1 : 1)));

  beforeEach(async () => {
    nowMs = T0;
    store = new FakeDocumentStore();
    // The service as a Bit in bit_registry (silent for an hour), another Bit, and rows of both.
    store.seed(BIT_REGISTRY_COLLECTION, 'tool-orchestrator', bit('tool-orchestrator'));
    store.seed(BIT_REGISTRY_COLLECTION, 'scheduler', bit('scheduler'));
    store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:scheduler/bit.info', { id: 'mcp:scheduler/bit.info', canonicalName: 'bit.info', status: 'active', source: 'mcp', sourceMetadata: { mcpServer: { name: 'scheduler' } } });
    await syncOwnToolRows({ tools: TOOLS, serviceVersion: '1.0.0', store: storeOver(store), now: new Date(T0) });
    coordinator = new BitLifecycleCoordinator({
      store, mcpServerStore: { upsert: jest.fn(), watch: () => () => {} }, logger,
      isSelf: () => false, // strictest: even without the self guard, own rows are not selected
      selfName: 'tool-orchestrator', reloadTools: jest.fn().mockResolvedValue(undefined), onToolTransitions: jest.fn(), now: () => new Date(nowMs),
    });
  });

  it('the heartbeat monitor degrades a silent Bit\'s rows (positive control) and leaves the own rows as they were', async () => {
    const monitor = new HeartbeatMonitor({ store, coordinator, logger, baseTimeoutMs: 90_000, checkIntervalMs: 60_000, now: () => new Date(nowMs) });
    monitor.start();
    nowMs += 200_000;
    const before = await snapshot();
    const result = await monitor.check();
    monitor.stop();
    expect(result.degraded.sort()).toEqual(['scheduler', 'tool-orchestrator']); // both Bits went silent
    expect((await store.get<any>(TOOL_REGISTRY_COLLECTION, 'mcp:scheduler/bit.info'))!.status).toBe('degraded'); // the control
    expect(await snapshot()).toBe(before);
    for (const row of (await ids()).filter((r) => isOwnToolRow(r))) expect(row.status).toBe('active');
  });

  it('a Bit stopped event for tool-orchestrator deprecates no own row; the same event for another Bit deprecates its rows', async () => {
    const event = (bitName: string) => ({
      v: '1', eventType: 'stopped', correlationId: `bit-${bitName}-stop`, instanceId: `${bitName}-i1`, bitName,
      bitCategory: 'platform', bitProfile: 'core', mcpExposure: 'platform-only', host: `${bitName}.bitbrat.local`, port: 3000,
      mcpEndpoint: `http://${bitName}.bitbrat.local:3000/mcp`, healthEndpoint: `http://${bitName}:3000/healthz`,
      timestamp: new Date(T0).toISOString(), metadata: { reason: 'signal:SIGTERM', graceful: true, uptime: 1000 },
    });
    const before = await snapshot();
    expect(await coordinator.handleStopped(event('tool-orchestrator'))).toBe('stopped');
    expect(await snapshot()).toBe(before);
    expect(await coordinator.handleStopped(event('scheduler'))).toBe('stopped');
    expect((await store.get<any>(TOOL_REGISTRY_COLLECTION, 'mcp:scheduler/bit.info'))!.status).toBe('deprecated'); // the control
    expect(await snapshot()).toBe(before);
  });
});

describe('startup order in setup()', () => {
  // setup() needs a database, a bus and a registry watcher, so it is not run here; its order is pinned from the source.
  const source = readFileSync(resolve(__dirname, '../../../tool-orchestrator-service.ts'), 'utf8');
  const setupStart = source.indexOf('public async setup(): Promise<void>');

  it('the own-tool rows are synced once, after the own tools are registered and before the first cache load', () => {
    const register = source.indexOf('this.registerMcpTools();', setupStart);
    const sync = source.indexOf('await this.syncOwnToolRowsAtStartup();', setupStart);
    const firstLoad = source.indexOf('await this.loadToolsFromRegistry();', setupStart);
    expect(setupStart).toBeGreaterThan(0);
    expect(register).toBeGreaterThan(setupStart);
    expect(sync).toBeGreaterThan(register);
    expect(firstLoad).toBeGreaterThan(sync);
    expect(source.split('await this.syncOwnToolRowsAtStartup();')).toHaveLength(2); // called exactly once
  });

  it('the gateway exists before the sync registers handlers in it', () => {
    const gateway = source.indexOf('this.toolGateway = new ToolGateway(', setupStart);
    const sync = source.indexOf('await this.syncOwnToolRowsAtStartup();', setupStart);
    expect(gateway).toBeGreaterThan(setupStart);
    expect(gateway).toBeLessThan(sync);
  });
});
