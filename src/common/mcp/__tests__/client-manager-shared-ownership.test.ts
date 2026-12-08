/**
 * Sprint 73 (BL-003, D8): when several connected servers serve the same tool, resource or prompt,
 * dropping it on behalf of one server (disconnect, refresh, re-discovery) keeps it registered and
 * re-points it at a remaining owner. It leaves the registry only when no server serves it.
 *
 * Tools use two real fixture MCP servers over HTTP (both serve echo/add/fail and tool_1; only B serves
 * tool_2), so execute really goes through the owner's client. Resources and prompts use stub clients,
 * since the fixture serves neither.
 */
import { McpClientManager } from '../client-manager';
import { McpBridge } from '../bridge';
import { ToolRegistry } from '../../../services/llm-bot/tools/registry';
import { startFixtureServer, type FixtureServer } from '../../../../tools/fixtures/external-mcp-server/server';
import { McpObservability } from '../observability';


// Tool calls write a fire-and-forget tool_usage audit record; no store exists in tests.
jest.spyOn(McpObservability as any, 'getToolUsageStore').mockReturnValue({ record: async () => undefined });

const logger: any = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), trace: jest.fn() };

describe('McpClientManager shared ownership (tools over HTTP)', () => {
  let fixtureA: FixtureServer;
  let fixtureB: FixtureServer;
  let manager: McpClientManager;
  let registry: ToolRegistry;

  beforeEach(async () => {
    fixtureA = await startFixtureServer({ port: 0, extraTools: 1, log: () => undefined });
    fixtureB = await startFixtureServer({ port: 0, extraTools: 2, log: () => undefined });
    registry = new ToolRegistry();
    manager = new McpClientManager({ getLogger: () => logger } as any, registry);
    registry.registerTool({ id: 'internal:get_current_time', source: 'internal', inputSchema: {} as any, displayName: 'get_current_time' } as any);
    await manager.connectServer({ name: 'a', transport: 'sse', url: fixtureA.url });
    await manager.connectServer({ name: 'b', transport: 'sse', url: fixtureB.url });
  });
  afterEach(async () => {
    await manager.shutdown();
    await fixtureA.close();
    await fixtureB.close();
  });

  const ids = () => Object.values(registry.getTools()).map((t: any) => t.id).sort();
  const echo = (text: string) => registry.getTool('mcp:echo')!.execute!({ text }, {} as any);
  const dropFromListing = (server: string, names: string[]) => {
    const client: any = manager.getClient(server);
    const real = client.listTools.bind(client);
    client.listTools = async (...args: any[]) => {
      const r = await real(...args);
      return { ...r, tools: r.tools.filter((t: any) => !names.includes(t.name)) };
    };
  };

  it('registers the union of both servers, with the last connected server owning shared ids', () => {
    expect(ids()).toEqual(['internal:get_current_time', 'mcp:add', 'mcp:echo', 'mcp:fail', 'mcp:tool_1', 'mcp:tool_2']);
    expect(registry.getTool('mcp:echo')!.originServer).toBe('b');
  });

  it('keeps a shared tool when its current owner disconnects, and executes it through the remaining server', async () => {
    await manager.disconnectServer('b');
    expect(ids()).toEqual(['internal:get_current_time', 'mcp:add', 'mcp:echo', 'mcp:fail', 'mcp:tool_1']);
    expect(registry.getTool('mcp:echo')!.originServer).toBe('a');
    await expect(echo('hi')).resolves.toBe('hi');
    expect(fixtureA.calls).toEqual([{ tool: 'echo', argKeys: ['text'] }]);
    expect(fixtureB.calls).toEqual([]);
  });

  it('keeps a shared tool when the other owner disconnects', async () => {
    await manager.disconnectServer('a');
    expect(ids()).toContain('mcp:echo');
    await expect(echo('still here')).resolves.toBe('still here');
    expect(fixtureB.calls).toEqual([{ tool: 'echo', argKeys: ['text'] }]);
  });

  it('removes a tool once no server serves it', async () => {
    await manager.disconnectServer('b');
    await manager.disconnectServer('a');
    expect(ids()).toEqual(['internal:get_current_time']);
  });

  it('keeps a tool a refresh dropped while another server still lists it, re-pointed at that server', async () => {
    dropFromListing('b', ['echo']);
    await expect(manager.refreshTools('b')).resolves.toEqual({ ok: true, total: 4, added: 0, removed: 1 });
    expect(ids()).toContain('mcp:echo');
    expect(registry.getTool('mcp:echo')!.originServer).toBe('a');
    await expect(echo('x')).resolves.toBe('x');
    expect(fixtureA.calls.map((c) => c.tool)).toEqual(['echo']);

    dropFromListing('a', ['echo']);
    await manager.refreshTools('a');
    expect(ids()).not.toContain('mcp:echo');
  });

  it('removes a tool a refresh dropped when only that server served it', async () => {
    dropFromListing('b', ['tool_2']);
    await manager.refreshTools('b');
    expect(ids()).not.toContain('mcp:tool_2');
  });

  it('uses the re-discovered list (list_changed path) when deciding ownership', async () => {
    dropFromListing('b', ['echo']);
    await (manager as any).discoverTools('b');
    await manager.disconnectServer('a');
    expect(ids()).not.toContain('mcp:echo');
    expect(ids()).toContain('mcp:add');
  });

  it('keeps shared tools executable across a restart of one server inside connectServer', async () => {
    // A changed header changes the connection signature, so connectServer disconnects and reconnects 'b'.
    await manager.connectServer({ name: 'b', transport: 'sse', url: fixtureB.url, env: { 'x-test': 'restart' } });
    expect(ids()).toEqual(['internal:get_current_time', 'mcp:add', 'mcp:echo', 'mcp:fail', 'mcp:tool_1', 'mcp:tool_2']);
    await manager.disconnectServer('a');
    await expect(echo('after restart')).resolves.toBe('after restart');
    expect(fixtureB.calls.map((c) => c.tool)).toEqual(['echo']);
  });
});

describe('McpClientManager shared ownership (resources and prompts)', () => {
  const stubClient = (label: string) => ({
    listResources: jest.fn(async () => ({ resources: [{ uri: 'bit://shared', name: 'shared' }, { uri: `bit://${label}`, name: label }] })),
    readResource: jest.fn(async () => ({ contents: [{ uri: 'bit://shared', text: `from ${label}` }] })),
    listPrompts: jest.fn(async () => ({ prompts: [{ name: 'shared_prompt' }, { name: `${label}_prompt` }] })),
    getPrompt: jest.fn(async () => ({ messages: [{ role: 'user', content: { type: 'text', text: `from ${label}` } }] })),
    close: jest.fn(async () => undefined),
  });

  let manager: McpClientManager;
  let registry: ToolRegistry;
  let clients: Record<string, ReturnType<typeof stubClient>>;

  beforeEach(async () => {
    registry = new ToolRegistry();
    manager = new McpClientManager({ getLogger: () => logger } as any, registry);
    clients = { a: stubClient('a'), b: stubClient('b') };
    for (const name of ['a', 'b']) {
      (manager as any).clients.set(name, clients[name]);
      (manager as any).bridges.set(name, new McpBridge(clients[name] as any, name));
      await manager.discoverResources(name);
      await manager.discoverPrompts(name);
    }
  });
  afterEach(async () => { await manager.shutdown(); });

  const uris = () => Object.keys(registry.getResources()).sort();
  const promptIds = () => Object.keys(registry.getPrompts()).sort();

  it('keeps a shared resource and prompt when one server disconnects, served by the remaining server', async () => {
    await manager.disconnectServer('b');
    expect(uris()).toEqual(['bit://a', 'bit://shared']);
    expect(promptIds()).toEqual(['mcp:a_prompt', 'mcp:shared_prompt']);

    await registry.getResource('bit://shared')!.read!();
    await registry.getPrompt('mcp:shared_prompt')!.get!({});
    expect(clients.a.readResource).toHaveBeenCalledTimes(1);
    expect(clients.a.getPrompt).toHaveBeenCalledTimes(1);
    expect(clients.b.readResource).not.toHaveBeenCalled();
    expect(clients.b.getPrompt).not.toHaveBeenCalled();
  });

  it('removes shared resources and prompts once no server serves them', async () => {
    await manager.disconnectServer('b');
    await manager.disconnectServer('a');
    expect(uris()).toEqual([]);
    expect(promptIds()).toEqual([]);
  });
});

describe('McpClientManager.refreshTools on a server without tools capability (BL-005, D9)', () => {
  it('treats -32601 as a successful listing of zero tools and drops that server\'s tools', async () => {
    const registry = new ToolRegistry();
    const manager = new McpClientManager({ getLogger: () => logger } as any, registry);
    const client: any = {
      listTools: jest.fn(async () => ({ tools: [{ name: 'only', inputSchema: { type: 'object' } }] })),
      close: jest.fn(async () => undefined),
    };
    (manager as any).clients.set('ns', client);
    (manager as any).bridges.set('ns', new McpBridge(client, 'ns'));
    await manager.discoverTools('ns');
    expect(registry.getTool('mcp:only')).toBeDefined();

    client.listTools = jest.fn(async () => { throw Object.assign(new Error('Method not found'), { code: -32601 }); });
    await expect(manager.refreshTools('ns')).resolves.toEqual({ ok: true, total: 0, added: 0, removed: 1 });
    expect(registry.getTool('mcp:only')).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith('mcp.client_manager.refresh_no_tools_capability', { server: 'ns' });
    await manager.shutdown();
  });
});
