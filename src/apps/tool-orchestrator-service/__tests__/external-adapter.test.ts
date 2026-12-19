/**
 * tool-orchestrator registry adapter for external MCP servers (Sprint 72, BL-006): discovery of an
 * imported server writes D5 rows through upsertExternalToolRow, validates per tool (D6), never touches
 * another origin's rows, and leaves the Bit path unchanged. Real McpClientManager + BL-005 fixture.
 */
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { ToolRegistry } from '../modules/registry/tool-registry';
import { FakeDocumentStore } from '../modules/lifecycle/__fixtures__/fake-document-store';
import { TOOL_REGISTRY_COLLECTION } from '../modules/lifecycle/bit-lifecycle-coordinator';
import { McpClientManager } from '../../../common/mcp/client-manager';
import { startFixtureServer, type FixtureServer } from '../../../../tools/fixtures/external-mcp-server/server';

describe('tool-orchestrator external registry adapter (BL-006)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let store: FakeDocumentStore;
  let fixture: FixtureServer | undefined;

  beforeEach(() => {
    server = new ToolOrchestratorServer();
    s = server as any;
    store = new FakeDocumentStore();
    s.toolRegistry = new ToolRegistry(store as any, { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as any);
    s.toolEvents = { publishRegistered: jest.fn().mockResolvedValue(true), publishFieldChanges: jest.fn().mockResolvedValue(true) };
    s.toolGateway = { invalidateTools: jest.fn() };
  });

  afterEach(async () => {
    await fixture?.close();
    fixture = undefined;
    await server.close('test');
  });

  const rows = () => store.getAll(TOOL_REGISTRY_COLLECTION) as Promise<any[]>;

  it('discovery of an imported server writes external rows (filter, roles, provenance) and publishes registered', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined, invalidTool: true });
    const manager = new McpClientManager(s, s.createToolRegistryAdapter());
    manager.setExternalConnectGuard(async () => ({ ok: true }));
    const lastImport = { correlationId: 'req-1', at: '2026-12-04T15:00:00.000Z', requestedBy: { principal: 'u1', connectionUserId: 'brat-cli:x' } };
    await manager.connectServer({
      name: 'ext-fixture', kind: 'external', transport: 'sse', url: fixture.url,
      toolFilter: ['echo', 'add', 'invalid_schema'], requiredRoles: ['admin'], lastImport,
    });
    try {
      const written = await rows();
      expect(written.map((r) => r.id).sort()).toEqual(['mcp:ext-fixture/add', 'mcp:ext-fixture/echo']); // invalid schema skipped
      const echo = written.find((r) => r.id === 'mcp:ext-fixture/echo');
      expect(echo).toMatchObject({
        canonicalName: 'ext-fixture.echo', namespaces: ['external/ext-fixture'], source: 'mcp',
        sourceMetadata: { mcpServer: { name: 'ext-fixture' }, external: { remoteName: 'echo', importedVia: 'discovery', correlationId: 'req-1', requestedBy: lastImport.requestedBy } },
        rbac: { userRoles: { required: ['admin'] } },
        inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'Text to echo' } }, required: ['text'] },
      });
      expect(s.toolEvents.publishRegistered).toHaveBeenCalledTimes(2);
      expect(s.toolEvents.publishRegistered).toHaveBeenCalledWith(expect.objectContaining({ id: 'mcp:ext-fixture/echo' }), { trigger: 'discovery' });

      // A reconnect with the same tools changes nothing and publishes nothing new.
      s.toolEvents.publishRegistered.mockClear();
      await manager.connectServer({ name: 'ext-fixture', kind: 'external', transport: 'sse', url: fixture.url, toolFilter: ['echo', 'add'], requiredRoles: ['admin'], lastImport });
      expect((await rows()).length).toBe(2);
      expect(s.toolEvents.publishRegistered).not.toHaveBeenCalled();
      expect(s.toolEvents.publishFieldChanges).not.toHaveBeenCalled();
    } finally {
      await manager.shutdown();
    }
  });

  it('a changed role set on re-discovery updates the rows and publishes field changes', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined });
    const manager = new McpClientManager(s, s.createToolRegistryAdapter());
    manager.setExternalConnectGuard(async () => ({ ok: true }));
    const base = { name: 'ext-fixture', kind: 'external' as const, transport: 'sse' as const, url: fixture.url, toolFilter: ['echo'] };
    try {
      await manager.connectServer({ ...base, requiredRoles: [] });
      await manager.connectServer({ ...base, requiredRoles: ['mod'] });
      expect((await rows())[0].rbac.userRoles.required).toEqual(['mod']);
      expect(s.toolEvents.publishFieldChanges).toHaveBeenCalledWith(
        { id: 'mcp:ext-fixture/echo', origin: 'ext-fixture' },
        [{ field: 'rbac.userRoles.required', oldValue: [], newValue: ['mod'] }],
        expect.objectContaining({ trigger: 'discovery' }),
      );
      expect(s.toolGateway.invalidateTools).toHaveBeenCalledWith(['mcp:ext-fixture/echo']);
    } finally {
      await manager.shutdown();
    }
  });

  it('never overwrites a row of another origin and leaves it unchanged', async () => {
    const bitRow = { id: 'mcp:ext-fixture/echo', canonicalName: 'utility.echo', sourceMetadata: { mcpServer: { name: 'utility' } }, status: 'active', description: 'bit' };
    store.seed(TOOL_REGISTRY_COLLECTION, bitRow.id, bitRow);
    const before = JSON.stringify(store.peek(TOOL_REGISTRY_COLLECTION, bitRow.id));
    await s.createToolRegistryAdapter().registerTool({
      id: 'mcp:echo', source: 'mcp', displayName: 'echo', description: 'x', inputSchema: { type: 'object', properties: {} },
      originServer: 'ext-fixture', requiredRoles: [], external: { remoteName: 'echo' },
    });
    expect(JSON.stringify(store.peek(TOOL_REGISTRY_COLLECTION, bitRow.id))).toBe(before);
    expect(s.toolEvents.publishRegistered).not.toHaveBeenCalled();
  });

  it('leaves the Bit path unchanged (flat id, canonicalName from displayName, no external metadata)', async () => {
    await s.createToolRegistryAdapter().registerTool({
      id: 'mcp:get_current_time', source: 'mcp', displayName: 'get_current_time', description: 'time',
      inputSchema: { type: 'object' }, originServer: 'utility',
    });
    const row = store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:get_current_time');
    expect(row).toMatchObject({ canonicalName: 'get_current_time', sourceMetadata: { mcpServer: { name: 'utility' } } });
    expect(row.sourceMetadata.external).toBeUndefined();
    expect(s.toolEvents.publishRegistered).toHaveBeenCalledWith(expect.objectContaining({ id: 'mcp:get_current_time' }), { trigger: 'discovery' });
  });
});
