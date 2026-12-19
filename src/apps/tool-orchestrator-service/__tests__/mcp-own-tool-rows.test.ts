/**
 * Sprint 75 (BL-029, technical-architecture.md 5.4): registry rows for tool-orchestrator's own tools, seen through
 * real MCP SDK clients over HTTP. The startup path (register own tools, sync rows, load the cache) runs for real over
 * the in-memory document store; only the namespace-prefix query is replaced (the fake store has no prefix operator).
 *
 * - root serves each own tool under its advertised name, names each row in `_meta`, and does not advertise the rows twice;
 * - sprint 381: the rows' namespaces come from architecture.yaml toolNamespaces (the real file, loaded by the
 *   service): `bit.*` in fleet/tool-orchestrator, `tool.*` in admin/tools, and so on. Those namespace endpoints
 *   advertise the same names and a call through them executes;
 * - sprint 381 (planning/sprint-381-td8yje/technical-architecture.md §5.1): names do not depend on namespaces, so an own
 *   tool has one name everywhere: `bit.*` is `tool-orchestrator.bit.*` (qualified), anything else its bare name;
 * - each row's inputSchema equals what a client receives from tools/list for the same tool;
 * - `tool.registered.v2` goes out for newly created rows only; rows of vanished tools are deleted;
 * - a failing sync leaves root as it was (the same names, no `_meta`).
 */
import type { Server } from 'http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { ToolRegistry } from '../modules/registry/tool-registry';
import { ModelRegistry } from '../modules/models/model-registry';
import { ToolGateway } from '../modules/gateway/tool-gateway';
import { FakeDocumentStore } from '../modules/lifecycle/__fixtures__/fake-document-store';
import { TOOL_REGISTRY_COLLECTION } from '../modules/lifecycle/bit-lifecycle-coordinator';
import { isOwnToolRow, ownToolRowId } from '../modules/registry/own-tool-rows';
import { readRegistryMeta } from '../../../common/mcp/registry-meta';
import { isServableTool } from '../modules/lifecycle/tool-status-policy';

const underPrefix = (ns: string, prefix: string) => ns === prefix || ns.startsWith(`${prefix}/`);
/** Sprint 381: the name an own tool is advertised under, on root and on its namespace endpoints alike. */
const advertised = (name: string) => (name.startsWith('bit.') ? `tool-orchestrator.${name}` : name);
/** Derivation on root (own tools) and on a namespace endpoint (registry rows). */
const rootDerivation = (name: string) => (name.startsWith('bit.') ? 'qualified' : 'bare');
const namespaceDerivation = (name: string) => (name.startsWith('bit.') ? 'qualified' : 'canonical');
const logger = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });

const otherBitRow = (id: string, canonicalName: string, bit: string) => ({
  id, canonicalName, namespaces: [bit], status: 'active', source: 'mcp', description: `${bit} ${canonicalName}`,
  sourceMetadata: { mcpServer: { name: bit } }, inputSchema: { jsonSchema: { type: 'object', properties: {} } },
  rbac: { userRoles: { required: [], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } },
  config: { timeoutMs: 30000, retryPolicy: { maxAttempts: 3, backoffMs: 1000 } }, health: { status: 'healthy' }, tags: [], relatedTools: [],
});

describe('registry rows for tool-orchestrator\'s own tools (BL-029)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let fake: FakeDocumentStore;
  let registry: ToolRegistry;
  let http: Server;
  let base: string;
  let publishRegistered: jest.Mock;
  let log: ReturnType<typeof logger>;
  const clients: Client[] = [];

  const ownNames = (): string[] => Array.from((s.registeredTools as Map<string, unknown>).keys());
  const row = async (id: string) => (await fake.get<any>(TOOL_REGISTRY_COLLECTION, id))!;
  const allRows = () => fake.getAll<any>(TOOL_REGISTRY_COLLECTION);

  async function startServer(opts: { sync?: boolean } = {}): Promise<void> {
    delete process.env.MCP_AUTH_TOKEN;
    server = new ToolOrchestratorServer();
    s = server as any;
    fake = new FakeDocumentStore();
    log = logger();
    registry = new ToolRegistry(fake, log as any);
    registry.queryToolsByNamespacePrefix = async (prefixes: string[]) =>
      (await registry.queryTools({})).filter((t) => (t.namespaces ?? []).some((ns) => prefixes.some((p) => underPrefix(ns, p))));
    s.documentStore = fake;
    s.toolRegistry = registry;
    s.modelRegistry = new ModelRegistry(fake, log as any);
    s.toolGateway = new ToolGateway(registry, s.modelRegistry, { defaultTimeoutMs: 5000, cacheMaxSize: 100, cacheTtlMs: 1000, enableLogging: false }, undefined, log as any);
    publishRegistered = jest.fn().mockResolvedValue(true);
    s.toolEvents = { publishRegistered };
    s.getLogger = () => log;
    s.configureToolNamespaces(registry); // Sprint 381: the resolver from the repository's architecture.yaml

    // Another Bit's rows, one with the same canonical name as an own tool (the reason rows bypass registerTool).
    fake.seed(TOOL_REGISTRY_COLLECTION, 'mcp:scheduler/bit.info', otherBitRow('mcp:scheduler/bit.info', 'bit.info', 'scheduler'));
    fake.seed(TOOL_REGISTRY_COLLECTION, 'mcp:scheduler/create_schedule', otherBitRow('mcp:scheduler/create_schedule', 'create_schedule', 'scheduler'));

    s.registerMcpTools();
    if (opts.sync !== false) await s.syncOwnToolRowsAtStartup();
    await s.loadToolsFromRegistry();
    s.setupRestApiEndpoint();
    s.setupNamespaceMcpRoutes();
    http = await new Promise<Server>((resolve) => { const h = s.app.listen(0, '127.0.0.1', () => resolve(h)); });
    base = `http://127.0.0.1:${(http.address() as any).port}`;
  }

  afterEach(async () => {
    while (clients.length) await clients.pop()!.close().catch(() => undefined);
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await server.close('test');
  });

  const connect = async (path: string) => {
    const c = new Client({ name: 'bl029', version: '1.0.0' }, { capabilities: {} });
    clients.push(c);
    await c.connect(new StreamableHTTPClientTransport(new URL(`${base}${path}`)));
    return c;
  };
  const list = async (path: string) => (await (await connect(path)).listTools()).tools;
  const textOf = (res: any) => JSON.parse(res.content[0].text);

  describe('rows', () => {
    beforeEach(() => startServer());

    it('one row per own tool, with the fields of TA 5.4 and the namespaces architecture.yaml gives it', async () => {
      const names = ownNames();
      expect(names.length).toBeGreaterThan(25); // bit.* control plane + tool.*, model.*, composition.*
      for (const name of ['tool.list', 'bit.info', 'tool.advertisement.explain', 'tool.metrics', 'composition.list_tools']) expect(names).toContain(name);

      const own = (await allRows()).filter((r) => isOwnToolRow(r));
      expect(own.map((r) => r.id).sort()).toEqual(names.map((n) => ownToolRowId(n)).sort());
      for (const name of names) {
        const r = await row(ownToolRowId(name));
        expect(r).toMatchObject({
          id: `internal:tool-orchestrator/${name}`, canonicalName: name, source: 'internal', status: 'active',
          sourceMetadata: { bit: { name: 'tool-orchestrator', version: expect.any(String) } },
          rbac: { userRoles: { required: [], denied: [] } }, config: { timeoutMs: 30000 }, health: { status: 'healthy' },
        });
        expect(r.namespaces).toEqual(registry.getNamespaceResolver().resolve({ originService: 'tool-orchestrator', canonicalName: name, source: 'internal' }).namespaces);
        expect(r.namespaces.some((ns: string) => ns.startsWith('unassigned/'))).toBe(false);
        expect(r.description).toBe(s.registeredTools.get(name).description);
        expect(r.sourceMetadata.mcpServer).toBeUndefined();
      }
      expect((await row(ownToolRowId('bit.info'))).namespaces).toEqual(['fleet/tool-orchestrator']);
      expect((await row(ownToolRowId('tool.list'))).namespaces).toEqual(['admin/tools']);
    });

    it('the rows did not touch other Bits\' rows, including the one with the same canonical name', async () => {
      expect((await row('mcp:scheduler/bit.info')).sourceMetadata).toEqual({ mcpServer: { name: 'scheduler' } });
      expect((await allRows()).filter((r) => r.canonicalName === 'bit.info').map((r) => r.id).sort())
        .toEqual(['internal:tool-orchestrator/bit.info', 'mcp:scheduler/bit.info']);
    });

    it('Sprint 381 (BL-008): after the startup rebuild each namespace of the rows has a descriptive table row, without a stored count', async () => {
      await s.syncToolNamespacesAtStartup();
      const rows = await allRows();
      const namespaces = new Set(rows.filter((r) => isOwnToolRow(r)).flatMap((r) => r.namespaces as string[]));
      expect([...namespaces]).toEqual(expect.arrayContaining(['fleet/tool-orchestrator', 'admin/tools']));
      for (const path of namespaces) {
        const tableRow = await fake.get<any>('platform_tool_namespaces', path);
        expect(tableRow).toMatchObject({ path, source: 'architecture.yaml' });
        expect(tableRow).not.toHaveProperty('toolCount');
      }
      expect(await fake.get<any>('platform_tool_namespaces', 'admin/tools')).toMatchObject({ kind: 'capability', description: 'Inspect, configure and trace registry tools' });
    });

    it('each row\'s inputSchema equals the inputSchema a real client receives from tools/list for the same tool', async () => {
      const tools = await list('/mcp');
      let compared = 0;
      for (const name of ownNames()) {
        const tool = tools.find((t) => t.name === advertised(name));
        expect(tool).toBeDefined();
        expect((await row(ownToolRowId(name))).inputSchema).toEqual(tool!.inputSchema);
        compared++;
      }
      expect(compared).toBe(ownNames().length);
      // Not trivially equal: a tool with parameters really has them.
      expect((await row('internal:tool-orchestrator/tool.metrics')).inputSchema.properties).toHaveProperty('toolId');
    });

    it('tool.registered.v2 is published for newly created rows only', async () => {
      expect(publishRegistered).toHaveBeenCalledTimes(ownNames().length);
      expect(publishRegistered.mock.calls.every(([r, opts]) => isOwnToolRow(r) && opts.trigger === 'discovery')).toBe(true);

      publishRegistered.mockClear();
      await s.syncOwnToolRowsAtStartup(); // a restart: nothing is new
      expect(publishRegistered).not.toHaveBeenCalled();
      expect(log.info).toHaveBeenCalledWith('tool_orchestrator.own_tool_rows.synced', expect.objectContaining({ created: 0, updated: 0, unchanged: ownNames().length }));
    });

    it('a row of another internal source is never mistaken for an own-tool row, and is never deleted by the sync', async () => {
      // `queryTools({ source: ['internal'] })` returns every internal row; only the own-tool rows are the sync's to delete.
      fake.seed(TOOL_REGISTRY_COLLECTION, 'agent.sendProgressUpdate', {
        ...otherBitRow('agent.sendProgressUpdate', 'agent.sendProgressUpdate', 'tool-gateway'), source: 'internal', sourceMetadata: {},
      });
      fake.seed(TOOL_REGISTRY_COLLECTION, 'internal:other-bit/tool.list', {
        ...otherBitRow('internal:other-bit/tool.list', 'tool.list', 'other-bit'), source: 'internal', sourceMetadata: { bit: { name: 'other-bit' } },
      });
      await s.syncOwnToolRowsAtStartup();
      expect(await fake.get(TOOL_REGISTRY_COLLECTION, 'agent.sendProgressUpdate')).not.toBeNull();
      expect(await fake.get(TOOL_REGISTRY_COLLECTION, 'internal:other-bit/tool.list')).not.toBeNull();
      expect(log.info).toHaveBeenLastCalledWith('tool_orchestrator.own_tool_rows.synced', expect.objectContaining({ deleted: [] }));
    });

    it('a tool whose schema cannot be converted gets no row and no gateway handler, and the others are unaffected', async () => {
      const gateway = s.toolGateway;
      const spy = jest.spyOn(gateway, 'registerInternalTool');
      s.registeredTools.set('broken.tool', { description: 'no usable schema', schema: 'not a schema', handler: async () => ({ content: [] }) });
      await s.syncOwnToolRowsAtStartup();
      expect(await fake.get(TOOL_REGISTRY_COLLECTION, ownToolRowId('broken.tool'))).toBeNull();
      expect(spy.mock.calls.map(([id]) => id)).not.toContain(ownToolRowId('broken.tool'));
      expect(spy.mock.calls.map(([id]) => id)).toContain(ownToolRowId('tool.list'));
      expect(log.warn).toHaveBeenCalledWith('tool_orchestrator.own_tool_rows.synced_with_skips', expect.objectContaining({
        skipped: [expect.objectContaining({ name: 'broken.tool', reason: 'schema' })],
      }));
      s.registeredTools.delete('broken.tool');
    });

    it('rows of tools that no longer exist are deleted, other rows are not', async () => {
      fake.seed(TOOL_REGISTRY_COLLECTION, 'internal:tool-orchestrator/tool.removed', {
        ...(await row('internal:tool-orchestrator/tool.list')), id: 'internal:tool-orchestrator/tool.removed', canonicalName: 'tool.removed',
      });
      await s.syncOwnToolRowsAtStartup();
      expect(await fake.get(TOOL_REGISTRY_COLLECTION, 'internal:tool-orchestrator/tool.removed')).toBeNull();
      expect(await fake.get(TOOL_REGISTRY_COLLECTION, 'mcp:scheduler/bit.info')).not.toBeNull();
      expect(await fake.get(TOOL_REGISTRY_COLLECTION, 'internal:tool-orchestrator/tool.list')).not.toBeNull();
    });
  });

  describe('root /mcp', () => {
    beforeEach(() => startServer());

    it('serves own tools under their advertised names (bit.* qualified, others bare) and names each row in _meta', async () => {
      const tools = await list('/mcp');
      for (const name of ownNames()) {
        const t = tools.find((x) => x.name === advertised(name))!;
        expect(t).toBeDefined();
        expect(readRegistryMeta(t._meta)).toEqual({ toolId: ownToolRowId(name), derivation: rootDerivation(name) });
      }
    });

    it('does not advertise the rows a second time', async () => {
      const tools = await list('/mcp');
      const names = tools.map((t) => t.name);
      expect(new Set(names).size).toBe(names.length); // no name twice
      const metaIds = tools.map((t) => { const m = readRegistryMeta(t._meta); return typeof m === 'object' ? m.toolId : undefined; }).filter(Boolean);
      expect(new Set(metaIds).size).toBe(metaIds.length); // one name per row
      // own tools + the other Bit's two tools (its bit.* qualified with its service, its functional tool by canonical name)
      expect(names.sort()).toEqual([...ownNames().map(advertised), 'scheduler.bit.info', 'create_schedule'].sort());
    });

    it('registry tools are advertised as before', async () => {
      const tools = await list('/mcp');
      expect(readRegistryMeta(tools.find((t) => t.name === 'scheduler.bit.info')!._meta)).toEqual({ toolId: 'mcp:scheduler/bit.info', derivation: 'qualified' });
      expect(readRegistryMeta(tools.find((t) => t.name === 'create_schedule')!._meta)).toEqual({ toolId: 'mcp:scheduler/create_schedule', derivation: 'canonical' });
    });

    it('own tools stay outside the cap', async () => {
      process.env.MCP_MAX_TOOLS_LIST = '1';
      try {
        const names = (await list('/mcp')).map((t) => t.name);
        const own = ownNames().map(advertised);
        expect(names.filter((n) => own.includes(n)).sort()).toEqual([...own].sort());
        expect(names.filter((n) => n === 'scheduler.bit.info' || n === 'create_schedule')).toHaveLength(1); // the cap applies to registry tools only
      } finally { delete process.env.MCP_MAX_TOOLS_LIST; }
    });

    it('a call to an own tool still executes on root', async () => {
      const c = await connect('/mcp');
      const res: any = await c.callTool({ name: 'tool-orchestrator.bit.info', arguments: {} });
      expect(res.isError).toBeFalsy();
      expect(textOf(res)).toMatchObject({ name: expect.any(String) });
    });

    it('explanation: an own-tool row has the same name on root and on its namespace', async () => {
      const c = await connect('/mcp');
      const ask = async (toolId: string, endpoint: string) => textOf(await c.callTool({ name: 'tool.advertisement.explain', arguments: { toolId, endpoint } }));
      expect(await ask('internal:tool-orchestrator/tool.list', 'root')).toMatchObject({ outcome: 'advertised', advertisedName: 'tool.list', derivation: 'bare' });
      expect(await ask('internal:tool-orchestrator/tool.list', 'ns:admin/tools')).toMatchObject({ outcome: 'advertised', advertisedName: 'tool.list', derivation: 'canonical' });
      expect(await ask('internal:tool-orchestrator/bit.info', 'root')).toMatchObject({ outcome: 'advertised', advertisedName: 'tool-orchestrator.bit.info', derivation: 'qualified' });
      expect(await ask('internal:tool-orchestrator/bit.info', 'ns:fleet/tool-orchestrator')).toMatchObject({ outcome: 'advertised', advertisedName: 'tool-orchestrator.bit.info', derivation: 'qualified' });
      expect(await ask('internal:tool-orchestrator/tool.list', 'ns:scheduler')).toMatchObject({ outcome: 'omitted', reason: 'not-in-namespace' });
    });
  });

  // Sprint 381: the own rows live in their architecture.yaml namespaces (was /mcp/tool-orchestrator).
  describe('/mcp/fleet/tool-orchestrator and /mcp/admin', () => {
    beforeEach(() => startServer());

    it('advertise every own tool under its root name, with the row in _meta, and nothing else', async () => {
      const fleet = await list('/mcp/fleet/tool-orchestrator');
      const admin = await list('/mcp/admin');
      const bits = ownNames().filter((n) => n.startsWith('bit.'));
      const rest = ownNames().filter((n) => !n.startsWith('bit.'));
      expect(fleet.map((t) => t.name).sort()).toEqual(bits.map(advertised).sort());
      expect(admin.map((t) => t.name).sort()).toEqual(rest.map(advertised).sort());
      for (const name of ownNames()) {
        const t = [...fleet, ...admin].find((x) => x.name === advertised(name))!;
        expect(readRegistryMeta(t._meta)).toEqual({ toolId: ownToolRowId(name), derivation: namespaceDerivation(name) });
      }
    });

    it('a call to tool.list executes: it lists the registry', async () => {
      const c = await connect('/mcp/admin/tools');
      const res: any = await c.callTool({ name: 'tool.list', arguments: { source: ['internal'] } });
      expect(res.isError).toBeFalsy();
      const body = textOf(res);
      expect(body.count).toBe(ownNames().length);
      expect(body.tools.every((t: any) => t.id.startsWith('internal:tool-orchestrator/'))).toBe(true);
    });

    it('a call with arguments executes with them (tool.get returns the row asked for)', async () => {
      const c = await connect('/mcp/admin/tools');
      const res: any = await c.callTool({ name: 'tool.get', arguments: { toolId: 'mcp:scheduler/bit.info' } });
      expect(res.isError).toBeFalsy();
      expect(JSON.stringify(textOf(res))).toContain('mcp:scheduler/bit.info');
    });

    it('invalid arguments are refused with an error result, as on root (the handler does not run)', async () => {
      const c = await connect('/mcp/admin/tools');
      const res: any = await c.callTool({ name: 'tool.get', arguments: {} });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatchObject({ error: 'Invalid arguments', issues: [{ path: 'toolId' }] });
    });

    it('the REST endpoint reaches an own tool by its row ID, for a caller that names a registered model (same gateway path)', async () => {
      fake.seed('model_registry', 'rest-test-model', {
        id: 'rest-test-model', provider: 'test', displayName: 'Test', modelType: 'llm', roles: [], tier: 'system', trust: [],
        toolPolicy: { allowedTools: [], deniedTools: [] }, status: 'active',
      });
      const call = (headers: Record<string, string>) => fetch(`${base}/v1/tools/${encodeURIComponent(ownToolRowId('tool.list'))}`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test', ...headers }, body: JSON.stringify({ arguments: { source: ['internal'] } }),
      });

      const ok = await call({ 'x-model-id': 'rest-test-model' });
      expect(ok.status).toBe(200);
      expect(JSON.parse(((await ok.json()) as any).content[0].text).count).toBe(ownNames().length);

      // Without a registered model the gateway refuses, as for every other row.
      expect((await call({})).status).toBe(404);
    });

    it('a disabled own-tool row leaves the namespace endpoint and fails fast, while root still serves the own tool', async () => {
      await registry.updateTool('internal:tool-orchestrator/bit.info', { status: 'disabled' });
      await s.loadToolsFromRegistry();
      expect((await list('/mcp/fleet/tool-orchestrator')).map((t) => t.name)).not.toContain('tool-orchestrator.bit.info');
      expect((await list('/mcp')).map((t) => t.name)).toContain('tool-orchestrator.bit.info');
      expect(isServableTool(await row('internal:tool-orchestrator/bit.info'))).toBe(false);
    });
  });

  describe('fail-open and self-import', () => {
    it('when the sync fails, root still serves every own tool under the same name, without a registry key', async () => {
      await startServer({ sync: false });
      registry.queryTools = jest.fn().mockRejectedValue(new Error('registry is down'));
      await s.syncOwnToolRowsAtStartup();
      expect(log.warn).toHaveBeenCalledWith('tool_orchestrator.own_tool_rows.sync_failed', expect.objectContaining({ error: 'registry is down' }));
      s.toolCache = [];
      const tools = await list('/mcp');
      expect(tools.map((t) => t.name).sort()).toEqual(ownNames().map(advertised).sort());
      expect(tools.every((t) => readRegistryMeta(t._meta) === 'absent')).toBe(true);
    });

    it('isSelfImport still blocks the service\'s own name on discovery; the rows come only from the startup sync', async () => {
      await startServer();
      s.serviceName = 'tool-orchestrator';
      const connectServer = jest.fn();
      s.mcpClientManager = { connectServer };
      const before = JSON.stringify(await allRows());
      expect(s.isSelfImport('tool-orchestrator', 'registry-watcher')).toBe(true);
      expect(s.isSelfImport('scheduler', 'registry-watcher')).toBe(false);
      await s.handleRegistryServerActive({ name: 'tool-orchestrator', url: 'http://tool-orchestrator:3000/mcp' });
      expect(connectServer).not.toHaveBeenCalled();
      expect(JSON.stringify(await allRows())).toBe(before);
    });
  });
});
