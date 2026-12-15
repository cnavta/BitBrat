/**
 * Sprint 75 (BL-011, technical-architecture.md 5.6): `tool.advertisement.explain` on a real MCP SDK client.
 * The advertised name it returns for root and for a namespace endpoint must equal the name a client sees on
 * that endpoint (matched through the registry identity of BL-010), because both come from one builder.
 */
import type { Server } from 'http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { readRegistryMeta } from '../../../common/mcp/registry-meta';

const mk = (id: string, canonicalName: string, namespaces: string[], extra: Record<string, unknown> = {}) => ({
  id, canonicalName, namespaces, status: 'active', source: 'mcp', description: id, inputSchema: { type: 'object', properties: {} }, ...extra,
});
const TOOLS = [
  mk('mcp:plain', 'plain.tool', []),
  mk('mcp:counter.get', 'counter.get', ['utility']),
  mk('long-abbreviated', 'c'.repeat(100), ['alpha-namespace-segment-one/beta-two', 'gamma-namespace-segment-three/delta-four', 'epsilon-namespace-seg-five/zeta']),
  mk('long-truncated', 'd'.repeat(125), ['alpha', 'beta']),
  mk('long-bare', 'e'.repeat(130), []),
  mk('mcp:off', 'off', ['utility'], { status: 'disabled' }),
];
const underPrefix = (ns: string, prefix: string) => ns === prefix || ns.startsWith(`${prefix}/`);

describe('tool.advertisement.explain over MCP (BL-011)', () => {
  let server: ToolOrchestratorServer;
  let http: Server;
  let base: string;
  const clients: Client[] = [];
  let registry: { getTool: jest.Mock; queryToolsByNamespacePrefix: jest.Mock; queryToolsByNamespaces: jest.Mock };

  beforeEach(async () => {
    delete process.env.MCP_AUTH_TOKEN;
    server = new ToolOrchestratorServer();
    const s: any = server;
    s.toolCache = TOOLS;
    // Only reads exist on this registry: a write by the explanation would throw and fail the test.
    registry = {
      getTool: jest.fn(async (id: string) => TOOLS.find((t) => t.id === id) ?? null),
      queryToolsByNamespacePrefix: jest.fn(async (prefixes: string[]) =>
        TOOLS.filter((t) => t.namespaces.some((ns) => prefixes.some((p) => underPrefix(ns, p))))),
      queryToolsByNamespaces: jest.fn(async () => []),
    };
    s.toolRegistry = registry;
    s.registerAdvertisementExplainTool();
    s.setupNamespaceMcpRoutes();
    http = await new Promise<Server>((resolve) => { const h = s.app.listen(0, '127.0.0.1', () => resolve(h)); });
    base = `http://127.0.0.1:${(http.address() as any).port}`;
  });

  afterEach(async () => {
    while (clients.length) await clients.pop()!.close().catch(() => undefined);
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await server.close('test');
  });

  const connect = async (path: string) => {
    const c = new Client({ name: 'bl011', version: '1.0.0' }, { capabilities: {} });
    clients.push(c);
    await c.connect(new StreamableHTTPClientTransport(new URL(`${base}${path}`)));
    return c;
  };
  const explain = async (toolId: string, endpoint: string) => {
    const root = await connect('/mcp');
    const res: any = await root.callTool({ name: 'tool.advertisement.explain', arguments: { toolId, endpoint } });
    return { isError: !!res.isError, body: JSON.parse(res.content[0].text) };
  };
  /** registry ID -> advertised name, as a client sees an endpoint (through the BL-010 identity). */
  const namesSeenOn = async (path: string) => {
    const tools = (await (await connect(path)).listTools()).tools;
    const byId = new Map<string, string>();
    for (const t of tools) {
      const meta = readRegistryMeta(t._meta);
      if (meta !== 'absent' && meta !== 'malformed') byId.set(meta.toolId, t.name);
    }
    return byId;
  };

  it('is advertised on root as an own tool', async () => {
    const tools = (await (await connect('/mcp')).listTools()).tools;
    expect(tools.map((t) => t.name)).toContain('tool.advertisement.explain');
  });

  it('explain: on root the advertised name equals the name a client sees', async () => {
    const seen = await namesSeenOn('/mcp');
    for (const id of ['mcp:plain', 'mcp:counter.get', 'long-abbreviated', 'long-truncated', 'long-bare']) {
      const { isError, body } = await explain(id, 'root');
      expect(isError).toBe(false);
      expect(body).toMatchObject({ toolId: id, endpoint: 'root', outcome: 'advertised' });
      expect(body.advertisedName).toBe(seen.get(id));
    }
    expect((await explain('mcp:off', 'root')).body).toMatchObject({ outcome: 'omitted', reason: 'status-not-servable', detail: { status: 'disabled' } });
    expect(seen.has('mcp:off')).toBe(false);
  });

  it('explain: on a namespace endpoint the advertised name equals the name a client sees', async () => {
    for (const [path, id] of [['utility', 'mcp:counter.get'], ['alpha', 'long-truncated'], ['alpha-namespace-segment-one/beta-two', 'long-abbreviated']] as const) {
      const seen = await namesSeenOn(`/mcp/${path}`);
      const { body } = await explain(id, `ns:${path}`);
      expect(body).toMatchObject({ outcome: 'advertised', toolId: id, endpoint: `ns:${path}` });
      expect(body.advertisedName).toBe(seen.get(id));
    }
  });

  it('explain: a tool outside the namespace is not-in-namespace, and a missing tool is not-found', async () => {
    expect((await explain('mcp:counter.get', 'ns:alpha')).body).toMatchObject({ outcome: 'omitted', reason: 'not-in-namespace', detail: { namespaces: ['utility'] } });
    expect((await explain('nope', 'root')).body).toMatchObject({ outcome: 'omitted', reason: 'not-found' });
  });

  it('explain: an invalid endpoint reference returns an error result, not an explanation', async () => {
    const { isError, body } = await explain('mcp:counter.get', 'http://evil.example');
    expect(isError).toBe(true);
    expect(body.error).toMatch(/Invalid endpoint reference/);
    expect(body.outcome).toBeUndefined();
  });

  it('explain: reads only (getTool and the namespace query), no registry write exists to be called', async () => {
    await explain('mcp:counter.get', 'ns:utility');
    expect(registry.getTool).toHaveBeenCalledWith('mcp:counter.get');
    expect(registry.queryToolsByNamespacePrefix).toHaveBeenCalledWith(['utility']);
  });
});
