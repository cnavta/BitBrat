/**
 * The lifecycle test fixture must mirror PostgresDocumentStore semantics (Sprint 71, BL-007):
 * otherwise monitor/metrics tests could pass against behavior production does not have.
 */
import { FakeDocumentStore } from '../__fixtures__/fake-document-store';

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
