/**
 * Sprint 70 (BL-014): which registry tools tool-orchestrator offers to MCP clients.
 *
 * Before this, every row was served regardless of status, so deprecated self-import rows still
 * reached llm-bot. Hidden now: disabled tools and non-lifecycle deprecations. Tools deprecated
 * because their Bit stopped stay visible, because llm-bot lists tools only when it connects and
 * would otherwise keep a partial list after a deploy (seen on staging: 74 of 278).
 *
 * Sprint 71 (BL-004): `degraded` tools (Bit missed heartbeats) are served too, for the same reason.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { ToolRegistryDocument, ToolStatus, ToolLifecycleInfo } from '../modules/types';

function doc(name: string, status: ToolStatus, lifecycle?: ToolLifecycleInfo): ToolRegistryDocument {
  return {
    ...(lifecycle && { lifecycle }),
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

const TOOLS = [
  doc('kept.active', 'active'),
  doc('kept.bit_stopped', 'deprecated', { deprecatedBy: 'bit.stopped', instanceId: 'old' }),
  doc('kept.degraded', 'degraded', { degradedBy: 'heartbeat.timeout', instanceId: 'cur' }),
  doc('hidden.manual', 'deprecated'),
  doc('hidden.self_import', 'deprecated', { deprecatedBy: 'cleanup.self-import' }),
  doc('hidden.disabled', 'disabled'),
];
// Sprint 381 (TA 5.1): advertised names are canonical names; they no longer carry the namespace.
const SERVED = ['kept.active', 'kept.bit_stopped', 'kept.degraded'];

describe('tool-orchestrator MCP tool exposure by status (BL-014)', () => {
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

  const reflexTools = () => registered.filter((n) => n.startsWith('kept.') || n.startsWith('hidden.')).sort();

  it('getMcpServer (SSE clients such as llm-bot) serves active, degraded and Bit-stopped tools only', () => {
    s.getMcpServer();
    expect(reflexTools()).toEqual(SERVED);
  });

  // Changed in BL-009 (TA 5.1): the unreachable empty-namespace branch ('legacy /mcp') is removed; root /mcp is
  // getMcpServer(), covered by the first test.
  it('getMcpServerForNamespaces refuses an empty namespace list (root /mcp is getMcpServer)', async () => {
    await expect(s.getMcpServerForNamespaces([], { includeSubnamespaces: false })).rejects.toThrow(/at least one namespace/);
    expect(registered).toEqual([]);
  });

  it('namespace endpoints (prefix and exact) serve active, degraded and Bit-stopped tools only', async () => {
    await s.getMcpServerForNamespaces(['reflex'], { includeSubnamespaces: true });
    expect(reflexTools()).toEqual(SERVED);

    registered = [];
    await s.getMcpServerForNamespaces(['reflex'], { includeSubnamespaces: false });
    expect(reflexTools()).toEqual(SERVED);
  });

  it('keeps every row in the cache (tool.list and execution still see deprecated tools)', () => {
    s.getMcpServer();
    expect(s.getAllToolsFromRegistry()).toHaveLength(TOOLS.length);
  });
});
