/**
 * Sprint 75 (BL-010, technical-architecture.md section 5.2): every registry tool tool-orchestrator advertises
 * carries `_meta['bitbrat.ai/registry']` = { toolId, derivation }, on root and on namespace endpoints, so the
 * workbench never has to derive identity from a name. Own tools without a registry row carry none.
 * Read with a real MCP SDK client over HTTP.
 */
import type { Server } from 'http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { advertisedName } from '../modules/advertisement/advertisement-builder';
import { REGISTRY_META_KEY, readRegistryMeta } from '../../../common/mcp/registry-meta';

const mk = (id: string, canonicalName: string, namespaces: string[]) => ({
  id, canonicalName, namespaces, status: 'active', source: 'mcp', description: `description of ${id}`,
  inputSchema: { type: 'object', properties: {} },
});

const LONG_NS = ['alpha-namespace-segment-one/beta-two', 'gamma-namespace-segment-three/delta-four', 'epsilon-namespace-seg-five/zeta'];
const TOOLS = [
  mk('mcp:plain', 'plain.tool', []),                                  // namespaced, no namespace
  mk('mcp:counter.get', 'counter.get', ['utility']),                  // namespaced
  mk('long-abbreviated', 'c'.repeat(100), LONG_NS),                   // abbreviated
  mk('long-truncated', 'd'.repeat(125), ['alpha', 'beta']),           // truncated, with namespaces
  mk('long-bare', 'e'.repeat(130), []),                               // truncated, bare
];
const underPrefix = (ns: string, prefix: string) => ns === prefix || ns.startsWith(`${prefix}/`);

describe('registry identity on advertised tools (BL-010)', () => {
  let server: ToolOrchestratorServer;
  let http: Server;
  let base: string;
  const clients: Client[] = [];

  beforeEach(async () => {
    delete process.env.MCP_AUTH_TOKEN;
    server = new ToolOrchestratorServer();
    const s: any = server;
    s.toolCache = TOOLS;
    s.toolRegistry = {
      queryToolsByNamespacePrefix: jest.fn(async (prefixes: string[]) =>
        TOOLS.filter((t) => t.namespaces.some((ns) => prefixes.some((p) => underPrefix(ns, p))))),
      queryToolsByNamespaces: jest.fn(async () => []),
    };
    s.setupNamespaceMcpRoutes();
    http = await new Promise<Server>((resolve) => { const h = s.app.listen(0, '127.0.0.1', () => resolve(h)); });
    base = `http://127.0.0.1:${(http.address() as any).port}`;
  });

  afterEach(async () => {
    while (clients.length) await clients.pop()!.close().catch(() => undefined);
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await server.close('test');
  });

  const list = async (path: string) => {
    const c = new Client({ name: 'bl010', version: '1.0.0' }, { capabilities: {} });
    clients.push(c);
    await c.connect(new StreamableHTTPClientTransport(new URL(`${base}${path}`)));
    return (await c.listTools()).tools;
  };

  const expectedFor = (id: string) => {
    const tool = TOOLS.find((t) => t.id === id)!;
    const built = advertisedName(tool) as { name: string; derivation: string };
    return { name: built.name, meta: { toolId: id, derivation: built.derivation } };
  };

  it('root: every registry tool carries its registry ID and the builder\'s derivation', async () => {
    const tools = await list('/mcp');
    const seen = new Set<string>();
    for (const t of TOOLS) {
      const { name, meta } = expectedFor(t.id);
      const advertised = tools.find((x) => x.name === name);
      expect(advertised).toBeDefined();
      expect(readRegistryMeta(advertised!._meta)).toEqual(meta);
      seen.add(meta.derivation);
    }
    expect([...seen].sort()).toEqual(['abbreviated', 'namespaced', 'truncated']);
  });

  it('root: an own tool without a registry row carries no registry key', async () => {
    const tools = await list('/mcp');
    const own = tools.filter((t) => t.name.startsWith('bit.'));
    expect(own.length).toBeGreaterThan(0);
    for (const t of own) {
      expect(readRegistryMeta(t._meta)).toBe('absent');
      expect(t._meta === undefined || !(REGISTRY_META_KEY in (t._meta as object))).toBe(true);
    }
  });

  it('namespace endpoint: every registry tool carries its registry ID and the builder\'s derivation', async () => {
    const tools = await list('/mcp/utility');
    expect(tools).toHaveLength(1);
    expect(readRegistryMeta(tools[0]._meta)).toEqual({ toolId: 'mcp:counter.get', derivation: 'namespaced' });

    const longTools = await list('/mcp/alpha');
    const { name, meta } = expectedFor('long-truncated');
    expect(longTools.map((t) => t.name)).toEqual([name]);
    expect(readRegistryMeta(longTools[0]._meta)).toEqual(meta);
    expect(meta.derivation).toBe('truncated');

    const abbreviated = await list('/mcp/alpha-namespace-segment-one/beta-two');
    expect(readRegistryMeta(abbreviated[0]._meta)).toEqual(expectedFor('long-abbreviated').meta);
  });

  it('the same tool carries the same assertion on root and on its namespace endpoint', async () => {
    const root = (await list('/mcp')).find((t) => t.name === 'utility.counter.get');
    const ns = (await list('/mcp/utility')).find((t) => t.name === 'utility.counter.get');
    expect(readRegistryMeta(root!._meta)).toEqual(readRegistryMeta(ns!._meta));
  });
});
