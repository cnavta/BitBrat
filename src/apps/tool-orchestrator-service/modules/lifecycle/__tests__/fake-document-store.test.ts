/**
 * The lifecycle test fixture must mirror PostgresDocumentStore semantics (Sprint 71, BL-007):
 * otherwise monitor/metrics tests could pass against behavior production does not have.
 */
import { FakeDocumentStore } from '../__fixtures__/fake-document-store';
import { upsertExternalToolRow, buildExternalToolRow, type ExternalRowRegistry, type ExternalToolRowInput } from '../../import/external-tool-rows';

describe('FakeDocumentStore (fixture parity with PostgresDocumentStore)', () => {
  let store: FakeDocumentStore;
  const ids = async (opts: any) => (await store.query<{ id: string }>('c', opts)).map((d) => d.id);

  beforeEach(async () => {
    store = new FakeDocumentStore();
    await store.set('c', 'a', { at: '2026-12-02T10:00:00.000Z', n: 5, s: 'x', nested: { at: '2026-12-02T10:00:00.000Z' } });
    await store.set('c', 'b', { at: '2026-12-02T11:00:00.000Z', n: 200, s: 'y', nested: { at: '2026-12-02T11:00:00.000Z' } });
    await store.set('c', 'c', { at: '2026-12-02T12:00:00.000Z', n: 1000, s: 'z' });
    await store.set('c', 'd', { s: 'x' }); // missing at/n
  });

  it.each([
    ['<', ['a']],
    ['<=', ['a', 'b']],
    ['>', ['c']],
    ['>=', ['b', 'c']],
  ])('%s compares ISO strings as timestamps (missing fields never match)', async (op, expected) => {
    expect(await ids({ filters: [{ field: 'at', operator: op, value: '2026-12-02T11:00:00.000Z' }] })).toEqual(expected);
  });

  it('compares nested ISO paths', async () => {
    expect(await ids({ filters: [{ field: 'nested.at', operator: '<', value: '2026-12-02T10:30:00.000Z' }] })).toEqual(['a']);
  });

  it('compares non-date values numerically', async () => {
    expect(await ids({ filters: [{ field: 'n', operator: '>=', value: 200 }] })).toEqual(['b', 'c']);
  });

  it("supports 'in' and '!=' as text comparisons with NULL semantics", async () => {
    expect(await ids({ filters: [{ field: 's', operator: 'in', value: ['x', 'z'] }] })).toEqual(['a', 'c', 'd']);
    expect(await ids({ filters: [{ field: 'n', operator: '!=', value: 5 }] })).toEqual(['b', 'c']);
  });

  it('orders by the TEXT form like ORDER BY data->>field (not numerically), NULLS LAST asc / FIRST desc', async () => {
    expect(await ids({ orderBy: { field: 'n', direction: 'asc' } })).toEqual(['c', 'b', 'a', 'd']); // '1000' < '200' < '5'
    expect(await ids({ orderBy: { field: 'at', direction: 'desc' } })).toEqual(['d', 'c', 'b', 'a']);
  });

  it('applies offset then limit; limit 0 means no limit (Postgres only adds LIMIT when truthy)', async () => {
    expect(await ids({ orderBy: { field: 'at', direction: 'asc' }, offset: 1, limit: 2 })).toEqual(['b', 'c']);
    expect(await ids({ limit: 0 })).toEqual(['a', 'b', 'c', 'd']);
  });

  it('still rejects operators it does not implement', async () => {
    await expect(ids({ filters: [{ field: 's', operator: 'array-prefix-match', value: 'x' }] })).rejects.toThrow('unsupported operator');
  });
});

/**
 * Sprint 74 (BL-007): PostgreSQL JSONB does not keep the key order of the object that was written.
 * Confirmed with a read-only query on PostgreSQL 15.20 (staging, 2026-12-08):
 *
 *   SELECT '{"type":"object","required":["zeta","alpha"],"properties":{"query":{"type":"string",
 *     "description":"d"},"b":1,"aa":2,"a":3,"B":4,"é":5,"10":6,"9":7,"_x":8},
 *     "additionalProperties":false,"z":[{"bb":1,"a":2},3,"x"],"dup":1,"dup":2,"":0}'::jsonb::text;
 *
 *   {"": 0, "z": [{"a": 2, "bb": 1}, 3, "x"], "dup": 2, "type": "object", "required": ["zeta",
 *    "alpha"], "properties": {"9": 7, "B": 4, "a": 3, "b": 1, "10": 6, "_x": 8, "aa": 2, "é": 5,
 *    "query": {"type": "string", "description": "d"}}, "additionalProperties": false}
 */
describe('FakeDocumentStore returns keys in PostgreSQL JSONB order (Sprint 74 BL-007)', () => {
  /** The literal of the query above, as a JavaScript value (without the duplicate key). */
  const written = {
    type: 'object',
    required: ['zeta', 'alpha'],
    properties: { query: { type: 'string', description: 'd' }, b: 1, aa: 2, a: 3, B: 4, 'é': 5, '10': 6, '9': 7, _x: 8 },
    additionalProperties: false,
    z: [{ bb: 1, a: 2 }, 3, 'x'],
    dup: 2,
    '': 0,
  };
  /** The text PostgreSQL returned for it, compacted. JSON.parse of it is what the pg driver hands back. */
  const POSTGRES_TEXT =
    '{"":0,"z":[{"a":2,"bb":1},3,"x"],"dup":2,"type":"object","required":["zeta","alpha"],' +
    '"properties":{"9":7,"B":4,"a":3,"b":1,"10":6,"_x":8,"aa":2,"é":5,"query":{"type":"string","description":"d"}},' +
    '"additionalProperties":false}';

  let store: FakeDocumentStore;

  beforeEach(() => {
    store = new FakeDocumentStore();
  });

  it('get() returns the same key order as the pg driver does for the recorded PostgreSQL answer', async () => {
    await store.set('c', 'doc', written);

    const fromFake = await store.get('c', 'doc');

    expect(JSON.stringify(fromFake)).toBe(JSON.stringify(JSON.parse(POSTGRES_TEXT)));
    expect(JSON.stringify(fromFake)).not.toBe(JSON.stringify(written));
    expect(fromFake).toEqual(written);
  });

  it('orders by key length first, then bytewise (uppercase before lowercase, multi-byte by byte length)', async () => {
    await store.set('c', 'doc', { bb: 1, a: 2, B: 3, 'é': 4, abc: 5, _x: 6, Z: 7 });

    // "é" is two bytes in UTF-8, so it sorts among the two-byte keys, after "bb".
    expect(Object.keys((await store.get('c', 'doc'))!)).toEqual(['B', 'Z', 'a', '_x', 'bb', 'é', 'abc']);
  });

  it('orders keys at every nesting level and keeps array order', async () => {
    await store.set('c', 'doc', { outer: { zz: [{ bb: 1, a: 2 }, { ccc: 1, b: 2 }], y: 1 }, list: ['b', 'a', 'c'] });

    const doc = await store.get<any>('c', 'doc');
    expect(Object.keys(doc)).toEqual(['list', 'outer']);
    expect(Object.keys(doc.outer)).toEqual(['y', 'zz']);
    expect(doc.outer.zz.map((o: object) => Object.keys(o))).toEqual([['a', 'bb'], ['b', 'ccc']]);
    expect(doc.list).toEqual(['b', 'a', 'c']);
  });

  it('applies the order on every read path: query, getAll, peek, seed, batch', async () => {
    store.seed('c', 'seeded', { properties: 1, type: 2 });
    await store.batch([{ type: 'set', collection: 'c', id: 'batched', data: { properties: 1, type: 2 } } as any]);

    expect(Object.keys(store.peek('c', 'seeded'))).toEqual(['type', 'properties']);
    expect(Object.keys(store.peek('c', 'batched'))).toEqual(['type', 'properties']);
    for (const row of await store.query<any>('c', {})) expect(Object.keys(row)).toEqual(['type', 'properties', 'id']);
    for (const row of await store.getAll<any>('c')) expect(Object.keys(row)).toEqual(['type', 'properties', 'id']);
  });

  it('orders the merged document again after set(merge=true)', async () => {
    await store.set('c', 'doc', { status: 'active', description: 'd' });
    await store.set('c', 'doc', { id: 'x', lastUpdatedAt: 't' }, true);

    expect(Object.keys((await store.get('c', 'doc'))!)).toEqual(['id', 'status', 'description', 'lastUpdatedAt']);
  });

  it('does not change the object the caller passed in', async () => {
    const mine = { properties: {}, type: 'object' };
    await store.set('c', 'doc', mine);

    expect(Object.keys(mine)).toEqual(['properties', 'type']);
  });

  describe('a stored tool schema that contains "required"', () => {
    const input: ExternalToolRowInput = {
      serverName: 'ext-weather',
      remoteName: 'forecast',
      description: 'Weather forecast for a city.',
      // The order an MCP server typically sends, and the order the SDK builds.
      inputSchema: { type: 'object', properties: { city: { type: 'string', description: 'City name' } }, required: ['city'] },
      requiredRoles: [],
      provenance: {},
    } as any;

    /** A registry over the fake store, enough for upsertExternalToolRow(). */
    const registryOver = (s: FakeDocumentStore): ExternalRowRegistry & { writes: number } => {
      const registry = {
        writes: 0,
        getTool: async (id: string) => s.get<any>('platform_tool_registry', id),
        registerTool: async (row: any) => {
          registry.writes++;
          await s.set('platform_tool_registry', row.id, row);
        },
        updateTool: async (id: string, updates: any) => {
          registry.writes++;
          await s.set('platform_tool_registry', id, updates, true);
        },
      };
      return registry as any;
    };

    it('no longer stringifies like a freshly built schema', async () => {
      const fresh = buildExternalToolRow(input, new Date('2026-12-08T00:00:00.000Z'));
      await store.set('platform_tool_registry', fresh.id, fresh);

      const stored = await store.get<any>('platform_tool_registry', fresh.id);

      expect(Object.keys(fresh.inputSchema as object)).toEqual(['type', 'properties', 'required']);
      expect(Object.keys(stored.inputSchema)).toEqual(['type', 'required', 'properties']);
      expect(JSON.stringify(stored.inputSchema)).not.toBe(JSON.stringify(fresh.inputSchema));
      expect(stored.inputSchema).toEqual(fresh.inputSchema);
    });

    it('is still reported as unchanged by the Sprint 72 key-order-insensitive comparison, with no write', async () => {
      const registry = registryOver(store);
      expect((await upsertExternalToolRow(registry, input)).status).toBe('registered');
      expect(registry.writes).toBe(1);

      const again = await upsertExternalToolRow(registry, input);

      expect(again.status).toBe('unchanged');
      expect(registry.writes).toBe(1);
    });

    it('is reported as updated when the schema really changes', async () => {
      const registry = registryOver(store);
      await upsertExternalToolRow(registry, input);

      const changed = await upsertExternalToolRow(registry, {
        ...input,
        inputSchema: { ...(input.inputSchema as object), required: [] },
      } as any);

      expect(changed.status).toBe('updated');
    });
  });
});

