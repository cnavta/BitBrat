/**
 * Sprint 384 (BL-001): composition.register and composition.delete keep the registry row in step with the stored
 * versions, make the change visible without a restart, and report a failed registry write.
 */
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { ToolRegistry } from '../modules/registry/tool-registry';
import { FakeDocumentStore } from '../modules/lifecycle/__fixtures__/fake-document-store';
import { TOOL_REGISTRY_COLLECTION } from '../modules/lifecycle/bit-lifecycle-coordinator';
import { createNamespaceResolver } from '../../../common/tool-namespaces/resolver';
import { CompositionRegistry } from '../../../common/composition/registry';

/** Keeps records as the Postgres store returns them: no compiled form. */
class RecordStore {
  records = new Map<string, any>();
  async put(_c: string, id: string, data: any) { const { compiled: _compiled, ...record } = data; this.records.set(id, record); }
  async get(_c: string, id: string) { return this.records.get(id) ?? null; }
  async delete(_c: string, id: string) { this.records.delete(id); }
  async query(_c: string, q: Record<string, unknown>) {
    return [...this.records.values()].filter((r) => Object.entries(q).every(([k, v]) => r[k] === v)).sort((a, b) => b.version - a.version);
  }
}

const definition = (description: string) => ({
  apiVersion: 'mcp-compose/v1', kind: 'Composition',
  metadata: { name: 'greet', description },
  spec: { inputSchema: { type: 'object', properties: {} }, steps: [{ id: 'one', call: 'test.echo' }], return: {} },
});

describe('composition admin tools (BL-001)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let fake: FakeDocumentStore;
  let records: RecordStore;
  let events: { publishRegistered: jest.Mock; publishFieldChanges: jest.Mock };
  const row = () => fake.get<any>(TOOL_REGISTRY_COLLECTION, 'greet');
  const register = (description: string) => s.handleCompositionRegister({ definition: definition(description) });
  const remove = (version: number) => s.handleCompositionDelete({ name: 'greet', version });
  const cached = () => s.toolCache.find((t: any) => t.id === 'greet')?.description;

  beforeEach(() => {
    const log: any = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    server = new ToolOrchestratorServer();
    s = server;
    fake = new FakeDocumentStore();
    records = new RecordStore();
    events = { publishRegistered: jest.fn().mockResolvedValue(true), publishFieldChanges: jest.fn().mockResolvedValue(true) };
    s.getLogger = () => log;
    s.toolRegistry = new ToolRegistry(fake, log);
    s.toolEvents = events;
    s.compositionsEnabled = true;
    s.compositionRegistry = new CompositionRegistry(records as any, { getTool: (id: string) => ({ id }) } as any, log);
  });

  afterEach(() => server.close('test'));

  it('register creates the tool, refreshes the served list and announces it', async () => {
    const result = await register('first');

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toMatchObject({ name: 'greet', version: 1 });
    expect(await row()).toMatchObject({ source: 'composition', status: 'active', description: 'first' });
    expect(cached()).toBe('first');
    expect(events.publishRegistered).toHaveBeenCalledWith(expect.objectContaining({ id: 'greet' }), { trigger: 'admin' });
  });

  it('says when calls will be refused because nothing maps the composition (BL-002)', async () => {
    const body = async () => JSON.parse((await register('first')).content[0].text);
    expect(await body()).toMatchObject({ namespaces: ['unassigned/composition'], warning: expect.stringContaining('composition:greet') });

    s.toolRegistry.setNamespaceResolver(createNamespaceResolver(
      { 'chat/creative': { kind: 'capability', description: 'd', tools: ['composition:greet'] } } as any, { services: [] },
    ));
    const mapped = await body();
    expect(mapped.namespaces).toEqual(['chat/creative']);
    expect(mapped).not.toHaveProperty('warning');
  });

  it('a new version updates the tool; registering old content again does not take it back', async () => {
    await register('first');
    await register('second');
    expect(cached()).toBe('second');
    expect(events.publishFieldChanges).toHaveBeenCalledWith(
      { id: 'greet' }, [{ field: 'description', oldValue: 'first', newValue: 'second' }], expect.objectContaining({ trigger: 'admin' }),
    );

    await register('first');
    expect(cached()).toBe('second');
  });

  it('deleting one version keeps the tool on the latest remaining one; deleting the last removes it', async () => {
    await register('first');
    await register('second');

    await remove(2);
    expect(await row()).toMatchObject({ description: 'first' });
    expect(cached()).toBe('first');

    await remove(1);
    expect(await row()).toBeNull();
    expect(cached()).toBeUndefined();
  });

  it('a failed registry write is reported, and the new version is not kept', async () => {
    await register('first');
    const write = jest.spyOn(s.toolRegistry, 'registerTool').mockRejectedValueOnce(new Error('name collision'));

    const result = await register('second');

    expect(write).toHaveBeenCalled();
    expect(result).toMatchObject({ isError: true, content: [{ text: 'Error: name collision' }] });
    expect([...records.records.values()].map((r) => r.version)).toEqual([1]);
  });

  it('drops the cached tool row on every change, so calls are checked against the current steps', async () => {
    const invalidateTools = jest.fn();
    s.toolGateway = { invalidateTools };

    await register('first');
    await register('second');
    expect(invalidateTools.mock.calls).toEqual([[['greet']], [['greet']]]);

    await remove(2);
    await remove(1);
    expect(invalidateTools).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['a canonical name', 'test.echo', 'mcp:test.echo'],
    ['a registry ID', 'mcp:test.echo', 'mcp:test.echo'],
    ['another composition, although an MCP tool has the same name', 'both', 'both'],
    ['an unknown tool', 'nope', 'nope'],
  ])('a step may use %s', async (_label, call, id) => {
    s.toolCache = [{ id: 'mcp:test.echo' }, { id: 'mcp:both' }, { id: 'both' }];
    const def = definition('steps');
    def.spec.steps = [{ id: 'one', call }];

    await s.registerCompositionTool({ ...def, metadata: { ...def.metadata, version: 1 } });

    expect((await row()).sourceMetadata.composition.toolIds).toEqual([id]);
    expect(s.stepToolId(call)).toBe(id);
  });

  it('keeps namespaces a person assigned', async () => {
    await register('first');
    await fake.set(TOOL_REGISTRY_COLLECTION, 'greet', { ...(await row()), namespaces: ['chat/story'], namespaceAssignment: 'manual' });

    await register('second');

    expect(await row()).toMatchObject({ description: 'second', namespaces: ['chat/story'], namespaceAssignment: 'manual' });
  });

  it('startup registers the latest version of each composition, and one failure does not stop the rest', async () => {
    await register('first');
    await register('second');
    await fake.delete(TOOL_REGISTRY_COLLECTION, 'greet');

    await s.loadCompositions();
    expect(await row()).toMatchObject({ description: 'second' });

    jest.spyOn(s.toolRegistry, 'registerTool').mockRejectedValueOnce(new Error('refused'));
    await expect(s.loadCompositions()).resolves.toBeUndefined();
  });
});
