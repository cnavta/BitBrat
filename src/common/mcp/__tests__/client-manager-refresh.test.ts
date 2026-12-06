/**
 * McpClientManager.refreshTools (Sprint 72, BL-013): a re-list adds new tools, drops tools the server
 * no longer lists, keeps everything on failure, and never touches tools of other origins. Uses the
 * BL-005 fixture over HTTP and llm-bot's in-memory ToolRegistry.
 */
import { McpClientManager } from '../client-manager';
import { ToolRegistry } from '../../../services/llm-bot/tools/registry';
import { startFixtureServer, type FixtureServer } from '../../../../tools/fixtures/external-mcp-server/server';

const logger: any = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), trace: jest.fn() };

describe('McpClientManager.refreshTools', () => {
  let fixture: FixtureServer;
  let manager: McpClientManager;
  let registry: ToolRegistry;

  beforeEach(async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined });
    registry = new ToolRegistry();
    manager = new McpClientManager({ getLogger: () => logger } as any, registry);
    registry.registerTool({ id: 'internal:get_current_time', source: 'internal', inputSchema: {} as any, displayName: 'get_current_time' } as any);
    await manager.connectServer({ name: 'tool-orchestrator', transport: 'sse', url: fixture.url });
  });
  afterEach(async () => {
    await manager.shutdown();
    await fixture.close();
  });

  const ids = () => Object.values(registry.getTools()).map((t: any) => t.id).sort();

  it('adds tools that appeared since connect, so the next request sees them', async () => {
    expect(ids()).toEqual(['internal:get_current_time', 'mcp:add', 'mcp:echo', 'mcp:fail']);
    const client: any = manager.getClient('tool-orchestrator');
    const real = client.listTools.bind(client);
    client.listTools = async () => {
      const r = await real();
      return { ...r, tools: [...r.tools, { name: 'external.ext-fixture.echo', description: 'imported', inputSchema: { type: 'object', properties: {} } }] };
    };
    await expect(manager.refreshTools('tool-orchestrator')).resolves.toEqual({ ok: true, total: 4, added: 1, removed: 0 });
    expect(ids()).toContain('mcp:external.ext-fixture.echo');
  });

  it('drops tools the server no longer lists, and only those', async () => {
    const client: any = manager.getClient('tool-orchestrator');
    const real = client.listTools.bind(client);
    client.listTools = async () => {
      const r = await real();
      return { ...r, tools: r.tools.filter((t: any) => t.name !== 'fail') };
    };
    await expect(manager.refreshTools('tool-orchestrator')).resolves.toEqual({ ok: true, total: 2, added: 0, removed: 1 });
    expect(ids()).toEqual(['internal:get_current_time', 'mcp:add', 'mcp:echo']);
  });

  it('keeps the previous list when listing fails', async () => {
    const before = ids();
    const client: any = manager.getClient('tool-orchestrator');
    client.listTools = async () => { throw new Error('tools/list timed out'); };
    await expect(manager.refreshTools('tool-orchestrator')).resolves.toEqual({ ok: false, error: 'tools/list timed out' });
    expect(ids()).toEqual(before);
    expect(logger.warn).toHaveBeenCalledWith('mcp.client_manager.refresh_failed', expect.objectContaining({ server: 'tool-orchestrator' }));
  });

  it('reports a server that is not connected', async () => {
    await expect(manager.refreshTools('nope')).resolves.toEqual({ ok: false, error: 'nope is not connected' });
  });
});
