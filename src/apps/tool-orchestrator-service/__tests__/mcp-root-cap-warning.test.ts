/**
 * Sprint 75 (BL-027, technical-architecture.md 5.3): root `/mcp` serves admin tools, then domain tools, then platform
 * tools, up to MCP_MAX_TOOLS_LIST. When the cap leaves tools out it logs `mcp_server.root_cap_applied` at warn level,
 * at most once per interval (the list is built on every request), and still serves the same list.
 *
 * A real SDK client talks HTTP to the ToolOrchestratorServer's own Express app; the registry cache is a fixture.
 */
import type { Server } from 'http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { Logger } from '../../../common/logging';

const EVENT = 'mcp_server.root_cap_applied';
const SETTING = 'MCP_MAX_TOOLS_LIST';

const mk = (id: string, canonicalName: string, namespaces: string[], origin = 'utility') => ({
  id, canonicalName, namespaces, status: 'active', source: 'mcp', sourceMetadata: { mcpServer: { name: origin } },
  description: id, inputSchema: { type: 'object', properties: {} },
});

/** A registry shaped like staging: 204 platform tools and 55 domain tools, stored platform first (the old cache order). */
const stagingShaped = () => [
  // Sprint 381 (TA 5.1): a bit.* tool is advertised as <origin service>.bit.*; each one has its own origin here.
  ...Array.from({ length: 204 }, (_, i) => mk(`internal:bit/${String(i).padStart(3, '0')}`, `bit.tool${i}`, [`fleet/bit${i}`], `bit${i}`)),
  ...Array.from({ length: 55 }, (_, i) => mk(`mcp:domain-${String(i).padStart(2, '0')}`, `work${i}`, ['domain'])),
];

describe('tool-orchestrator root /mcp: order, cap and the cap warning (BL-027)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let http: Server;
  let base: string;
  let warn: jest.SpyInstance;
  const clients: Client[] = [];
  const saved = { token: process.env.MCP_AUTH_TOKEN, cap: process.env[SETTING] };

  const warnings = () => warn.mock.calls.filter(([msg]) => msg === EVENT).map(([, context]) => context);

  const start = async (tools: unknown[], cap?: string) => {
    delete process.env.MCP_AUTH_TOKEN;
    if (cap === undefined) delete process.env[SETTING]; else process.env[SETTING] = cap;
    server = new ToolOrchestratorServer();
    s = server as any;
    warn = jest.spyOn(Logger.prototype, 'warn');
    s.toolCache = tools;
    s.toolRegistry = { queryToolsByNamespacePrefix: jest.fn(async () => []), queryToolsByNamespaces: jest.fn(async () => []) };
    s.toolGateway = { execute: jest.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })) };
    s.setupNamespaceMcpRoutes();
    http = await new Promise<Server>((resolve) => { const h = s.app.listen(0, '127.0.0.1', () => resolve(h)); });
    base = `http://127.0.0.1:${(http.address() as any).port}`;
  };

  const list = async (): Promise<string[]> => {
    const client = new Client({ name: 'bl027', version: '1.0.0' }, { capabilities: {} });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    return (await client.listTools()).tools.map((t) => t.name);
  };

  afterEach(async () => {
    while (clients.length) await clients.pop()!.close().catch(() => undefined);
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await server.close('test');
    if (saved.token === undefined) delete process.env.MCP_AUTH_TOKEN; else process.env.MCP_AUTH_TOKEN = saved.token;
    if (saved.cap === undefined) delete process.env[SETTING]; else process.env[SETTING] = saved.cap;
    jest.restoreAllMocks();
  });

  it('with a registry shaped like staging and the default cap, advertises all 55 domain tools and leaves 59 platform tools out', async () => {
    await start(stagingShaped());
    const names = await list();

    const domain = names.filter((n) => n.startsWith('work'));
    const platform = names.filter((n) => /^bit\d+\.bit\.tool/.test(n));
    expect(domain).toHaveLength(55);
    expect(platform).toHaveLength(145);
    // The platform tools that stay are the first 145 by id (000 to 144), not the first 145 in cache order of the others.
    expect(platform).toEqual(Array.from({ length: 145 }, (_, i) => `bit${i}.bit.tool${i}`));
    // 200 registry tools, then this service's own tools, which are outside the cap.
    expect(names.slice(0, 200)).toEqual([...domain, ...platform]);
    expect(names.slice(200)).toEqual(expect.arrayContaining(['tool-orchestrator.bit.info', 'tool-orchestrator.bit.health']));
  });

  it('warns once, with servable, advertised, omitted, omittedByGroup and cap, over many requests', async () => {
    await start(stagingShaped());
    await list();
    await list();
    await list();

    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatchObject({
      servable: 259, advertised: 200, omitted: 59, omittedByGroup: { admin: 0, domain: 0, platform: 59 }, cap: 200,
      setting: SETTING, repeatsAfterMs: 600_000,
    });
  });

  it('warns again only after ten minutes', async () => {
    await start(stagingShaped());
    let now = 5_000_000;
    s.rootCapWarner.now = () => now;

    await list();
    now += 599_999;
    await list();
    expect(warnings()).toHaveLength(1);
    now += 1;
    await list();
    expect(warnings()).toHaveLength(2);
  });

  it('does not warn when everything fits under the cap', async () => {
    await start(stagingShaped().slice(0, 100));
    expect((await list()).length).toBeGreaterThan(100);
    expect(warnings()).toEqual([]);
  });

  it('does not warn when the cap is exactly the number of servable tools', async () => {
    await start(stagingShaped(), '259');
    await list();
    expect(warnings()).toEqual([]);
    await server.close('test');
    await new Promise<void>((resolve) => http.close(() => resolve()));
    jest.restoreAllMocks();
    await start(stagingShaped(), '258');
    await list();
    expect(warnings()).toEqual([expect.objectContaining({ servable: 259, advertised: 258, omitted: 1, omittedByGroup: { admin: 0, domain: 0, platform: 1 } })]);
  });

  it('counts an admin tool the cap cuts in the admin group', async () => {
    await start([mk('a1', 'tool.a', []), mk('a2', 'model.b', []), mk('d1', 'x.1', ['d']), mk('p1', 'bit.p', ['p'])], '1');
    const names = await list();
    expect(names.slice(0, 1)).toEqual(['tool.a']);
    expect(warnings()).toEqual([expect.objectContaining({ servable: 4, advertised: 1, omitted: 3, omittedByGroup: { admin: 1, domain: 1, platform: 1 }, cap: 1 })]);
  });

  it('serves the same list with the warning and after it (the warning changes nothing)', async () => {
    await start(stagingShaped());
    const first = await list();
    const second = await list();
    expect(warnings()).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it('with an unusable MCP_MAX_TOOLS_LIST advertises no registry tool, only its own, and says so', async () => {
    await start(stagingShaped(), 'lots');
    const names = await list();
    expect(names.some((n) => n.startsWith('work'))).toBe(false);
    expect(names.some((n) => /^bit\d/.test(n))).toBe(false);
    expect(names).toEqual(expect.arrayContaining(['tool-orchestrator.bit.info']));
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatchObject({ servable: 259, advertised: 0, omitted: 259 });
    expect(Number.isNaN(warnings()[0].cap)).toBe(true);
  });

  it('the base value 200 applies when the setting is absent', async () => {
    await start(stagingShaped());
    await list();
    expect(warnings()[0].cap).toBe(200);
  });
});
