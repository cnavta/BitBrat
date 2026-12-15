/**
 * Sprint 75 (BL-028, technical-architecture.md 5.5): every writer of a registry row's `namespaces` leaves them valid.
 * `registerTool`, `updateTool` and `importFromBit` normalise ("Tavily Web Search" gives "tavily-web-search"); a list
 * with nothing usable is refused; the namespaces the registry assigns itself are valid by construction.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ToolRegistry } from './tool-registry';
import { IDocumentStore } from '../../../../common/persistence/interfaces';
import { NAMESPACE_PATTERN } from '../../../../common/mcp/namespace-endpoints';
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

const row = (id: string, canonicalName: string, namespaces?: string[]): ToolRegistryDocument =>
  ({
    id,
    canonicalName,
    description: 'test',
    source: 'mcp',
    sourceMetadata: {},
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
const normalizedWarnings = () => logger.warn.mock.calls.filter(([msg]: [string]) => msg === 'tool_registry.namespaces_normalized');

describe('ToolRegistry: namespaces are made valid at every writer (BL-028)', () => {
  let store: MemoryStore;
  let registry: ToolRegistry;

  beforeEach(() => {
    jest.clearAllMocks();
    store = new MemoryStore();
    registry = new ToolRegistry(store, logger);
  });

  describe('registerTool', () => {
    it('stores "Tavily Web Search" as "tavily-web-search"', async () => {
      await registry.registerTool(row('mcp:tavily-search', 'search', ['Tavily Web Search']));
      expect((await registry.getTool('mcp:tavily-search'))?.namespaces).toEqual(['tavily-web-search']);
    });

    it.each([['Platform/Admin'], ['/platform/admin'], ['platform/admin/'], ['platform//admin'], [' Platform / Admin ']])(
      'stores %j as platform/admin (the old rule refused it)',
      async (input) => {
        await registry.registerTool(row('t1', 'x.y', [input]));
        expect((await registry.getTool('t1'))?.namespaces).toEqual(['platform/admin']);
      },
    );

    it('removes duplicates that appear after normalising and keeps the first-seen order', async () => {
      await registry.registerTool(row('t1', 'x.y', ['Tavily Web Search', 'b', 'tavily-web-search', 'B', 'a']));
      expect((await registry.getTool('t1'))?.namespaces).toEqual(['tavily-web-search', 'b', 'a']);
    });

    it.each([[['custom/namespace']], [['platform/admin', 'platform', 'admin']], [['ai/models', 'tool-orchestrator', 'a1/b2']]])(
      'registers valid namespaces %j unchanged, with no warning',
      async (namespaces) => {
        await registry.registerTool(row('t1', 'x.y', namespaces));
        expect((await registry.getTool('t1'))?.namespaces).toEqual(namespaces);
        expect(normalizedWarnings()).toEqual([]);
      },
    );

    it('warns once with the tool, the namespaces before and after, when it changed them', async () => {
      await registry.registerTool(row('mcp:tavily-search', 'search', ['Tavily Web Search']));
      expect(normalizedWarnings()).toEqual([
        ['tool_registry.namespaces_normalized', { toolId: 'mcp:tavily-search', before: ['Tavily Web Search'], after: ['tavily-web-search'] }],
      ]);
    });

    it.each([[['!!!']], [['']], [['///', '  ']], [['日本語']]])('refuses %j (nothing usable) and stores nothing', async (namespaces) => {
      await expect(registry.registerTool(row('t1', 'x.y', namespaces))).rejects.toThrow('no usable namespace');
      expect(await registry.getTool('t1')).toBeNull();
      expect(store.sets).toEqual([]);
    });

    it('creates the namespace metadata for the normalised path, not for the original name', async () => {
      await registry.registerTool(row('mcp:tavily-search', 'search', ['Tavily Web Search']));
      await flush();
      expect(await store.get('platform_tool_namespaces', 'tavily-web-search')).toMatchObject({ path: 'tavily-web-search', parent: null });
      expect(await store.get('platform_tool_namespaces', 'Tavily Web Search')).toBeNull();
    });

    it('assigns valid namespaces itself when none are given, for every kind of tool', async () => {
      const names = ['bit.config.get', 'bit.flags.get', 'bit.log.level', 'bit.health', 'bit.drain', 'tool.list', 'model.list', 'composition.run', 'obs.scene', 'story.begin', 'counter.get', 'generate_image', 'plain'];
      for (const [i, name] of names.entries()) {
        await registry.registerTool({ ...row(`auto-${i}`, name), source: i % 2 === 0 ? 'internal' : 'mcp' });
        const namespaces = (await registry.getTool(`auto-${i}`))?.namespaces ?? [];
        expect(namespaces.length).toBeGreaterThan(0);
        for (const ns of namespaces) expect(NAMESPACE_PATTERN.test(ns)).toBe(true);
      }
    });
  });

  describe('updateTool', () => {
    beforeEach(async () => {
      await registry.registerTool(row('t1', 'x.y', ['platform/admin']));
    });

    it('normalises the namespaces of an update', async () => {
      await registry.updateTool('t1', { namespaces: ['Tavily Web Search', 'Other  Name/Sub Part'] });
      expect((await registry.getTool('t1'))?.namespaces).toEqual(['tavily-web-search', 'other-name/sub-part']);
    });

    it('accepts an empty list and stores it', async () => {
      await registry.updateTool('t1', { namespaces: [] });
      expect((await registry.getTool('t1'))?.namespaces).toEqual([]);
    });

    it('refuses a list with nothing usable and leaves the row alone', async () => {
      await expect(registry.updateTool('t1', { namespaces: ['!!!'] })).rejects.toThrow('no usable namespace');
      expect((await registry.getTool('t1'))?.namespaces).toEqual(['platform/admin']);
    });

    it('does not touch the namespaces of an update that has none', async () => {
      store.sets.length = 0;
      await registry.updateTool('t1', { description: 'changed' });
      expect(store.sets).toHaveLength(1);
      expect(Object.keys(store.sets[0].data)).not.toContain('namespaces');
      expect((await registry.getTool('t1'))?.namespaces).toEqual(['platform/admin']);
    });
  });

  describe('importFromBit (still used by scripts/import-tools-from-gateway.ts, so it stays and normalises)', () => {
    const bitTool = (id: string, originServer?: string, source: BitBratTool['source'] = 'mcp'): BitBratTool => ({
      id,
      source,
      description: 'd',
      inputSchema: { type: 'object' },
      ...(originServer !== undefined && { originServer }),
    });

    it('makes the origin server a valid namespace', async () => {
      const ids = await registry.importFromBit('tool-gateway', [bitTool('mcp:tavily-search', 'Tavily Web Search'), bitTool('mcp:other_tool', 'My Server/Part')]);
      expect(ids).toHaveLength(2);
      expect((await registry.getTool('mcp.tavily-search'))?.namespaces).toEqual(['tavily-web-search']);
      expect((await registry.getTool('mcp.other_tool'))?.namespaces).toEqual(['my-server/part']);
    });

    it('gives no namespace when the origin server has nothing usable, or the tool is not an MCP tool', async () => {
      await registry.importFromBit('tool-gateway', [bitTool('mcp:a_tool', '!!!'), bitTool('internal.thing', 'Some Server', 'internal'), bitTool('mcp:b_tool')]);
      expect((await registry.getTool('mcp.a_tool'))?.namespaces).toEqual([]);
      expect((await registry.getTool('internal.thing'))?.namespaces).toEqual([]);
      expect((await registry.getTool('mcp.b_tool'))?.namespaces).toEqual([]);
    });

    it('does not rewrite the namespaces of a row that already exists (the migration does that)', async () => {
      await registry.registerTool(row('mcp.tavily-search', 'tavily-search', ['kept']));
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
  const literalsPushedByAssignNamespaces = (file: string): string[] => {
    const text = readFileSync(resolve(REPO, file), 'utf8');
    return [...text.matchAll(/namespaces\.push\(([^)]*)\)/g)].flatMap((m) => [...(m[1] as string).matchAll(/'([^']*)'/g)].map((l) => l[1] as string));
  };

  it('gives imported external tools a namespace the pattern accepts (the row builder writes it as a constant)', () => {
    expect(NAMESPACE_PATTERN.test(EXTERNAL_TOOL_NAMESPACE)).toBe(true);
    const identity = externalToolIdentity('Some Server', 'some tool');
    expect(identity.namespaces).toEqual([EXTERNAL_TOOL_NAMESPACE]);
    for (const ns of identity.namespaces) expect(NAMESPACE_PATTERN.test(ns)).toBe(true);
  });

  it.each([
    ['src/apps/tool-orchestrator-service/modules/registry/tool-registry.ts'],
    ['scripts/backfill-tool-namespaces.ts'],
  ])('%s pushes only valid namespaces', (file) => {
    const literals = literalsPushedByAssignNamespaces(file);
    expect(literals.length).toBeGreaterThan(20);
    expect(literals.filter((ns) => !NAMESPACE_PATTERN.test(ns))).toEqual([]);
  });
});
