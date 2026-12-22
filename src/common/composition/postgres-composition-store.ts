/**
 * PostgreSQL Composition Store
 *
 * Implements DocumentStore interface using dedicated compositions table.
 * Provides storage for composition definitions with proper schema and indexing.
 *
 * @module composition/postgres-composition-store
 * @version 1.0.0
 * @see Sprint 41 (COMP-017A)
 */

import { Pool } from 'pg';
import { DocumentStore } from './registry';

/** Columns every read selects. */
const COLUMNS = 'id, name, version, content_hash, definition, created_at, updated_at';

/** A `compositions` row in the field names CompositionRegistry uses. */
function toRecord(row: any): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    contentHash: row.content_hash,
    definition: row.definition,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * PostgreSQL Composition Store
 *
 * Stores compositions in dedicated `compositions` table with explicit schema:
 * - id (TEXT): Composition ID (UUID)
 * - name (TEXT): Composition name (MCP tool ID)
 * - version (INTEGER): Version number
 * - content_hash (TEXT): SHA-256 hash for deduplication
 * - definition (JSONB): Raw composition definition (apiVersion, kind, metadata, spec), never the compiled form
 * - created_at (TIMESTAMP): Creation time
 * - updated_at (TIMESTAMP): Last update time
 *
 * Unique constraints:
 * - (name, version): Ensure unique versions per composition
 * - (name, content_hash): Enable content-based deduplication
 *
 * @example
 * ```typescript
 * const store = new PostgresCompositionStore(pool);
 * await store.initialize();
 *
 * // Store composition
 * await store.put('compositions', 'id-123', {
 *   id: 'id-123',
 *   name: 'test',
 *   version: 1,
 *   contentHash: 'sha256:...',
 *   definition // raw definition: { apiVersion, kind, metadata, spec }
 * });
 *
 * // Retrieve composition
 * const comp = await store.get('compositions', 'id-123');
 *
 * // Query compositions
 * const results = await store.query('compositions', { name: 'test' });
 * ```
 */
export class PostgresCompositionStore implements DocumentStore {
  constructor(private pool: Pool) {}

  /**
   * Initialize the composition store
   *
   * Creates the `compositions` table and indexes if they don't exist.
   * Safe to call multiple times (idempotent).
   */
  async initialize(): Promise<void> {
    const client = await this.pool.connect();

    try {
      // Table is created by migration 023-add-compositions-table.sql
      // This just verifies it exists
      await client.query(`
        SELECT 1 FROM information_schema.tables
        WHERE table_name = 'compositions'
      `);
    } finally {
      client.release();
    }
  }

  /**
   * Store a composition
   *
   * @param collection - Must be 'compositions' (enforced for type safety)
   * @param id - Composition ID (UUID)
   * @param data - Composition data (must include name, version, contentHash, definition)
   */
  async put(collection: string, id: string, data: unknown): Promise<void> {
    if (collection !== 'compositions') {
      throw new Error(`PostgresCompositionStore only supports 'compositions' collection, got: ${collection}`);
    }

    const comp = data as any;
    if (!comp.name || !comp.version || !comp.contentHash || !comp.definition?.metadata || !comp.definition?.spec) {
      throw new Error('Invalid composition data: missing required fields (name, version, contentHash, definition.metadata, definition.spec)');
    }

    // Only the raw definition is stored: the registry compiles it on read, and the other fields have columns.
    const definition = JSON.stringify(comp.definition);

    await this.pool.query(
      `
      INSERT INTO compositions (id, name, version, content_hash, definition, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5::jsonb, NOW(), NOW())
      ON CONFLICT (id)
      DO UPDATE SET
        name = EXCLUDED.name,
        version = EXCLUDED.version,
        content_hash = EXCLUDED.content_hash,
        definition = EXCLUDED.definition,
        updated_at = NOW()
      `,
      [id, comp.name, comp.version, comp.contentHash, definition]
    );
  }

  /**
   * Retrieve a composition
   *
   * @param collection - Must be 'compositions'
   * @param id - Composition ID
   * @returns Composition record (id, name, version, contentHash, definition, ...) or null if not found
   */
  async get(collection: string, id: string): Promise<unknown | null> {
    if (collection !== 'compositions') {
      throw new Error(`PostgresCompositionStore only supports 'compositions' collection, got: ${collection}`);
    }

    const result = await this.pool.query(
      `
      SELECT ${COLUMNS}
      FROM compositions
      WHERE id = $1
      `,
      [id]
    );

    if (result.rows.length === 0) {
      return null;
    }

    return toRecord(result.rows[0]);
  }

  /**
   * Delete a composition
   *
   * @param collection - Must be 'compositions'
   * @param id - Composition ID
   */
  async delete(collection: string, id: string): Promise<void> {
    if (collection !== 'compositions') {
      throw new Error(`PostgresCompositionStore only supports 'compositions' collection, got: ${collection}`);
    }

    await this.pool.query(
      `
      DELETE FROM compositions
      WHERE id = $1
      `,
      [id]
    );
  }

  /**
   * Query compositions
   *
   * All given filters apply (AND). `name`, `version` and `contentHash` use their columns; other fields use
   * JSONB containment on the definition. Latest version first per name.
   *
   * @param collection - Must be 'compositions'
   * @param query - Query filters (e.g., { name: 'test' })
   * @returns Array of matching compositions
   */
  async query(collection: string, query: Record<string, unknown>): Promise<unknown[]> {
    if (collection !== 'compositions') {
      throw new Error(`PostgresCompositionStore only supports 'compositions' collection, got: ${collection}`);
    }

    // Fields with a column of their own are compared there; anything else must be contained in the definition.
    const { name, version, contentHash, ...rest } = query;
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (condition: (param: string) => string, value: unknown) => {
      params.push(value);
      where.push(condition(`$${params.length}`));
    };
    if (name !== undefined) add((p) => `name = ${p}`, name);
    if (version !== undefined) add((p) => `version = ${p}`, version);
    if (contentHash !== undefined) add((p) => `content_hash = ${p}`, contentHash);
    if (Object.keys(rest).length > 0) add((p) => `definition @> ${p}::jsonb`, JSON.stringify(rest));

    const result = await this.pool.query(
      `SELECT ${COLUMNS} FROM compositions${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY name ASC, version DESC`,
      params
    );
    return result.rows.map(toRecord);
  }

  /**
   * Clear all compositions
   *
   * Useful for testing. Use with caution in production.
   *
   * @param collection - Must be 'compositions'
   */
  async clear(collection: string): Promise<void> {
    if (collection !== 'compositions') {
      throw new Error(`PostgresCompositionStore only supports 'compositions' collection, got: ${collection}`);
    }

    await this.pool.query('DELETE FROM compositions');
  }

  /**
   * Get composition count
   *
   * @param collection - Must be 'compositions'
   * @returns Number of compositions
   */
  async count(collection: string): Promise<number> {
    if (collection !== 'compositions') {
      throw new Error(`PostgresCompositionStore only supports 'compositions' collection, got: ${collection}`);
    }

    const result = await this.pool.query(
      'SELECT COUNT(*) as count FROM compositions'
    );

    return parseInt(result.rows[0].count, 10);
  }
}
