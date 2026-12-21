/**
 * Sprint 74 (BL-012, D8): a /mcp/<namespace> endpoint that serves more tools than
 * MCP_NAMESPACE_TOOL_COUNT_WARN logs a warning, at most once per namespace per interval, and
 * still serves every tool in the same order.
 *
 * A real SDK client talks HTTP to the ToolOrchestratorServer's own Express app; the registry is
 * a stub (the harness of mcp-namespace-endpoints.test.ts).
 */
import type { Server } from 'http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { Logger } from '../../../common/logging';

const WARNING = 'mcp_server.namespace_tool_count_above_threshold';
const SETTING = 'MCP_NAMESPACE_TOOL_COUNT_WARN';

/** n tools in one namespace. Stored in descending order, so a re-sort would show. */
const toolsIn = (namespace: string, n: number) => Array.from({ length: n }, (_, i) => n - 1 - i).map((i) => ({
  id: `mcp:${namespace}-${i}`,
  canonicalName: `tool_${i}`,
  namespaces: [namespace],
  status: 'active',
  description: `tool ${i}`,
  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
}));

const REGISTRY: Record<string, any[]> = {
  big: toolsIn('big', 101),
  large: toolsIn('large', 150),
  edge: toolsIn('edge', 100),
  small: toolsIn('small', 6),
};

describe('tool-orchestrator /mcp/<namespace>: tool-count warning (BL-012)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let http: Server;
  let base: string;
  let warn: jest.SpyInstance;
  const saved = { token: process.env.MCP_AUTH_TOKEN, setting: process.env[SETTING] };
  const clients: Client[] = [];

  const warnings = () => warn.mock.calls.filter(([msg]) => msg === WARNING).map(([, context]) => context);

  /** Starts the service routes; the setting is read here, as at startup. */
  const start = async (setting?: string) => {
    delete process.env.MCP_AUTH_TOKEN;
    if (setting === undefined) delete process.env[SETTING]; else process.env[SETTING] = setting;
    server = new ToolOrchestratorServer();
    s = server as any;
    warn = jest.spyOn(Logger.prototype, 'warn');
    s.toolCache = [];
    s.toolRegistry = {
      queryToolsByNamespacePrefix: jest.fn(async (prefixes: string[]) => prefixes.flatMap((p) => REGISTRY[p] ?? [])),
      queryToolsByNamespaces: jest.fn(async () => []),
    };
    s.toolGateway = { execute: jest.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })) };
    s.setupNamespaceMcpRoutes();
    http = await new Promise<Server>((resolve) => { const h = s.app.listen(0, '127.0.0.1', () => resolve(h)); });
    base = `http://127.0.0.1:${(http.address() as any).port}`;
  };

  afterEach(async () => {
    while (clients.length) await clients.pop()!.close().catch(() => undefined);
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await server.close('test');
    if (saved.token === undefined) delete process.env.MCP_AUTH_TOKEN; else process.env.MCP_AUTH_TOKEN = saved.token;
    if (saved.setting === undefined) delete process.env[SETTING]; else process.env[SETTING] = saved.setting;
    jest.restoreAllMocks();
  });

  /** tools/list through a new client connection: the names, in the order served. */
  const list = async (path: string): Promise<string[]> => {
    const client = new Client({ name: 'bl012-count-test', version: '1.0.0' }, { capabilities: {} });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}${path}`)));
    return (await client.listTools()).tools.map((t) => t.name);
  };

  // Sprint 381 (TA 5.1): advertised names are canonical names, without the namespace.
  const expectedNames = (namespace: string) => REGISTRY[namespace].map((t) => t.canonicalName);

  it('warns once for a namespace with 101 tools, with the count and the threshold, over many requests', async () => {
    await start();

    await list('/mcp/big');
    await list('/mcp/big');
    await list('/mcp/big');

    expect(warnings()).toEqual([expect.objectContaining({
      namespaces: ['big'], toolCount: 101, threshold: 100, setting: SETTING, repeatsAfterMs: 600_000,
    })]);
  });

  it('serves every tool in the registry order, with the warning and with it switched off', async () => {
    await start();
    const withWarning = await list('/mcp/big');
    expect(warnings()).toHaveLength(1);
    expect(withWarning).toEqual(expectedNames('big'));
    expect(withWarning).toHaveLength(101);
    expect(withWarning[0]).toBe('tool_100'); // not sorted

    // The same endpoint with the warning off serves the identical list.
    while (clients.length) await clients.pop()!.close().catch(() => undefined);
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await server.close('test');
    jest.restoreAllMocks();
    await start('0');
    expect(await list('/mcp/big')).toEqual(withWarning);
    expect(warnings()).toEqual([]);
  });

  it('logs nothing for a namespace at the threshold or below it', async () => {
    await start();
    expect(await list('/mcp/edge')).toHaveLength(100);
    expect(await list('/mcp/small')).toHaveLength(6);
    expect(warnings()).toEqual([]);
  });

  it('warns once per namespace', async () => {
    await start();
    await list('/mcp/big');
    await list('/mcp/large');
    await list('/mcp/big');
    await list('/mcp/large');

    expect(warnings().map((w) => [w.namespaces[0], w.toolCount])).toEqual([['big', 101], ['large', 150]]);
  });

  it('warns again after the interval', async () => {
    await start();
    let now = 1_000_000;
    (s.namespaceToolCountWarner as any).now = () => now;

    await list('/mcp/big');
    now += 599_999;
    await list('/mcp/big');
    expect(warnings()).toHaveLength(1);
    now += 1;
    await list('/mcp/big');
    expect(warnings()).toHaveLength(2);
  });

  it('uses a configured threshold', async () => {
    await start('5');
    await list('/mcp/small');
    expect(warnings()).toEqual([expect.objectContaining({ namespaces: ['small'], toolCount: 6, threshold: 5 })]);
  });

  it('falls back to 100 with one warning at startup for an invalid value', async () => {
    await start('lots');

    const invalid = warn.mock.calls.filter(([msg, context]) => msg === 'config.numeric_setting.invalid' && context?.setting === SETTING);
    expect(invalid).toHaveLength(1);
    expect(invalid[0][1]).toMatchObject({ value: 'lots', usingDefault: 100 });

    await list('/mcp/edge'); // 100: no warning with the default
    await list('/mcp/big'); // 101: warning with the default
    await list('/mcp/big');
    expect(warnings()).toEqual([expect.objectContaining({ toolCount: 101, threshold: 100 })]);
    // Still one: the setting is not read again per request.
    expect(warn.mock.calls.filter(([msg]) => msg === 'config.numeric_setting.invalid')).toHaveLength(1);
  });
});
