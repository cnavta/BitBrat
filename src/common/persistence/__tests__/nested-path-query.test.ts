/**
 * PostgresDocumentStore nested-path query tests (Sprint 70, BL-012)
 *
 * Verifies:
 * 1. Single-segment fields emit byte-identical SQL to the pre-Sprint-70 baseline (regression guard
 *    for the ~20 repositories sharing this store and for existing expression indexes).
 * 2. Dotted fields ("a.b.c") compile to JSONB path operators (#>> / #>) for every operator,
 *    orderBy, and the vector field.
 * 3. Field paths are validated before any SQL executes (closes unvalidated field interpolation).
 * 4. DocumentStoreUserRepo.searchUsers({ username }) now produces a working nested-path filter.
 */

import { PostgresDocumentStore } from '../postgres-store';
import { QueryFilter, QueryOptions } from '../interfaces';
import { DocumentStoreUserRepo } from '../../../services/auth/user-repo';

jest.mock('pg', () => {
  const mockQuery = jest.fn();
  return {
    Pool: jest.fn().mockImplementation(() => ({
      query: mockQuery,
      connect: jest.fn(),
      end: jest.fn(),
      on: jest.fn(),
    })),
    __mocks: { query: mockQuery },
  };
});

const { __mocks } = jest.requireMock('pg') as { __mocks: { query: jest.Mock } };
const mockQuery = __mocks.query;

const PREFIX = 'SELECT id, data FROM test_collection WHERE ';

describe('PostgresDocumentStore nested-path queries', () => {
  let store: PostgresDocumentStore;

  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ rows: [] });
    store = new PostgresDocumentStore({ connectionString: 'postgresql://test:test@localhost:5432/test' });
  });

  async function sqlFor(options: QueryOptions): Promise<{ sql: string; params: any[] }> {
    await store.query('test_collection', options);
    const calls = mockQuery.mock.calls;
    const [sql, params] = calls[calls.length - 1];
    return { sql, params };
  }

  async function whereFor(filter: QueryFilter): Promise<string> {
    const { sql } = await sqlFor({ filters: [filter] });
    expect(sql.startsWith(PREFIX)).toBe(true);
    return sql.slice(PREFIX.length);
  }

  describe('single-segment fields (baseline SQL must be byte-identical)', () => {
    const cases: Array<[string, QueryFilter, string]> = [
      ['== text', { field: 'status', operator: '==', value: 'active' }, `data->>'status' = $1`],
      ['== boolean', { field: 'active', operator: '==', value: true }, `(data->'active')::boolean = $1`],
      ['!= text', { field: 'status', operator: '!=', value: 'active' }, `data->>'status' != $1`],
      ['!= boolean', { field: 'active', operator: '!=', value: false }, `(data->'active')::boolean != $1`],
      ['< date', { field: 'createdAt', operator: '<', value: '2026-11-30T00:00:00Z' }, `(data->>'createdAt')::timestamp < $1::timestamp`],
      ['< numeric', { field: 'count', operator: '<', value: 5 }, `(data->>'count')::numeric < $1`],
      ['<= date', { field: 'createdAt', operator: '<=', value: '2026-11-30' }, `(data->>'createdAt')::timestamp <= $1::timestamp`],
      ['<= numeric', { field: 'count', operator: '<=', value: 5 }, `(data->>'count')::numeric <= $1`],
      ['> date', { field: 'createdAt', operator: '>', value: '2026-11-30' }, `(data->>'createdAt')::timestamp > $1::timestamp`],
      ['> numeric', { field: 'count', operator: '>', value: 5 }, `(data->>'count')::numeric > $1`],
      ['>= date', { field: 'createdAt', operator: '>=', value: '2026-11-30' }, `(data->>'createdAt')::timestamp >= $1::timestamp`],
      ['>= numeric', { field: 'count', operator: '>=', value: 5 }, `(data->>'count')::numeric >= $1`],
      ['in', { field: 'status', operator: 'in', value: ['a', 'b'] }, `data->>'status' = ANY($1)`],
      ['array-contains', { field: 'tags', operator: 'array-contains', value: '["x"]' }, `data->'tags' @> $1::jsonb`],
      ['array-contains-any', { field: 'tags', operator: 'array-contains-any', value: ['x'] }, `data->'tags' ?| $1`],
      ['array-overlap', { field: 'namespaces', operator: 'array-overlap', value: ['platform'] }, `data->'namespaces' ?| $1`],
      [
        'array-prefix-match',
        { field: 'namespaces', operator: 'array-prefix-match', value: 'platform' },
        `EXISTS (\n          SELECT 1 FROM jsonb_array_elements_text(data->'namespaces') AS elem\n          WHERE elem = $1 OR elem LIKE $1 || '/%'\n        )`,
      ],
    ];

    it.each(cases)('%s', async (_name, filter, expectedWhere) => {
      expect(await whereFor(filter)).toBe(expectedWhere);
    });

    it('orderBy with filters and limit', async () => {
      const { sql, params } = await sqlFor({
        filters: [{ field: 'status', operator: '==', value: 'active' }],
        orderBy: { field: 'closedAt', direction: 'desc' },
        limit: 10,
      });
      expect(sql).toBe(`${PREFIX}data->>'status' = $1 ORDER BY data->>'closedAt' DESC LIMIT 10`);
      expect(params).toEqual(['active']);
    });

    it('vector orderBy', async () => {
      const { sql } = await sqlFor({
        orderBy: { field: 'embedding', vector: [0.1, 0.2], distanceMeasure: 'COSINE', direction: 'asc' },
      });
      expect(sql).toBe(
        `SELECT id, data, (data->'embedding' <=> $1::vector) AS distance\n               FROM test_collection ORDER BY distance ASC`
      );
    });

    it('allows underscores and digits in field names', async () => {
      expect(await whereFor({ field: 'user_id2', operator: '==', value: 'u' })).toBe(`data->>'user_id2' = $1`);
    });
  });

  describe('dotted fields compile to JSONB path operators', () => {
    const P = `'{sourceMetadata,mcpServer,name}'`;
    const field = 'sourceMetadata.mcpServer.name';
    const cases: Array<[string, QueryFilter, string]> = [
      ['== text', { field, operator: '==', value: 'utility' }, `data#>>${P} = $1`],
      ['== boolean', { field, operator: '==', value: true }, `(data#>${P})::boolean = $1`],
      ['!= text', { field, operator: '!=', value: 'utility' }, `data#>>${P} != $1`],
      ['!= boolean', { field, operator: '!=', value: false }, `(data#>${P})::boolean != $1`],
      ['< date', { field, operator: '<', value: '2026-11-30' }, `(data#>>${P})::timestamp < $1::timestamp`],
      ['< numeric', { field, operator: '<', value: 5 }, `(data#>>${P})::numeric < $1`],
      ['<= numeric', { field, operator: '<=', value: 5 }, `(data#>>${P})::numeric <= $1`],
      ['> numeric', { field, operator: '>', value: 5 }, `(data#>>${P})::numeric > $1`],
      ['>= date', { field, operator: '>=', value: '2026-11-30' }, `(data#>>${P})::timestamp >= $1::timestamp`],
      ['in', { field, operator: 'in', value: ['a'] }, `data#>>${P} = ANY($1)`],
      ['array-contains', { field, operator: 'array-contains', value: '["x"]' }, `data#>${P} @> $1::jsonb`],
      ['array-contains-any', { field, operator: 'array-contains-any', value: ['x'] }, `data#>${P} ?| $1`],
      ['array-overlap', { field, operator: 'array-overlap', value: ['x'] }, `data#>${P} ?| $1`],
      [
        'array-prefix-match',
        { field, operator: 'array-prefix-match', value: 'platform' },
        `EXISTS (\n          SELECT 1 FROM jsonb_array_elements_text(data#>${P}) AS elem\n          WHERE elem = $1 OR elem LIKE $1 || '/%'\n        )`,
      ],
    ];

    it.each(cases)('%s', async (_name, filter, expectedWhere) => {
      expect(await whereFor(filter)).toBe(expectedWhere);
    });

    it('two-segment path', async () => {
      expect(await whereFor({ field: 'profile.username', operator: '==', value: 'alice' })).toBe(
        `data#>>'{profile,username}' = $1`
      );
    });

    it('mixes single-segment and nested filters with correct parameter order', async () => {
      const { sql, params } = await sqlFor({
        filters: [
          { field: 'status', operator: '==', value: 'active' },
          { field, operator: '==', value: 'utility' },
        ],
      });
      expect(sql).toBe(`${PREFIX}data->>'status' = $1 AND data#>>${P} = $2`);
      expect(params).toEqual(['active', 'utility']);
    });

    it('nested orderBy', async () => {
      const { sql } = await sqlFor({ orderBy: { field: 'health.lastSuccessAt', direction: 'asc' } });
      expect(sql).toBe(`SELECT id, data FROM test_collection ORDER BY data#>>'{health,lastSuccessAt}' ASC`);
    });

    it('nested vector field', async () => {
      const { sql } = await sqlFor({
        orderBy: { field: 'vectors.embedding', vector: [0.1], distanceMeasure: 'L2', direction: 'asc' },
      });
      expect(sql).toContain(`(data#>'{vectors,embedding}' <-> $1::vector) AS distance`);
    });
  });

  describe('field path validation', () => {
    const invalid = ["a'b", 'a;b', 'a..b', '.a', 'a.', '', 'a b', 'a-b', 'a}b', 'a,b', "x' OR '1'='1"];

    it.each(invalid)('rejects filter field %p before executing SQL', async (bad) => {
      await expect(store.query('test_collection', { filters: [{ field: bad, operator: '==', value: 1 }] }))
        .rejects.toThrow(/Invalid field path/);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('rejects invalid orderBy field before executing SQL', async () => {
      await expect(store.query('test_collection', { orderBy: { field: "x'; DROP TABLE t; --", direction: 'asc' } }))
        .rejects.toThrow(/Invalid field path/);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it('rejects invalid vector field before executing SQL', async () => {
      await expect(
        store.query('test_collection', {
          orderBy: { field: "e'", vector: [1], distanceMeasure: 'COSINE', direction: 'asc' },
        })
      ).rejects.toThrow(/Invalid field path/);
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe('DocumentStoreUserRepo.searchUsers (previously broken on PostgreSQL)', () => {
    it('filters on the nested profile.username path', async () => {
      const repo = new DocumentStoreUserRepo(store, 'auth_users');
      await repo.searchUsers({ username: 'alice' });
      const [sql, params] = mockQuery.mock.calls[mockQuery.mock.calls.length - 1];
      expect(sql).toBe(`SELECT id, data FROM auth_users WHERE data#>>'{profile,username}' = $1`);
      expect(params).toEqual(['alice']);
    });
  });
});
