/**
 * Sprint 384 (BL-001): CompositionRegistry over the real PostgresCompositionStore.
 *
 * The registry's own suite uses an in-memory store that keeps whatever object it is given and filters on every field,
 * which hid two defects: every put() was refused, and {name, version} lookups ignored the version.
 *
 * Runs against a fake pool that applies the store's WHERE clause to rows with the table's columns only. Set
 * COMPOSITION_TEST_DATABASE_URL (a disposable database: the table is dropped) to run it on a real PostgreSQL.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Pool } from 'pg';
import { PostgresCompositionStore } from './postgres-composition-store';
import { CompositionRegistry } from './registry';
import type { CompositionDefinition } from './types';

const DATABASE_URL = process.env.COMPOSITION_TEST_DATABASE_URL;
const MIGRATION = path.resolve(__dirname, '../../../infrastructure/postgres/migrations/023-add-compositions-table.sql');

type Row = Record<string, any>;

class FakePool {
  rows: Row[] = [];

  async query(sql: string, params: any[] = []): Promise<{ rows: Row[] }> {
    if (/INSERT INTO compositions/.test(sql)) {
      const [id, name, version, content_hash, definition] = params;
      if (this.rows.some((r) => r.id !== id && r.name === name && (r.version === version || r.content_hash === content_hash))) {
        throw new Error('duplicate key value violates unique constraint');
      }
      const at = new Date('2026-01-01T00:00:00Z');
      this.rows = [...this.rows.filter((r) => r.id !== id), { id, name, version, content_hash, definition: JSON.parse(definition), created_at: at, updated_at: at }];
      return { rows: [] };
    }
    const where = / WHERE\s+([\s\S]*?)(?: ORDER BY|$)/.exec(sql.replace(/\s+/g, ' '))?.[1].trim();
    const matches = (row: Row) => !where || where.split(' AND ').every((condition) => {
      const m = /^(\w+) = \$(\d+)$/.exec(condition.trim());
      if (!m) throw new Error(`FakePool cannot evaluate: ${condition}`);
      return row[m[1]] === params[Number(m[2]) - 1];
    });
    if (/^\s*DELETE/.test(sql)) {
      this.rows = this.rows.filter((r) => !matches(r));
      return { rows: [] };
    }
    const columns = /SELECT ([\s\S]*?) FROM/.exec(sql)![1].split(',').map((c) => c.trim());
    return {
      rows: this.rows.filter(matches)
        .sort((a, b) => a.name.localeCompare(b.name) || b.version - a.version)
        .map((r) => Object.fromEntries(columns.map((c) => [c, r[c]]))),
    };
  }
}

const definition = (name: string, step: string): CompositionDefinition => ({
  apiVersion: 'mcp-compose/v1',
  kind: 'Composition',
  metadata: { name, description: `runs ${step}` },
  spec: {
    inputSchema: { type: 'object', properties: {} },
    steps: [{ id: step, call: 'test.echo' }],
    return: {},
  },
} as unknown as CompositionDefinition);

describe('CompositionRegistry over PostgresCompositionStore', () => {
  let pool: any;
  let store: PostgresCompositionStore;
  let registry: CompositionRegistry;
  const logger: any = { trace: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const stepsOf = (c: any) => c.spec.steps.map((s: any) => s.id);

  beforeEach(async () => {
    if (DATABASE_URL) {
      pool = new Pool({ connectionString: DATABASE_URL });
      await pool.query('DROP TABLE IF EXISTS compositions');
      await pool.query(fs.readFileSync(MIGRATION, 'utf8'));
    } else {
      pool = new FakePool();
    }
    store = new PostgresCompositionStore(pool as Pool);
    registry = new CompositionRegistry(store, { getTool: (id: string) => ({ id }) } as any, logger);
  });

  afterEach(async () => {
    if (DATABASE_URL) await pool.end();
  });

  it('register stores the raw definition, and only that, in the definition column', async () => {
    const def = definition('greet', 'one');
    const compiled = await registry.register(def);

    const { rows } = await pool.query('SELECT id, name, version, content_hash, definition FROM compositions');
    expect(rows).toEqual([{ id: compiled.id, name: 'greet', version: 1, content_hash: compiled.contentHash, definition: def }]);
  });

  it('a registered composition reads back compiled through every lookup', async () => {
    const { id, contentHash } = await registry.register(definition('greet', 'one'));

    for (const found of [await registry.get('greet'), await registry.get('greet', 1), await registry.getById(id)]) {
      expect(found).toMatchObject({ id, contentHash, metadata: { name: 'greet', version: 1 } });
      expect(stepsOf(found)).toEqual(['one']);
    }
    expect(await registry.list()).toMatchObject([
      { id, name: 'greet', version: 1, contentHash, createdAt: expect.any(Date), compiled: { id, metadata: { version: 1 } } },
    ]);
  });

  it('new content gets a new version; the same content is stored once', async () => {
    const v1 = await registry.register(definition('greet', 'one'));
    const v2 = await registry.register(definition('greet', 'two'));
    const again = await registry.register(definition('greet', 'one'));

    expect(v2.metadata.version).toBe(2);
    expect(again).toMatchObject({ id: v1.id, metadata: { version: 1 } });
    expect((await registry.listVersions('greet')).map((r) => r.version)).toEqual([1, 2]);
    expect(stepsOf(await registry.get('greet'))).toEqual(['two']);
  });

  it('get with a version returns that version, and null for one that does not exist', async () => {
    await registry.register(definition('greet', 'one'));
    await registry.register(definition('greet', 'two'));

    expect(stepsOf(await registry.get('greet', 1))).toEqual(['one']);
    expect(await registry.get('greet', 3)).toBeNull();
  });

  it('delete removes the named version and leaves the others', async () => {
    await registry.register(definition('greet', 'one'));
    await registry.register(definition('greet', 'two'));

    await registry.delete('greet', 1);

    expect((await registry.listVersions('greet')).map((r) => r.version)).toEqual([2]);
    await expect(registry.delete('greet', 1)).rejects.toThrow('Composition not found: greet v1');
  });

  it('a row inserted by SQL with a raw definition still loads', async () => {
    const def = definition('image.generate_with_notes', 'image');
    await pool.query(
      `INSERT INTO compositions (id, name, version, content_hash, definition, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, NOW(), NOW())`,
      ['image.generate_with_notes:1', 'image.generate_with_notes', 1, 'by-hand', JSON.stringify(def)],
    );

    expect(await registry.get('image.generate_with_notes', 1)).toMatchObject({ id: 'image.generate_with_notes:1', metadata: { version: 1 } });
    expect(await registry.list()).toHaveLength(1);
  });

  it('refuses a record without a definition', async () => {
    await expect(store.put('compositions', 'x', { name: 'x', version: 1, contentHash: 'h' })).rejects.toThrow(/missing required fields/);
  });
});
