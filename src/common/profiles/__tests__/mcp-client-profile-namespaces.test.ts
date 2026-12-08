/**
 * Sprint 73 (BL-006): real MCP SDK end to end. An Express app on an ephemeral port serves namespace
 * endpoints the way tool-orchestrator does (stateless createMcpHandler + toNodeHandler, a fresh
 * McpServer per request): /mcp/alpha and /mcp/beta share one tool and one resource, /mcp/empty has no
 * tools. McpClientProfile connects with TOOL_ORCHESTRATOR_NAMESPACES=alpha,beta,empty and a real
 * McpClientManager.
 */
import express from 'express';
import type { Server } from 'http';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { McpClientProfile, McpClientCapability } from '../mcp-client-profile';
import { ToolRegistry } from '../../../services/llm-bot/tools/registry';
import { McpObservability } from '../../mcp/observability';
import { registryToolInputSchema } from '../../../apps/tool-orchestrator-service/modules/registry/registry-tool-schema';

// Tool calls write a fire-and-forget tool_usage audit record; no store exists in tests.
jest.spyOn(McpObservability as any, 'getToolUsageStore').mockReturnValue({ record: async () => undefined });

type ToolSpec = { name: string; reply: string };
const ENDPOINTS: Record<string, { tools: ToolSpec[]; resources: string[] }> = {
  alpha: { tools: [{ name: 'alpha.only', reply: 'alpha' }, { name: 'shared.echo', reply: 'alpha' }], resources: ['bit://shared'] },
  beta: { tools: [{ name: 'beta.only', reply: 'beta' }, { name: 'shared.echo', reply: 'beta' }], resources: ['bit://shared'] },
  empty: { tools: [], resources: [] },
};

const ENV = {
  ENABLE_TOOL_ORCHESTRATOR: 'true',
  TOOL_ORCHESTRATOR_NAMESPACES: 'alpha,beta,empty',
  MCP_GATEWAY_CONNECT_RETRIES: '1',
};

describe('McpClientProfile with real namespace endpoints (MCP SDK)', () => {
  let http: Server;
  let mcp: McpClientCapability;
  let registry: ToolRegistry;
  const calls: Array<{ endpoint: string; tool: string; args: unknown }> = [];
  const saved: Record<string, string | undefined> = {};
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), trace: jest.fn() };

  const buildServer = (endpoint: string): McpServer => {
    const spec = ENDPOINTS[endpoint];
    const server = new McpServer(
      { name: `tool-orchestrator-${endpoint}`, version: '1.0.0' },
      { capabilities: { tools: spec.tools.length > 0 ? {} : undefined } },
    );
    for (const tool of spec.tools) {
      server.registerTool(tool.name, {
        description: `${tool.name} on ${endpoint}`,
        inputSchema: registryToolInputSchema({ type: 'object', properties: { text: { type: 'string' } } }) as any,
      }, async (args: any) => {
        calls.push({ endpoint, tool: tool.name, args });
        return { content: [{ type: 'text' as const, text: `${tool.reply}:${args?.text ?? ''}` }] };
      });
    }
    for (const uri of spec.resources) {
      server.registerResource('shared', uri, { description: 'shared resource' }, async () => ({
        contents: [{ uri, text: `resource from ${endpoint}` }],
      }));
    }
    return server;
  };

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.post('/mcp/:ns', (req, res) => {
      const ns = String(req.params.ns);
      if (!ENDPOINTS[ns]) { res.status(404).end(); return; }
      toNodeHandler(createMcpHandler(() => buildServer(ns)))(req, res, req.body);
    });
    http = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const port = (http.address() as any).port;
    for (const [k, v] of Object.entries({ ...ENV, TOOL_ORCHESTRATOR_URL: `http://127.0.0.1:${port}/mcp` })) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }

    const startup: Array<() => Promise<void>> = [];
    const bit: any = {
      serviceName: 'llm-bot',
      getLogger: () => logger,
      getConfig: () => undefined,
      onStartup: (fn: () => Promise<void>) => startup.push(fn),
      onShutdown: () => undefined,
    };
    registry = new ToolRegistry();
    McpClientProfile({ createRegistry: () => registry }).install(bit);
    mcp = bit.mcpClient;
    await Promise.all(startup.map((f) => f()));
  });

  afterAll(async () => {
    await mcp?.shutdown();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  const toolIds = () => Object.values(registry.getTools()).map((t) => t.id).sort();
  const status = (name: string) => mcp.manager.getStats().getServerStats(name)?.status;

  it('connects one server per namespace and registers exactly the union of their tools', () => {
    expect(mcp.providers).toEqual(['tool-orchestrator:alpha', 'tool-orchestrator:beta', 'tool-orchestrator:empty']);
    for (const ns of ['alpha', 'beta', 'empty']) expect(status(`tool-orchestrator:${ns}`)).toBe('connected');
    expect(toolIds()).toEqual(['mcp:alpha.only', 'mcp:beta.only', 'mcp:shared.echo']);
    expect(Object.keys(registry.getResources())).toEqual(['bit://shared']);
  });

  it('lists an empty namespace as zero tools (not -32601) and warns about it', () => {
    expect(mcp.manager.getServerToolIds('tool-orchestrator:empty')).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith('bit.mcp_client.namespace_no_tools', expect.objectContaining({ namespace: 'empty' }));
    expect(logger.info).toHaveBeenCalledWith('bit.mcp_client.namespaces_connected', {
      connected: ['alpha', 'beta', 'empty'], failed: [], totalTools: 3,
    });
  });

  it('calls each namespace tool through its own endpoint with its arguments', async () => {
    await expect(registry.getTool('mcp:alpha.only')!.execute!({ text: 'a' }, {} as any)).resolves.toBe('alpha:a');
    await expect(registry.getTool('mcp:beta.only')!.execute!({ text: 'b' }, {} as any)).resolves.toBe('beta:b');
    expect(calls.slice(-2)).toEqual([
      { endpoint: 'alpha', tool: 'alpha.only', args: { text: 'a' } },
      { endpoint: 'beta', tool: 'beta.only', args: { text: 'b' } },
    ]);
  });

  it('refreshes every namespace with a per-server result', async () => {
    const result = await mcp.refreshTools();
    expect(result).toMatchObject({ ok: true, total: 3, added: 0, removed: 0 });
    expect(Object.keys(result.servers ?? {}).sort()).toEqual(['tool-orchestrator:alpha', 'tool-orchestrator:beta', 'tool-orchestrator:empty']);
    expect(result.servers!['tool-orchestrator:empty']).toEqual({ ok: true, total: 0, added: 0, removed: 0 });
  });

  it('keeps the shared tool and resource after one namespace disconnects, served by the other', async () => {
    const owner = registry.getTool('mcp:shared.echo')!.originServer!;
    const other = owner === 'tool-orchestrator:alpha' ? 'tool-orchestrator:beta' : 'tool-orchestrator:alpha';
    await mcp.manager.disconnectServer(owner);

    expect(toolIds()).toContain('mcp:shared.echo');
    expect(registry.getTool('mcp:shared.echo')!.originServer).toBe(other);
    const otherNs = other.split(':')[1];
    await expect(registry.getTool('mcp:shared.echo')!.execute!({ text: 'x' }, {} as any)).resolves.toBe(`${otherNs}:x`);
    expect(calls[calls.length - 1]).toEqual({ endpoint: otherNs, tool: 'shared.echo', args: { text: 'x' } });

    const read: any = await registry.getResource('bit://shared')!.read!();
    expect(read.contents[0].text).toBe(`resource from ${otherNs}`);

    const ownerOnly = owner === 'tool-orchestrator:alpha' ? 'mcp:alpha.only' : 'mcp:beta.only';
    expect(toolIds()).not.toContain(ownerOnly);
  });
});
