/**
 * Sprint 75 (BL-007): characterisation of the names tool-orchestrator advertises.
 *
 * Pins what `tools/list` returns today, read by a real MCP SDK client over HTTP, on root `/mcp` and on a
 * namespace endpoint, for one fixture. BL-008 and BL-009 move name construction into one shared module;
 * these tests must pass before and after, except for the expectations marked CHANGES-IN-BL-009, which
 * the architecture (technical-architecture.md section 5.1) changes on purpose, and the root order, which
 * BL-027 changed (technical-architecture.md section 5.3; the two tests marked "Changed in BL-027").
 *
 * Also proves the registration order of the two `/mcp` routes: the base class answers `POST /mcp`
 * before the service's own handler in `setupNamespaceMcpRoutes()` (technical-architecture.md section 5.1,
 * VERIFY of BL-002).
 *
 * Sprint 381 (planning/sprint-381-td8yje/technical-architecture.md §5.1): names no longer depend on namespaces.
 * A functional tool is advertised by its canonical name (or its registry `advertisedName`), a `bit.*` tool as
 * `<origin service>.bit.*`, on root and on every namespace endpoint alike; only the 128-character guard shortens a name.
 */
import type { Server } from 'http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';

const mk = (id: string, canonicalName: string | undefined, namespaces: string[], extra: Record<string, unknown> = {}) => ({
  id,
  canonicalName,
  namespaces,
  status: 'active',
  source: 'mcp',
  sourceMetadata: { mcpServer: { name: 'utility' } },
  description: `description of ${id}`,
  inputSchema: { type: 'object', properties: {} },
  ...extra,
});

const FIVE = ['domain', 'domain/creative', 'domain/image', 'creative/image', 'ai/generation'];

/** Registry fixture. Order matters: it is the cache order on root and the query order on namespace endpoints. */
const FIXTURE = [
  mk('t-zero', 'plain.tool', []),
  mk('t-one', 'counter.get', ['utility']),
  mk('t-five', 'grockle', FIVE),
  mk('mcp:utility/bit.info', 'bit.info', ['fleet/utility']),
  mk('long-truncated', 'd'.repeat(129), ['alpha', 'beta']),
  mk('long-bare', 'e'.repeat(130), []),
  mk('dup-a', 'same.name', ['dup']),
  mk('dup-b', 'same.name', ['dup']),
  mk('no-canonical-name', undefined, ['utility']),
  mk('disabled-tool', 'off', ['utility'], { status: 'disabled' }),
];

const underPrefix = (ns: string, prefix: string) => ns === prefix || ns.startsWith(`${prefix}/`);

/** The bit.* control plane every Bit registers; tool-orchestrator advertises its own on root as tool-orchestrator.bit.*. */
const OWN_TOOLS = [
  'bit.info', 'bit.health', 'bit.readiness', 'bit.config.get', 'bit.config.describe', 'bit.flags.get',
  'bit.flags.set', 'bit.log.level', 'bit.drain', 'bit.shutdown', 'bit.restart',
].map((n) => `tool-orchestrator.${n}`);

interface Harness {
  s: any;
  http: Server;
  list: (path: string) => Promise<string[]>;
  call: (path: string, name: string) => Promise<any>;
  close: () => Promise<void>;
}

async function start(tools: any[]): Promise<Harness> {
  delete process.env.MCP_AUTH_TOKEN;
  const server = new ToolOrchestratorServer();
  const s: any = server;
  s.toolCache = tools;
  s.toolRegistry = {
    queryToolsByNamespacePrefix: jest.fn(async (prefixes: string[]) =>
      tools.filter((t) => t.namespaces.some((ns: string) => prefixes.some((p) => underPrefix(ns, p))))),
    queryToolsByNamespaces: jest.fn(async () => []),
  };
  s.toolGateway = {
    execute: jest.fn(async (toolId: string) => ({ content: [{ type: 'text', text: JSON.stringify({ toolId }) }] })),
  };
  s.setupNamespaceMcpRoutes();
  const http: Server = await new Promise((resolve) => { const h = s.app.listen(0, '127.0.0.1', () => resolve(h)); });
  const base = `http://127.0.0.1:${(http.address() as any).port}`;
  const clients: Client[] = [];
  const connect = async (path: string) => {
    const c = new Client({ name: 'bl007', version: '1.0.0' }, { capabilities: {} });
    clients.push(c);
    await c.connect(new StreamableHTTPClientTransport(new URL(`${base}${path}`)));
    return c;
  };
  return {
    s,
    http,
    list: async (path) => (await (await connect(path)).listTools()).tools.map((t) => t.name),
    call: async (path, name) => (await connect(path)).callTool({ name, arguments: {} }),
    close: async () => {
      while (clients.length) await clients.pop()!.close().catch(() => undefined);
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await server.close('test');
    },
  };
}

describe('characterisation of advertised names (BL-007)', () => {
  let h: Harness;
  const savedCap = process.env.MCP_MAX_TOOLS_LIST;

  afterEach(async () => {
    await h?.close();
    if (savedCap === undefined) delete process.env.MCP_MAX_TOOLS_LIST; else process.env.MCP_MAX_TOOLS_LIST = savedCap;
  });

  describe('root /mcp (getMcpServer)', () => {
    // Changed in BL-027 (TA 5.3): was "in cache order". Root lists each group ascending by tool ID: the domain tools
    // first, then the one platform (bit.*) tool. Changed in sprint 381 (TA 5.1): names no longer carry namespaces.
    it('advertises registry tools by canonical name (bit.* qualified with its service) in group and id order, then the own tools', async () => {
      h = await start(FIXTURE);
      const names = await h.list('/mcp');
      expect(names.slice(0, 7)).toEqual([
        'same.name',                         // dup-a: two tools, one name: first only
        `${'e'.repeat(120)}_1cgodf`,         // long-bare: over 128 characters: cut to 120, '_' + hash of the tool id
        `${'d'.repeat(120)}_gi3kq5`,         // long-truncated: namespaces make no difference: cut to 120, '_' + hash
        'grockle',                           // t-five: five namespaces, still the canonical name
        'counter.get',                       // t-one: one namespace
        'plain.tool',                        // t-zero: no namespace
        'utility.bit.info',                  // mcp:utility/bit.info: platform group last, qualified with its service
      ]);
      expect(names.slice(7)).toEqual(OWN_TOOLS);
      expect(names).toHaveLength(7 + OWN_TOOLS.length);
    });

    it('keeps the names within 128 characters', async () => {
      h = await start(FIXTURE);
      const names = await h.list('/mcp');
      expect(Math.max(...names.map((n) => n.length))).toBeLessThanOrEqual(128);
      expect(names).toContain(`${'d'.repeat(120)}_gi3kq5`);
    });

    it('serves the first of two tools that share a name', async () => {
      h = await start(FIXTURE);
      const res: any = await h.call('/mcp', 'same.name');
      expect(JSON.parse(res.content[0].text)).toEqual({ toolId: 'dup-a' });
    });

    it('does not advertise a tool without a canonical name or a disabled tool', async () => {
      h = await start(FIXTURE);
      const names = await h.list('/mcp');
      expect(names.join('|')).not.toMatch(/off|no-canonical/);
    });

    it('does not advertise an own tool when a registry tool already has its name', async () => {
      h = await start([mk('reg-bit-info', 'bit.info', [], { sourceMetadata: { mcpServer: { name: 'tool-orchestrator' } } }), ...FIXTURE]);
      const names = await h.list('/mcp');
      expect(names.filter((n) => n === 'tool-orchestrator.bit.info')).toHaveLength(1);
      const res: any = await h.call('/mcp', 'tool-orchestrator.bit.info');
      expect(JSON.parse(res.content[0].text)).toEqual({ toolId: 'reg-bit-info' });
    });

    it('does not advertise an own tool whose name equals the ID of a registry tool (current behaviour)', async () => {
      h = await start([mk('tool-orchestrator.bit.health', 'x.health', ['plat']), ...FIXTURE]);
      const names = await h.list('/mcp');
      expect(names).toContain('x.health');
      expect(names).not.toContain('tool-orchestrator.bit.health');
      expect(names).toContain('tool-orchestrator.bit.info');
    });

    // Changed in BL-009 (TA 5.1): was 'registers ... as it is'. Both endpoints now use the advertisement builder,
    // which omits a name with a character outside A-Z a-z 0-9 _ - . / with reason invalid-name.
    it('omits a registry tool whose name has a character outside A-Z a-z 0-9 _ - . / (invalid-name)', async () => {
      h = await start([mk('bad-space', 'bad name', ['utility']), ...FIXTURE]);
      const names = await h.list('/mcp');
      expect(names).not.toContain('bad name');
      expect(names).toContain('counter.get');
    });

    it('is served by the base class route: the service handler registered later is not reached', async () => {
      h = await start(FIXTURE);
      // Both routes exist, base first. A request is answered by the base route, which calls getMcpServer().
      const getMcpServer = jest.spyOn(h.s, 'getMcpServer');
      const getForNamespaces = jest.spyOn(h.s, 'getMcpServerForNamespaces');
      await h.list('/mcp');
      expect(getMcpServer).toHaveBeenCalled();
      expect(getForNamespaces).not.toHaveBeenCalled();
    });
  });

  describe('root order and cap (changed in BL-027: admin, domain, platform)', () => {
    it('lists admin tools, then domain tools, then platform tools, and cuts at MCP_MAX_TOOLS_LIST', async () => {
      process.env.MCP_MAX_TOOLS_LIST = '6';
      const cache = [
        mk('d1', 'dom.1', ['d']), mk('p1', 'bit.p1', ['plat']), mk('a1', 'tool.a', []), mk('d2', 'dom.2', ['d']),
        mk('p2', 'bit.p2', ['plat']), mk('a2', 'composition.b', []), mk('d3', 'dom.3', ['d']), mk('p3', 'bit.p3', ['plat']),
        mk('d4', 'dom.4', ['d']),
      ];
      h = await start(cache);
      const names = await h.list('/mcp');
      // 2 admin + 4 domain fill a cap of 6, so no platform tool is advertised; own tools are not counted.
      expect(names.slice(0, 6)).toEqual(['tool.a', 'composition.b', 'dom.1', 'dom.2', 'dom.3', 'dom.4']);
      expect(names.slice(6)).toEqual(OWN_TOOLS);
    });
  });

  describe('namespace endpoint /mcp/<namespace> (getMcpServerForNamespaces)', () => {
    it('advertises the same names as root (no namespace prefix), in query order', async () => {
      h = await start(FIXTURE);
      expect(await h.list('/mcp/utility')).toEqual(['counter.get']);
      expect(await h.list('/mcp/domain')).toEqual(['grockle']);
      expect(await h.list('/mcp/dup')).toEqual(['same.name']);
      expect(await h.list('/mcp/fleet/utility')).toEqual(['utility.bit.info']);
    });

    it('does not advertise the own tools, a tool without a canonical name, or a disabled tool', async () => {
      h = await start(FIXTURE);
      const names = await h.list('/mcp/utility');
      expect(names).toEqual(['counter.get']);
    });

    it('serves the first of two tools that share a name', async () => {
      h = await start(FIXTURE);
      const res: any = await h.call('/mcp/dup', 'same.name');
      expect(JSON.parse(res.content[0].text)).toEqual({ toolId: 'dup-a' });
    });

    // Changed in BL-009 (TA 5.1): was 'applies no 128-character rule'. Changed in sprint 381: no abbreviation step
    // (names carry no namespaces); a name over 128 characters is cut to 120 plus '_' and the hash of the tool ID.
    it('applies the 128-character rule, as root does (truncated with the ID hash)', async () => {
      h = await start(FIXTURE);
      const [name] = await h.list('/mcp/alpha');
      expect(name).toBe(`${'d'.repeat(120)}_gi3kq5`);
      expect(name.length).toBeLessThanOrEqual(128);
      expect(await h.list('/mcp/beta')).toEqual([name]); // its other namespace: the same name
    });

    // Changed in BL-009 (TA 5.1): was 'registers a name with an invalid character as it is'.
    it('omits a registry tool whose name has an invalid character (invalid-name)', async () => {
      h = await start([mk('bad-space', 'bad name', ['utility']), ...FIXTURE]);
      expect(await h.list('/mcp/utility')).toEqual(['counter.get']);
    });

    it('serves a sub-namespace by prefix, and an empty namespace as zero tools', async () => {
      h = await start(FIXTURE);
      expect(await h.list('/mcp/domain/creative')).toEqual(['grockle']);
      expect(await h.list('/mcp/nothing-here')).toEqual([]);
    });
  });
});
