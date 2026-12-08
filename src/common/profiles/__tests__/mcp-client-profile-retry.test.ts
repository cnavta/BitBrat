/**
 * Sprint 73 (BL-004, AC 5): with the real McpClientManager, a namespace endpoint that fails stays
 * configured and is retried by the manager's backoff, while the other namespace's tools are registered
 * and usable. The reconnect monitor is off under Jest, so the test watches the scheduled reconnect.
 */
import { McpClientProfile, McpClientCapability } from '../mcp-client-profile';
import { ToolRegistry } from '../../../services/llm-bot/tools/registry';
import { startFixtureServer, type FixtureServer } from '../../../../tools/fixtures/external-mcp-server/server';
import { McpObservability } from '../../mcp/observability';

// Tool calls write a fire-and-forget tool_usage audit record; no store exists in tests.
jest.spyOn(McpObservability as any, 'getToolUsageStore').mockReturnValue({ record: async () => undefined });

const ENV = {
  ENABLE_TOOL_ORCHESTRATOR: 'true',
  TOOL_ORCHESTRATOR_NAMESPACES: 'alpha,beta',
  MCP_GATEWAY_CONNECT_RETRIES: '1',
  MCP_RECONNECT_BASE_MS: '100',
  MCP_RECONNECT_JITTER: '0',
};

describe('McpClientProfile namespace retry (real manager)', () => {
  let fixture: FixtureServer;
  let mcp: McpClientCapability;
  const saved: Record<string, string | undefined> = {};
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), trace: jest.fn() };

  beforeEach(async () => {
    // Only /mcp/alpha exists; /mcp/beta answers 404.
    fixture = await startFixtureServer({ port: 0, path: '/mcp/alpha', log: () => undefined });
    for (const [k, v] of Object.entries({ ...ENV, TOOL_ORCHESTRATOR_URL: `http://127.0.0.1:${fixture.port}` })) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  });
  afterEach(async () => {
    await mcp?.shutdown();
    await fixture.close();
    for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  it('registers the healthy namespace and keeps retrying the failed one', async () => {
    const startup: Array<() => Promise<void>> = [];
    const bit: any = {
      serviceName: 'llm-bot',
      getLogger: () => logger,
      getConfig: () => undefined,
      onStartup: (fn: () => Promise<void>) => startup.push(fn),
      onShutdown: () => undefined,
    };
    const registry = new ToolRegistry();
    McpClientProfile({ createRegistry: () => registry }).install(bit);
    mcp = bit.mcpClient;
    const connectSpy = jest.spyOn(mcp.manager, 'connectServer');

    await Promise.all(startup.map((f) => f()));

    expect(Object.values(registry.getTools()).map((t) => t.id).sort()).toEqual(['mcp:add', 'mcp:echo', 'mcp:fail']);
    await expect(registry.getTool('mcp:echo')!.execute!({ text: 'ok' }, {} as any)).resolves.toBe('ok');
    expect(mcp.manager.getStats().getServerStats('tool-orchestrator:alpha')?.status).toBe('connected');
    // 'error' after a failed attempt, or 'connecting' if a scheduled retry is already running (timing).
    expect(['error', 'connecting']).toContain(mcp.manager.getStats().getServerStats('tool-orchestrator:beta')?.status);
    expect(logger.warn).toHaveBeenCalledWith('mcp.client_manager.reconnect_scheduled', expect.objectContaining({ name: 'tool-orchestrator:beta' }));

    const betaCalls = () => connectSpy.mock.calls.filter(([cfg]) => cfg.name === 'tool-orchestrator:beta').length;
    const before = betaCalls();
    await new Promise((r) => setTimeout(r, 400));
    expect(betaCalls()).toBeGreaterThan(before);
    expect(connectSpy.mock.calls.filter(([cfg]) => cfg.name === 'tool-orchestrator:alpha')).toHaveLength(1);
  });
});
