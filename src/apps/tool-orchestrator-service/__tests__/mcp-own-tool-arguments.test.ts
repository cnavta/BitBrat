/**
 * Sprint 71 (BL-020, found on staging in BL-016): tool-orchestrator's own MCP tools must receive their
 * arguments.
 *
 * The getMcpServer() override registers own tools WITH their Zod inputSchema, so the MCP SDK calls the
 * callback as (args, ctx) (`createToolExecutor` in @modelcontextprotocol/server). The callback treated the
 * first parameter as the context (Sprint 65 HOTFIX-007, which is right only for the schema-less
 * aggregated tools) and read `args.mcpReq.params.arguments`, so every own tool ran with `{}`. On staging,
 * `tool.metrics` ignored `toolId` and answered in top-N mode.
 *
 * Aggregated registry tools (the path llm-bot uses) were registered without a schema; the SDK then calls the
 * callback with only the context, which carries no arguments, so every relayed call got `{}` (on staging:
 * generate_image "prompt ... received undefined").
 *
 * These tests go through the real SDK: a Client connected to the server over an in-memory transport.
 */
import { z } from 'zod';
import { Client, InMemoryTransport as ClientInMemoryTransport } from '@modelcontextprotocol/client';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';

describe('tool-orchestrator MCP: own tools receive their arguments (BL-020)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let client: Client;

  beforeEach(() => {
    server = new ToolOrchestratorServer();
    s = server as any;
    s.toolCache = [];
    s.toolRegistry = {
      queryToolsByNamespacePrefix: jest.fn().mockResolvedValue([]),
      queryToolsByNamespaces: jest.fn().mockResolvedValue([]),
    };
  });

  afterEach(async () => {
    await client?.close().catch(() => undefined);
    jest.restoreAllMocks();
    await server.close('test');
  });

  async function connect(mcpServer?: any): Promise<void> {
    const [clientTransport, serverTransport] = ClientInMemoryTransport.createLinkedPair();
    await (mcpServer ?? s.getMcpServer()).connect(serverTransport);
    client = new Client({ name: 'bl020-test', version: '1.0.0' }, { capabilities: {} });
    await client.connect(clientTransport);
  }

  const textOf = (res: any) => JSON.parse(res.content[0].text);

  it('passes the validated arguments and _meta context to an own tool', async () => {
    const handler = jest.fn(async (args: any, extra: any) => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ args, userId: extra?.userId, correlationId: extra?.correlationId }) }],
    }));
    server.registerTool('probe.echo', 'Echo', z.object({ x: z.string(), n: z.number().optional() }), handler);
    await connect();

    const res = await client.callTool({
      name: 'probe.echo',
      arguments: { x: 'hello', n: 3 },
      _meta: { userId: 'user-1', correlationId: 'corr-1' },
    });

    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toEqual({ args: { x: 'hello', n: 3 }, userId: 'user-1', correlationId: 'corr-1' });
  });

  it('rejects invalid arguments through the schema instead of running with {}', async () => {
    const handler = jest.fn(async () => ({ content: [{ type: 'text' as const, text: '{}' }] }));
    server.registerTool('probe.strict', 'Strict', z.object({ x: z.string() }), handler);
    await connect();

    const res = await client.callTool({ name: 'probe.strict', arguments: { x: 42 } });

    expect(res.isError).toBe(true);
    expect(handler).not.toHaveBeenCalled();
  });

  it('tool.metrics honours toolId (one tool, not the top-N listing)', async () => {
    const aggregate = { toolId: 'mcp:counter.list', current: { errorRate: 0.2 } };
    s.metricsTracker = {
      getAggregate: jest.fn().mockResolvedValue(aggregate),
      listAggregates: jest.fn().mockResolvedValue([]),
      stop: jest.fn(),
    };
    s.registerToolMetricsTool();
    await connect();

    const res = await client.callTool({ name: 'tool.metrics', arguments: { toolId: 'mcp:counter.list' } });

    expect(textOf(res)).toEqual({ mode: 'tool', toolId: 'mcp:counter.list', aggregate });
    expect(s.metricsTracker.getAggregate).toHaveBeenCalledWith('mcp:counter.list');
    expect(s.metricsTracker.listAggregates).not.toHaveBeenCalled();
  });

  const REGISTRY_TOOL = {
    id: 'mcp:counter.list', canonicalName: 'counter.list', namespaces: [], description: 'List counters',
    source: 'mcp', sourceMetadata: { mcpServer: { name: 'utility' } }, inputSchema: {}, status: 'active',
  };
  const ARGS = { scopeType: 'global', includeExpired: true, nested: { a: [1, 2] } };

  it('aggregated registry tools (llm-bot path) forward their arguments to ToolGateway unchanged', async () => {
    s.toolCache = [REGISTRY_TOOL];
    const execute = jest.fn().mockResolvedValue({ content: [{ type: 'text', text: '[]' }] });
    s.toolGateway = { execute };
    await connect();

    const res = await client.callTool({ name: 'counter.list', arguments: ARGS, _meta: { userId: 'user-2', modelId: 'gpt-x' } });

    expect(res.isError).toBeFalsy();
    expect(execute).toHaveBeenCalledWith('mcp:counter.list', ARGS, expect.objectContaining({ userId: 'user-2', modelId: 'gpt-x' }));
  });

  it('aggregated registry tools still advertise the same empty-properties input schema', async () => {
    s.toolCache = [REGISTRY_TOOL];
    await connect();

    const { tools } = await client.listTools();

    expect(tools.find((t) => t.name === 'counter.list')?.inputSchema).toEqual({ type: 'object', properties: {} });
  });

  it('namespace endpoints forward the arguments too', async () => {
    s.toolCache = [REGISTRY_TOOL];
    s.toolRegistry.queryToolsByNamespacePrefix.mockResolvedValue([REGISTRY_TOOL]);
    s.toolRegistry.queryToolsByNamespaces.mockResolvedValue([REGISTRY_TOOL]);
    const execute = jest.fn().mockResolvedValue({ content: [{ type: 'text', text: '[]' }] });
    s.toolGateway = { execute };
    await connect(await s.getMcpServerForNamespaces([], { includeSubnamespaces: false }));

    await client.callTool({ name: 'counter.list', arguments: ARGS, _meta: { userId: 'user-3' } });

    expect(execute).toHaveBeenCalledWith('mcp:counter.list', ARGS, expect.objectContaining({ userId: 'user-3' }));
  });
});
