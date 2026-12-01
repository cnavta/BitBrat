/**
 * Sprint 70 (BL-014): tool-orchestrator offers only ACTIVE registry tools to MCP clients.
 *
 * Before this, every row was served regardless of status, so a stopped Bit's deprecated tools
 * (and deprecated self-import rows on staging) still reached llm-bot.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { ToolRegistryDocument, ToolStatus } from '../modules/types';

function doc(name: string, status: ToolStatus): ToolRegistryDocument {
  return {
    id: `mcp:reflex/${name}`,
    canonicalName: name,
    namespaces: ['reflex'],
    description: `${name} (${status})`,
    source: 'mcp',
    sourceMetadata: { mcpServer: { name: 'reflex' } },
    inputSchema: {},
    rbac: {
      userRoles: { required: [], denied: [] },
      modelRoles: { required: [], denied: [] },
      modelTiers: { allowed: [], denied: [] },
    },
    config: { timeoutMs: 30000, retryPolicy: { maxAttempts: 3, backoffMs: 1000 } },
    health: { status: 'healthy' },
    status,
    tags: [],
    relatedTools: [],
    importedAt: new Date(),
    lastUpdatedAt: new Date(),
  } as ToolRegistryDocument;
}

const TOOLS = [doc('kept.one', 'active'), doc('stopped.bit', 'deprecated'), doc('turned.off', 'disabled'), doc('kept.two', 'active')];

describe('tool-orchestrator serves only active tools over MCP (BL-014)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let registered: string[];

  beforeEach(() => {
    server = new ToolOrchestratorServer();
    s = server as any;
    s.toolCache = TOOLS;
    s.toolRegistry = {
      queryToolsByNamespacePrefix: jest.fn().mockResolvedValue(TOOLS),
      queryToolsByNamespaces: jest.fn().mockResolvedValue(TOOLS),
    };
    registered = [];
    jest.spyOn(McpServer.prototype, 'registerTool').mockImplementation(function (this: any, name: string) {
      registered.push(name);
      return {} as any;
    } as any);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await server.close('test');
  });

  const reflexTools = () => registered.filter((n) => n.startsWith('reflex.')).sort();

  it('getMcpServer (SSE clients such as llm-bot) omits deprecated and disabled tools', () => {
    s.getMcpServer();
    expect(reflexTools()).toEqual(['reflex.kept.one', 'reflex.kept.two']);
  });

  it('legacy /mcp (no namespace) omits deprecated and disabled tools', async () => {
    await s.getMcpServerForNamespaces([], { includeSubnamespaces: false });
    expect(reflexTools()).toEqual(['reflex.kept.one', 'reflex.kept.two']);
  });

  it('namespace endpoints (prefix and exact) omit deprecated and disabled tools', async () => {
    await s.getMcpServerForNamespaces(['reflex'], { includeSubnamespaces: true });
    expect(reflexTools()).toEqual(['reflex.kept.one', 'reflex.kept.two']);

    registered = [];
    await s.getMcpServerForNamespaces(['reflex'], { includeSubnamespaces: false });
    expect(reflexTools()).toEqual(['reflex.kept.one', 'reflex.kept.two']);
  });

  it('keeps every row in the cache (tool.list and execution still see deprecated tools)', () => {
    s.getMcpServer();
    expect(s.getAllToolsFromRegistry()).toHaveLength(TOOLS.length);
  });
});
