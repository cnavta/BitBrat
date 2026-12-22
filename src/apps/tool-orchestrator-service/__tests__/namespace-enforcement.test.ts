/**
 * Sprint 384: a tool in unassigned/* is refused on every execution path (BL-002), and a namespace rewrite is announced
 * so connected clients list their tools again (BL-004).
 */
import type { Server } from 'http';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { ToolRegistry } from '../modules/registry/tool-registry';
import { ToolGateway } from '../modules/gateway/tool-gateway';
import { CompositionCompiler } from '../../../common/composition/compiler';
import { createCompositionRunner } from '../modules/gateway/composition-runner';
import { ModelRegistry } from '../modules/models/model-registry';
import { FakeDocumentStore } from '../modules/lifecycle/__fixtures__/fake-document-store';
import { TOOL_REGISTRY_COLLECTION } from '../modules/lifecycle/bit-lifecycle-coordinator';

const row = (id: string, canonicalName: string, namespaces: string[] | undefined, over: object = {}) => ({
  id, canonicalName, namespaces, description: id, source: 'internal', sourceMetadata: {}, status: 'active',
  inputSchema: { type: 'object', properties: {} },
  rbac: { userRoles: { required: [], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } },
  config: { timeoutMs: 1000, retryPolicy: { maxAttempts: 1, backoffMs: 0 } }, health: { status: 'healthy' },
  tags: [], relatedTools: [], importedAt: new Date(), lastUpdatedAt: new Date(), ...over,
});
const context = { userId: 'u', userRoles: ['admin'], sessionId: 's' } as any;

describe('namespace enforcement and announcements', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let fake: FakeDocumentStore;
  let gateway: ToolGateway;
  let ran: jest.Mock;
  const seed = (r: any) => fake.seed(TOOL_REGISTRY_COLLECTION, r.id, r);

  beforeEach(() => {
    const log: any = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    server = new ToolOrchestratorServer();
    s = server;
    s.getLogger = () => log;
    fake = new FakeDocumentStore();
    s.toolRegistry = new ToolRegistry(fake, log);
    const models = new ModelRegistry(fake, log);
    jest.spyOn(models, 'getModel').mockResolvedValue({ id: 'm', roles: [], tier: 'premium', trust: [], toolPolicy: { allowedTools: [], deniedTools: [] } } as any);
    gateway = new ToolGateway(s.toolRegistry, models, { defaultTimeoutMs: 1000, enableLogging: false }, undefined, log);
    s.toolGateway = gateway;
    s.toolEvents = { publishFieldChanges: jest.fn().mockResolvedValue(true), publishRegistered: jest.fn().mockResolvedValue(true) };
    s.configureToolNamespaces(s.toolRegistry);
    ran = jest.fn(async () => ({ content: [{ type: 'text', text: 'ran' }] }));
    for (const id of ['mapped', 'unmapped', 'both', 'legacy']) gateway.registerInternalTool(id, ran);
    seed(row('mapped', 'counter.increment', ['chat/counters']));
    seed(row('unmapped', 'obs-delete-scene', ['unassigned/obs-mcp']));
    seed(row('both', 'x.y', ['unassigned/x', 'chat/story'], { namespaceAssignment: 'manual' }));
    seed(row('legacy', 'z.y', undefined));
  });
  afterEach(() => server.close('test'));

  describe('unassigned tools (BL-002)', () => {
    it('ToolGateway.execute refuses one, even for an admin, and does not run it', async () => {
      await expect(gateway.execute('unmapped', {}, context)).rejects.toThrow(/^Access denied: unmapped is in unassigned\/obs-mcp .* toolNamespaces$/);
      expect(ran).not.toHaveBeenCalled();
      expect(await gateway.validateToolAccess('unmapped', 'u', undefined, ['admin'])).toMatchObject({ allowed: false, reason: 'unassigned_namespace' });
    });

    it.each(['mapped', 'both', 'legacy'])('a tool with a real namespace, or a row from before namespaces, still runs: %s', async (id) => {
      await expect(gateway.execute(id, {}, context)).resolves.toMatchObject({ content: [{ text: 'ran' }] });
    });

    it('POST /v1/tools/:tool answers 403 with the reason, and runs a mapped tool', async () => {
      s.setupRestApiEndpoint();
      const http = await new Promise<Server>((resolve) => { const h = s.app.listen(0, '127.0.0.1', () => resolve(h)); });
      try {
        const post = (id: string) => fetch(`http://127.0.0.1:${(http.address() as any).port}/v1/tools/${id}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer t', 'x-user-id': 'u', 'x-roles': 'admin', 'x-model-id': 'm' },
          body: '{}',
        });
        const refused = await post('unmapped');
        expect(refused.status).toBe(403);
        expect(JSON.parse(((await refused.json()) as any).content[0].text).error).toContain('unassigned/obs-mcp');
        expect(ran).not.toHaveBeenCalled();
        expect((await post('mapped')).status).toBe(200);
      } finally {
        await new Promise<void>((resolve) => http.close(() => resolve()));
      }
    });

    it('a composition cannot call one', async () => {
      const compile = (call: string) => new CompositionCompiler({ getTool: (id: string) => ({ id }) } as any, s.getLogger()).compile({
        apiVersion: 'mcp-compose/v1', kind: 'Composition', metadata: { name: 'c', description: 'c' },
        spec: { inputSchema: { type: 'object', properties: {} }, steps: [{ id: 'one', call }], return: {} },
      } as any);
      const run = (call: string) => createCompositionRunner({
        getCompiled: async () => compile(call),
        executeTool: (id, args, ctx) => gateway.execute(id, args, ctx),
        logger: s.getLogger(),
      })(row('c', 'c', ['chat/creative'], { source: 'composition' }) as any, {}, context);

      expect((await run('mapped')).isError).toBeFalsy();
      expect(ran).toHaveBeenCalledTimes(1);
      ran.mockClear();
      const result = await run('unmapped');
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('unassigned/obs-mcp');
      expect(ran).not.toHaveBeenCalled();
    });
  });

  describe('namespace rewrites (BL-004)', () => {
    const drifted = () => row('mcp:counter.get', 'counter.get', ['platform/utility'], { source: 'mcp', sourceMetadata: { mcpServer: { name: 'utility' } } });
    const event = [
      { id: 'mcp:counter.get', origin: 'utility' },
      [{ field: 'namespaces', oldValue: ['platform/utility'], newValue: ['chat/counters'] }],
      expect.objectContaining({ trigger: 'discovery' }),
    ];
    beforeEach(() => {
      for (const id of ['mapped', 'unmapped', 'both', 'legacy']) fake.delete(TOOL_REGISTRY_COLLECTION, id);
      seed(drifted());
    });

    it('startup announces each rewritten row, and only when told that the tools are served', async () => {
      s.namespaceSyncMode = 'apply';
      const announce = await s.syncToolNamespacesAtStartup();
      expect(s.toolEvents.publishFieldChanges).not.toHaveBeenCalled();
      announce();
      expect(s.toolEvents.publishFieldChanges.mock.calls).toEqual([event]);

      (await s.syncToolNamespacesAtStartup())(); // a restart: nothing changes, nothing is announced
      expect(s.toolEvents.publishFieldChanges).toHaveBeenCalledTimes(1);
    });

    it('report mode announces nothing', async () => {
      s.namespaceSyncMode = 'report';
      (await s.syncToolNamespacesAtStartup())();
      expect(s.toolEvents.publishFieldChanges).not.toHaveBeenCalled();
    });

    it('a rediscovered row is served with its new namespace before it is announced', async () => {
      s.namespaceSyncMode = 'apply';
      let served: any;
      s.toolEvents.publishFieldChanges.mockImplementation(async () => { served = s.toolCache.find((t: any) => t.id === 'mcp:counter.get')?.namespaces; return true; });
      await s.createToolRegistryAdapter().registerTool({ id: 'mcp:counter.get', name: 'counter.get', displayName: 'counter.get', description: '', source: 'mcp', origin: 'utility', inputSchema: {} });
      expect(s.toolEvents.publishFieldChanges.mock.calls).toEqual([event]);
      expect(served).toEqual(['chat/counters']);
    });
  });
});
