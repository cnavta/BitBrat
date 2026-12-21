/**
 * Sprint 73 (BL-012, D10): tool-orchestrator's /mcp/<namespace> endpoints serve MCP over Streamable HTTP
 * and check MCP_AUTH_TOKEN like /mcp.
 *
 * Until Sprint 73 the namespace route called a handler that did not exist (handleMcpSseRequest), so every
 * request answered 500 "MCP request handler not available" (seen on staging), and it had no auth.
 *
 * A real SDK client talks HTTP to the ToolOrchestratorServer's own Express app; the registry and the tool
 * gateway are stubs.
 */
import type { Server } from 'http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';

const TOOLS = [
  { id: 'mcp:platform-health', canonicalName: 'bit.health', namespaces: ['platform/admin', 'platform'], status: 'active', sourceMetadata: { mcpServer: { name: 'utility' } } },
  { id: 'mcp:image', canonicalName: 'generate_image', namespaces: ['domain/creative'], status: 'active', sourceMetadata: { mcpServer: { name: 'image-gen-mcp' } } },
  { id: 'mcp:disabled', canonicalName: 'off', namespaces: ['platform'], status: 'disabled', sourceMetadata: { mcpServer: { name: 'utility' } } },
].map((t) => ({ ...t, source: 'mcp', description: t.canonicalName, inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } } }));
// Sprint 381 (TA 5.1): names never carry namespaces; bit.* is qualified with its origin service.
const HEALTH = 'utility.bit.health';

/** Segment prefix match, like the store's array-prefix-match. */
const underPrefix = (ns: string, prefix: string) => ns === prefix || ns.startsWith(`${prefix}/`);

describe('tool-orchestrator /mcp/<namespace> endpoints (BL-012)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let http: Server;
  let base: string;
  const savedToken = process.env.MCP_AUTH_TOKEN;
  const clients: Client[] = [];

  beforeEach(async () => {
    delete process.env.MCP_AUTH_TOKEN;
    server = new ToolOrchestratorServer();
    s = server as any;
    s.toolCache = [];
    s.toolRegistry = {
      queryToolsByNamespacePrefix: jest.fn(async (prefixes: string[]) =>
        TOOLS.filter((t) => t.namespaces.some((ns) => prefixes.some((p) => underPrefix(ns, p))))),
      queryToolsByNamespaces: jest.fn(async () => []),
    };
    s.toolGateway = {
      execute: jest.fn(async (toolId: string, args: any) => ({ content: [{ type: 'text', text: JSON.stringify({ toolId, args }) }] })),
    };
    s.setupNamespaceMcpRoutes();
    http = await new Promise<Server>((resolve) => { const h = s.app.listen(0, '127.0.0.1', () => resolve(h)); });
    base = `http://127.0.0.1:${(http.address() as any).port}`;
  });

  afterEach(async () => {
    while (clients.length) await clients.pop()!.close().catch(() => undefined);
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await server.close('test');
    if (savedToken === undefined) delete process.env.MCP_AUTH_TOKEN; else process.env.MCP_AUTH_TOKEN = savedToken;
    jest.restoreAllMocks();
  });

  const connect = async (path: string, headers: Record<string, string> = {}): Promise<Client> => {
    const client = new Client({ name: 'bl012-test', version: '1.0.0' }, { capabilities: {} });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}${path}`), { requestInit: { headers } }));
    return client;
  };

  const post = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '0' } } }),
    });

  it('completes initialize, tools/list and tools/call with arguments on /mcp/<namespace>', async () => {
    const client = await connect('/mcp/platform');
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([HEALTH]);

    const res: any = await client.callTool({ name: HEALTH, arguments: { prompt: 'hi' } });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0].text)).toEqual({ toolId: 'mcp:platform-health', args: { prompt: 'hi' } });
    expect(s.toolGateway.execute).toHaveBeenCalledWith('mcp:platform-health', { prompt: 'hi' }, expect.anything());
  });

  describe('argument keys in the log (Sprint 74 BL-010)', () => {
    const EVENT = 'mcp_server.tool_execution_via_namespace_endpoint';
    const namespaceCallLogs = (spy: jest.SpyInstance) =>
      spy.mock.calls.filter(([msg]) => msg === EVENT).map(([, context]) => context as Record<string, unknown>);

    it('logs the names of the arguments of a call, and none of their values', async () => {
      const debug = jest.spyOn(s.getLogger(), 'debug');
      const client = await connect('/mcp/platform');

      await client.callTool({ name: HEALTH, arguments: { prompt: 'a-secret-looking-value-91c2' } });

      const logged = namespaceCallLogs(debug);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ toolId: 'mcp:platform-health', hasArgs: true, toolArgsKeys: ['prompt'] });
      expect(JSON.stringify(logged[0])).not.toContain('a-secret-looking-value-91c2');
    });

    it('logs an empty key list for a call without arguments, and keeps hasArgs', async () => {
      const debug = jest.spyOn(s.getLogger(), 'debug');
      const client = await connect('/mcp/platform');

      await client.callTool({ name: HEALTH, arguments: {} });

      const logged = namespaceCallLogs(debug);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ toolId: 'mcp:platform-health', hasArgs: false, toolArgsKeys: [] });
    });

    it('logs the correlationId of the request with the argument names (Sprint 74 BL-011)', async () => {
      const debug = jest.spyOn(s.getLogger(), 'debug');
      const client = await connect('/mcp/platform');

      await client.callTool({
        name: HEALTH,
        arguments: { prompt: 'hi' },
        _meta: { correlationId: 'corr-bl011' },
      } as any);

      const logged = namespaceCallLogs(debug);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ correlationId: 'corr-bl011', toolArgsKeys: ['prompt'] });
    });
  });

  it('serves only tools under the namespace prefix, including sub-namespaces', async () => {
    const names = async (path: string) => (await (await connect(path)).listTools()).tools.map((t) => t.name).sort();
    expect(await names('/mcp/domain')).toEqual(['generate_image']);
    expect(await names('/mcp/domain/creative')).toEqual(['generate_image']);
    expect(await names('/mcp/platform/admin')).toEqual([HEALTH]);
    expect(s.toolRegistry.queryToolsByNamespacePrefix).toHaveBeenCalledWith(['platform/admin']);
  });

  it('lists an empty namespace as zero tools', async () => {
    const client = await connect('/mcp/nothing-here');
    await expect(client.listTools()).resolves.toEqual(expect.objectContaining({ tools: [] }));
  });

  it('still answers 400 for an invalid namespace path', async () => {
    const res = await post('/mcp/Bad_NS');
    expect(res.status).toBe(400);
  });

  it('answers 405 to GET (no server-to-client stream), as the stateless /mcp handler does', async () => {
    const res = await fetch(`${base}/mcp/platform`, { headers: { accept: 'text/event-stream' } });
    expect(res.status).toBe(405);
  });

  describe('with MCP_AUTH_TOKEN set', () => {
    beforeEach(() => { process.env.MCP_AUTH_TOKEN = 'secret-token'; });

    it('answers 401 without the token or with a wrong one, before any registry query', async () => {
      expect((await post('/mcp/platform')).status).toBe(401);
      expect((await post('/mcp/platform', { authorization: 'Bearer wrong' })).status).toBe(401);
      expect((await post('/mcp/Bad_NS')).status).toBe(401);
      expect(s.toolRegistry.queryToolsByNamespacePrefix).not.toHaveBeenCalled();
    });

    it.each([
      ['Authorization: Bearer', { authorization: 'Bearer secret-token' }, ''],
      ['x-mcp-token', { 'x-mcp-token': 'secret-token' }, ''],
      ['?token=', {}, '?token=secret-token'],
    ])('accepts the token via %s', async (_label, headers, query) => {
      const client = await connect(`/mcp/platform${query}`, headers as Record<string, string>);
      expect((await client.listTools()).tools).toHaveLength(1);
    });

    it('applies the same check on root /mcp (base class route, unchanged)', async () => {
      expect((await post('/mcp')).status).toBe(401);
      const ok = await post('/mcp', { authorization: 'Bearer secret-token' });
      expect(ok.status).toBe(200);
    });
  });
});
