/**
 * Sprint 75 (BL-028) and sprint 381 (BL-007): every writer of a registry row's `namespaces` leaves them valid.
 * Sprint 381: registerTool, importFromMcp, importFromBit and registerComposition take a new row's namespaces from the
 * architecture.yaml toolNamespaces resolver (whatever the writer passed; origins are normalised, so "Tavily Web
 * Search" gives tavily-web-search); updateTool still normalises what it is given and refuses a list with nothing usable.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ToolRegistry } from './tool-registry';
import { IDocumentStore } from '../../../../common/persistence/interfaces';
import { NAMESPACE_PATTERN } from '../../../../common/mcp/namespace-endpoints';
import { ToolNamespacesSchema } from '../../../../common/tool-namespaces/contract';
import { createNamespaceResolver } from '../../../../common/tool-namespaces/resolver';
import type { ToolRegistryDocument } from '../types';
import type { BitBratTool } from './interfaces';
import { EXTERNAL_TOOL_NAMESPACE, externalToolIdentity } from '../import/import-policy';

class MemoryStore implements IDocumentStore {
  readonly data = new Map<string, Map<string, any>>();
  readonly sets: Array<{ collection: string; id: string; data: any; merge?: boolean }> = [];
  async get<T = any>(collection: string, id: string): Promise<T | null> {
    return (this.data.get(collection)?.get(id) as T) ?? null;
  }
  async set<T = any>(collection: string, id: string, data: T, merge?: boolean): Promise<void> {
    this.sets.push({ collection, id, data, merge });
    if (!this.data.has(collection)) this.data.set(collection, new Map());
    const coll = this.data.get(collection)!;
    coll.set(id, merge && coll.has(id) ? { ...coll.get(id), ...data } : data);
  }
  async delete(collection: string, id: string): Promise<void> {
    this.data.get(collection)?.delete(id);
  }
  async query<T = any>(collection: string): Promise<T[]> {
    return Array.from(this.data.get(collection)?.values() ?? []) as T[];
  }
  async getAll<T = any>(collection: string): Promise<T[]> {
    return Array.from(this.data.get(collection)?.values() ?? []) as T[];
  }
  watch(): () => void {
    return () => undefined;
  }
  async batch(): Promise<void> {}
  async health() {
    return { healthy: true, latency: 1 };
  }
}

const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as any;

const row = (id: string, canonicalName: string, namespaces?: string[], server = 'utility'): ToolRegistryDocument =>
  ({
    id,
    canonicalName,
    description: 'test',
    source: 'mcp',
    sourceMetadata: { mcpServer: { name: server } },
    inputSchema: { type: 'object' },
    rbac: { userRoles: { required: [], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } },
    config: { timeoutMs: 30000, retryPolicy: { maxAttempts: 3, backoffMs: 1000 } },
    health: { status: 'healthy' },
    status: 'active',
    tags: [],
    relatedTools: [],
    ...(namespaces !== undefined && { namespaces }),
    importedAt: new Date(),
    lastUpdatedAt: new Date(),
  }) as ToolRegistryDocument;

const flush = () => new Promise<void>((resolveFlush) => setImmediate(() => setImmediate(resolveFlush)));

const resolver = createNamespaceResolver(
  ToolNamespacesSchema.parse({
    'chat/bidding': { kind: 'capability', description: 'd', tools: ['utility:bid.*'] },
    'data/state': { kind: 'capability', description: 'd', tools: ['state-engine:state.*'] },
    'chat/memory': { kind: 'view', description: 'd', tools: ['state-engine:state.get'] },
    'research/web': { kind: 'capability', description: 'd', tools: [{ match: 'tavily-web-search:tavily-search', as: 'web.search' }] },
  }),
  { services: ['utility', 'state-engine', 'tool-gateway'] },
);

describe('ToolRegistry: namespaces come from the resolver and are always valid (BL-028, BL-007)', () => {
  let store: MemoryStore;
  let registry: ToolRegistry;

  beforeEach(() => {
    jest.clearAllMocks();
    store = new MemoryStore();
    registry = new ToolRegistry(store, logger);
    registry.setNamespaceResolver(resolver);
  });

  describe('registerTool', () => {
    it('ignores the namespaces the writer passed and stores the resolver\'s (capability, then views)', async () => {
      await registry.registerTool(row('mcp:state.get', 'state.get', ['Platform/Admin', '!!!'], 'state-engine'));
      expect((await registry.getTool('mcp:state.get'))?.namespaces).toEqual(['data/state', 'chat/memory']);
    });

    it('normalises the origin: "Tavily Web Search" is matched as tavily-web-search and gets its as: name', async () => {
      await registry.registerTool(row('mcp:tavily-search', 'tavily-search', ['Tavily Web Search'], 'Tavily Web Search'));
      expect(await registry.getTool('mcp:tavily-search')).toMatchObject({ namespaces: ['research/web'], advertisedName: 'web.search' });
    });

    it('an unmapped tool of an unknown MCP server is held in external/<server>, normalised', async () => {
      await registry.registerTool(row('mcp:x', 'x.y', undefined, 'My Server'));
      expect((await registry.getTool('mcp:x'))?.namespaces).toEqual(['external/my-server']);
    });

    it('an unmapped platform tool fails closed to unassigned/<service> and warns', async () => {
      await registry.registerTool(row('mcp:counter.get', 'counter.get', ['chat/counters']));
      expect((await registry.getTool('mcp:counter.get'))?.namespaces).toEqual(['unassigned/utility']);
      expect(logger.warn).toHaveBeenCalledWith('tool_registry.namespace_unassigned', expect.objectContaining({ toolId: 'mcp:counter.get' }));
    });

    it('a manually assigned row keeps its namespaces (normalised)', async () => {
      await registry.registerTool({ ...row('t1', 'bid.create', ['Mine/Own']), namespaceAssignment: 'manual' });
      expect((await registry.getTool('t1'))?.namespaces).toEqual(['mine/own']);
    });

    it('refuses a manually assigned list with nothing usable and stores nothing', async () => {
      await expect(registry.registerTool({ ...row('t1', 'bid.create', ['!!!']), namespaceAssignment: 'manual' })).rejects.toThrow('no usable namespace');
      expect(await registry.getTool('t1')).toBeNull();
      expect(store.sets).toEqual([]);
    });

    it('Sprint 381 (BL-008): registering writes no namespace-table row; the table is rebuilt from the mapping', async () => {
      await registry.registerTool(row('mcp:bid.create', 'bid.create'));
      await flush();
      expect(await store.get('platform_tool_namespaces', 'chat/bidding')).toBeNull();
    });

    it('stores valid namespaces for every kind of tool, also without a resolver (fail closed)', async () => {
      const bare = new ToolRegistry(new MemoryStore(), logger);
      const names = ['bit.config.get', 'bit.health', 'tool.list', 'model.list', 'composition.run', 'story.begin', 'counter.get', 'generate_image', 'plain'];
      for (const reg of [registry, bare]) {
        for (const [i, name] of names.entries()) {
          await reg.registerTool({ ...row(`auto-${i}`, name, undefined, i % 3 === 0 ? 'Tavily Web Search' : 'utility'), source: i % 2 === 0 ? 'internal' : 'mcp' });
          const namespaces = (await reg.getTool(`auto-${i}`))?.namespaces ?? [];
          expect(namespaces.length).toBeGreaterThan(0);
          for (const ns of namespaces) expect(NAMESPACE_PATTERN.test(ns)).toBe(true);
        }
      }
    });
  });

  describe('updateTool', () => {
    beforeEach(async () => {
      await registry.registerTool(row('t1', 'bid.create'));
    });

    it('normalises the namespaces of an update', async () => {
      await registry.updateTool('t1', { namespaces: ['Tavily Web Search', 'Other  Name/Sub Part'] });
      expect((await registry.getTool('t1'))?.namespaces).toEqual(['tavily-web-search', 'other-name/sub-part']);
    });

    it('warns once with the tool, the namespaces before and after, when it changed them', async () => {
      logger.warn.mockClear();
      await registry.updateTool('t1', { namespaces: ['Tavily Web Search'] });
      expect(logger.warn.mock.calls.filter(([msg]: [string]) => msg === 'tool_registry.namespaces_normalized')).toEqual([
        ['tool_registry.namespaces_normalized', { toolId: 't1', before: ['Tavily Web Search'], after: ['tavily-web-search'] }],
      ]);
    });

    it('accepts an empty list and stores it', async () => {
      await registry.updateTool('t1', { namespaces: [] });
      expect((await registry.getTool('t1'))?.namespaces).toEqual([]);
    });

    it.each([[['!!!']], [['']], [['///', '  ']], [['日本語']]])('refuses %j (nothing usable) and leaves the row alone', async (namespaces) => {
      await expect(registry.updateTool('t1', { namespaces })).rejects.toThrow('no usable namespace');
      expect((await registry.getTool('t1'))?.namespaces).toEqual(['chat/bidding']);
    });

    it('does not touch the namespaces of an update that has none', async () => {
      store.sets.length = 0;
      await registry.updateTool('t1', { description: 'changed' });
      expect(store.sets).toHaveLength(1);
      expect(Object.keys(store.sets[0].data)).not.toContain('namespaces');
      expect((await registry.getTool('t1'))?.namespaces).toEqual(['chat/bidding']);
    });
  });

  describe('importFromBit (used by scripts/import-tools-from-gateway.ts; new rows take the resolver\'s namespaces)', () => {
    const bitTool = (id: string, originServer?: string, source: BitBratTool['source'] = 'mcp'): BitBratTool => ({
      id,
      source,
      description: 'd',
      inputSchema: { type: 'object' },
      ...(originServer !== undefined && { originServer }),
    });

    it('resolves new rows by their origin server (normalised)', async () => {
      const ids = await registry.importFromBit('tool-gateway', [bitTool('mcp:tavily-search', 'Tavily Web Search'), bitTool('mcp:other_tool', 'My Server/Part')]);
      expect(ids).toHaveLength(2);
      expect(await registry.getTool('mcp.tavily-search')).toMatchObject({ namespaces: ['research/web'], advertisedName: 'web.search' });
      expect((await registry.getTool('mcp.other_tool'))?.namespaces).toEqual(['external/my-server-part']);
    });

    it('an origin with nothing usable, or a non-MCP tool, still gets a valid holding namespace', async () => {
      await registry.importFromBit('tool-gateway', [bitTool('mcp:a_tool', '!!!'), bitTool('internal.thing', 'Some Server', 'internal')]);
      expect((await registry.getTool('mcp.a_tool'))?.namespaces).toEqual(['external/unknown']);
      expect((await registry.getTool('internal.thing'))?.namespaces).toEqual(['unassigned/tool-gateway']);
    });

    it('does not rewrite the namespaces of a row that already exists (the namespace sync does that)', async () => {
      await registry.registerTool({ ...row('mcp.tavily-search', 'tavily-search', ['kept']), namespaceAssignment: 'manual' });
      await registry.importFromBit('tool-gateway', [bitTool('mcp:tavily-search', 'Tavily Web Search')]);
      expect((await registry.getTool('mcp.tavily-search'))?.namespaces).toEqual(['kept']);
    });
  });

  describe('validateNamespacePaths (the guard behind the normalisation)', () => {
    const guard = (namespaces: string[]) => () => (registry as any).validateNamespacePaths(namespaces);

    it('accepts what the pattern accepts', () => {
      expect(guard(['platform', 'platform/admin', 'a-b/c1', 'x'])).not.toThrow();
    });

    it.each([['Platform'], ['a b'], ['a//b'], ['/a'], ['a/'], [''], ['a_b'], ['a.b']])('refuses %j', (ns) => {
      expect(guard([ns])).toThrow('Invalid namespace path');
    });
  });
});

describe('namespaces the code assigns by itself (literals in the source)', () => {
  const REPO = resolve(__dirname, '..', '..', '..', '..', '..');

  it('gives imported external tools external/<server>, which the pattern accepts for a valid server name', () => {
    expect(NAMESPACE_PATTERN.test(EXTERNAL_TOOL_NAMESPACE)).toBe(true);
    const identity = externalToolIdentity('ext-some', 'some_tool');
    expect(identity.namespaces).toEqual([`${EXTERNAL_TOOL_NAMESPACE}/ext-some`]);
    for (const ns of identity.namespaces) expect(NAMESPACE_PATTERN.test(ns)).toBe(true);
  });

  it('tool-registry.ts no longer assigns namespaces by literal (Sprint 67 heuristic removed; the resolver decides)', () => {
    const text = readFileSync(resolve(REPO, 'src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts'), 'utf8');
    expect(text).not.toMatch(/namespaces\.push\(/);
    expect(text).not.toMatch(/private assignNamespaces\(/);
  });
});

describe('ToolRegistry.rebuildNamespaceTable (Sprint 381 BL-008)', () => {
  const section = ToolNamespacesSchema.parse({
    chat: { kind: 'group', description: 'Audience-facing interaction', audience: ['chat'] },
    'chat/bidding': { kind: 'capability', description: 'Bidding', audience: ['chat'], tools: ['utility:bid.*'] },
  });

  it('upserts the mapping rows, deletes unused stale rows, keeps a used stale path as unlisted and warns', async () => {
    jest.clearAllMocks();
    const store = new MemoryStore();
    const registry = new ToolRegistry(store, logger);
    await store.set('platform_tool_namespaces', 'monitoring', { path: 'monitoring', toolCount: 54 });
    await store.set('platform_tool_namespaces', 'domain/creative', { path: 'domain/creative', toolCount: 1 });
    await store.set('platform_tool_registry', 'old', { ...row('old', 'grockle', ['domain/creative']) });

    const plan = await registry.rebuildNamespaceTable({ section, services: ['utility'] });

    expect(await store.get('platform_tool_namespaces', 'chat/bidding')).toMatchObject({ path: 'chat/bidding', kind: 'capability', description: 'Bidding' });
    expect(await store.get('platform_tool_namespaces', 'fleet/utility')).toMatchObject({ kind: 'holding-child' });
    expect(await store.get('platform_tool_namespaces', 'monitoring')).toBeNull();
    expect(await store.get('platform_tool_namespaces', 'domain/creative')).toMatchObject({ kind: 'unlisted' });
    expect(await store.get<any>('platform_tool_namespaces', 'domain/creative')).not.toHaveProperty('toolCount');
    expect(plan.remove).toEqual(['monitoring']);
    expect(logger.warn).toHaveBeenCalledWith('tool_registry.namespace_unlisted', expect.objectContaining({ paths: ['domain/creative'] }));
  });
});
