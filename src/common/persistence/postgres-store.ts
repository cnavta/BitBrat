/**
 * PostgreSQL Document Store Implementation
 *
 * JSONB-based document storage compatible with IDocumentStore interface.
 * Uses connection pooling for performance and polling-based watch for real-time updates.
 */

import { Pool, PoolClient, QueryResult } from 'pg';
import {
  IDocumentStore,
  QueryOptions,
  QueryFilter,
  BatchOperation,
  VectorOrderBy,
} from './interfaces';

/**
 * Type guard to detect if orderBy is VectorOrderBy
 */
function isVectorOrderBy(orderBy: any): orderBy is VectorOrderBy {
  return orderBy && 'vector' in orderBy && 'distanceMeasure' in orderBy;
}

/**
 * Allowed characters for a single field-path segment. Segments are embedded in SQL, so this
 * allow-list is the injection guard (Sprint 70, BL-012).
 */
const FIELD_SEGMENT_PATTERN = /^[A-Za-z0-9_]+$/;

/**
 * Split a field path ("status" or "sourceMetadata.mcpServer.name") into validated segments.
 * Throws before any SQL is built if any segment is empty or contains disallowed characters.
 */
function parseFieldPath(field: string): string[] {
  const segments = typeof field === 'string' ? field.split('.') : [];
  if (segments.length === 0 || !segments.every((s) => FIELD_SEGMENT_PATTERN.test(s))) {
    throw new Error(
      `Invalid field path: ${JSON.stringify(field)}. ` +
        'Use dot-separated segments containing only letters, digits, and underscores.'
    );
  }
  return segments;
}

/**
 * SQL expression extracting a field as text.
 * Single segment: data->>'status' (unchanged from pre-Sprint-70 SQL, so expression indexes still match).
 * Nested path:    data#>>'{sourceMetadata,mcpServer,name}'
 */
function jsonTextExpr(field: string): string {
  const segments = parseFieldPath(field);
  return segments.length === 1 ? `data->>'${segments[0]}'` : `data#>>'{${segments.join(',')}}'`;
}

/**
 * SQL expression extracting a field as JSONB (for boolean casts, array and vector operators).
 * Single segment: data->'tags'
 * Nested path:    data#>'{a,b}'
 */
function jsonValueExpr(field: string): string {
  const segments = parseFieldPath(field);
  return segments.length === 1 ? `data->'${segments[0]}'` : `data#>'{${segments.join(',')}}'`;
}

export interface PostgresStoreConfig {
  connectionString: string;
  poolSize?: number;
  ssl?: boolean;
}

export class PostgresDocumentStore implements IDocumentStore {
  private pool: Pool;
  private logger: any; // Will use BitBrat logger in services

  constructor(config: PostgresStoreConfig) {
    this.pool = new Pool({
      connectionString: config.connectionString,
      max: config.poolSize || 10,
      ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
      // Sprint 66: Add connection timeouts to prevent hanging connections
      idleTimeoutMillis: 30000,        // Close idle clients after 30s
      connectionTimeoutMillis: 60000,  // Timeout on connection acquisition (60s for heavy concurrent load)
      allowExitOnIdle: false,          // Don't exit if pool is idle
    });

    // Sprint 66 FIX: Handle pool errors gracefully to prevent crash-loops
    // https://node-postgres.com/apis/pool#events
    // Without this handler, idle client errors crash the process
    this.pool.on('error', (err, client) => {
      // Log error but don't crash - pool will recover by removing bad connection
      this.logger.error?.('[PostgresDocumentStore] Pool idle client error:', {
        error: err.message,
        stack: err.stack,
        hasClient: !!client,
      });
    });

    // Initialize with no-op logger to avoid console spam
    // Services should call setLogger() to inject the platform logger
    this.logger = {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    };
  }

  /**
   * Set custom logger (typically from Bit.getLogger())
   */
  setLogger(logger: any): void {
    this.logger = logger;
  }

  /**
   * Get a single document by ID
   */
  async get<T = any>(collection: string, id: string): Promise<T | null> {
    const startTime = Date.now();
    try {
      const result = await this.pool.query(
        `SELECT data FROM ${this.sanitizeCollectionName(collection)} WHERE id = $1`,
        [id]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const latency = Date.now() - startTime;
      this.logger.debug?.(`[PostgresDocumentStore] get ${collection}/${id} (${latency}ms)`);

      return result.rows[0].data as T;
    } catch (error) {
      this.logger.error?.(`[PostgresDocumentStore] get error:`, error);
      throw error;
    }
  }

  /**
   * Set (create or update) a document
   *
   * @param merge - If true, merge new data with existing document using JSONB || operator
   *                If false or undefined, replace entire document (default)
   */
  async set<T = any>(collection: string, id: string, data: T, merge = false): Promise<void> {
    const startTime = Date.now();
    try {
      if (merge) {
        // Merge mode: Use JSONB || operator to merge new data with existing
        // This preserves fields not present in the new data (same as Firestore merge: true)
        await this.pool.query(
          `INSERT INTO ${this.sanitizeCollectionName(collection)} (id, data, updated_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (id) DO UPDATE SET data = ${this.sanitizeCollectionName(collection)}.data || $2::jsonb, updated_at = NOW()`,
          [id, JSON.stringify(data)]
        );
      } else {
        // Replace mode: Replace entire document (original behavior)
        await this.pool.query(
          `INSERT INTO ${this.sanitizeCollectionName(collection)} (id, data, updated_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (id) DO UPDATE SET data = $2, updated_at = NOW()`,
          [id, JSON.stringify(data)]
        );
      }

      const latency = Date.now() - startTime;
      this.logger.debug?.(`[PostgresDocumentStore] set ${collection}/${id} (${latency}ms) [merge=${merge}]`);
    } catch (error) {
      this.logger.error?.(`[PostgresDocumentStore] set error:`, error);
      throw error;
    }
  }

  /**
   * Delete a document by ID
   */
  async delete(collection: string, id: string): Promise<void> {
    const startTime = Date.now();
    try {
      await this.pool.query(
        `DELETE FROM ${this.sanitizeCollectionName(collection)} WHERE id = $1`,
        [id]
      );

      const latency = Date.now() - startTime;
      this.logger.debug?.(`[PostgresDocumentStore] delete ${collection}/${id} (${latency}ms)`);
    } catch (error) {
      this.logger.error?.(`[PostgresDocumentStore] delete error:`, error);
      throw error;
    }
  }

  /**
   * Query documents with filters, ordering, and pagination
   * Supports both regular field ordering and vector similarity search.
   */
  async query<T = any>(collection: string, options: QueryOptions): Promise<T[]> {
    const startTime = Date.now();
    try {
      const params: any[] = [];
      let paramCount = 0;

      // Check if this is a vector search query
      const isVectorSearch = options.orderBy && isVectorOrderBy(options.orderBy);

      let sql: string;
      if (isVectorSearch) {
        // Vector search query with distance calculation
        const vectorOrder = options.orderBy as VectorOrderBy;
        const distanceOp = this.getDistanceOperator(vectorOrder.distanceMeasure);

        paramCount++;
        sql = `SELECT id, data, (${jsonValueExpr(vectorOrder.field)} ${distanceOp} $${paramCount}::vector) AS distance
               FROM ${this.sanitizeCollectionName(collection)}`;
        params.push(JSON.stringify(vectorOrder.vector));
      } else {
        // Regular query - include id column for proper document identification
        sql = `SELECT id, data FROM ${this.sanitizeCollectionName(collection)}`;
      }

      // Build WHERE clause from filters
      if (options.filters && options.filters.length > 0) {
        const whereClauses = options.filters.map((filter) => {
          paramCount++;
          return this.buildWhereClause(filter, paramCount);
        });
        sql += ` WHERE ${whereClauses.join(' AND ')}`;
        params.push(...options.filters.map((f) => f.value));
      }

      // ORDER BY
      if (options.orderBy) {
        if (isVectorSearch) {
          // Vector search ordering by distance
          const direction = options.orderBy.direction === 'desc' ? 'DESC' : 'ASC';
          sql += ` ORDER BY distance ${direction}`;
        } else {
          // Regular field ordering
          const direction = options.orderBy.direction === 'desc' ? 'DESC' : 'ASC';
          sql += ` ORDER BY ${jsonTextExpr(options.orderBy.field)} ${direction}`;
        }
      }

      // LIMIT and OFFSET
      if (options.limit) {
        sql += ` LIMIT ${options.limit}`;
      }
      if (options.offset) {
        sql += ` OFFSET ${options.offset}`;
      }

      const result = await this.pool.query(sql, params);
      const latency = Date.now() - startTime;

      this.logger.trace?.(
        `[PostgresDocumentStore] query ${collection} (${result.rows.length} rows, ${latency}ms)${isVectorSearch ? ' [vector search]' : ''}`
      );

      // Merge id from table column into the data object
      return result.rows.map((row) => ({ ...row.data, id: row.id } as T));
    } catch (error) {
      this.logger.error?.(`[PostgresDocumentStore] query error:`, error);
      throw error;
    }
  }

  /**
   * Get all documents in a collection (use with caution)
   */
  async getAll<T = any>(collection: string): Promise<T[]> {
    return this.query<T>(collection, {});
  }

  /**
   * Watch for changes to a collection (polling-based)
   *
   * PostgreSQL doesn't have native real-time push like Firestore.
   * We implement polling with configurable interval (default 5s).
   *
   * For production use cases requiring true push updates, consider:
   * - PostgreSQL LISTEN/NOTIFY
   * - pg_notify triggers
   * - External pub/sub (NATS, Redis)
   */
  watch<T = any>(
    collection: string,
    callback: (documents: T[]) => void,
    pollInterval = 5000
  ): () => void {
    let stopped = false;
    let lastSnapshot: string | null = null;
    let pollCount = 0;

    // Sprint 27: Log watch subscription start
    this.logger.info?.(`[PostgresDocumentStore] watch.start`, {
      collection,
      pollInterval,
    });

    const poll = async () => {
      if (stopped) {
        this.logger.trace?.(`[PostgresDocumentStore] watch.poll.stopped`, {
          collection,
          pollCount,
        });
        return;
      }

      pollCount++;
      const pollStartTime = Date.now();

      this.logger.trace?.(`[PostgresDocumentStore] watch.poll.start`, {
        collection,
        pollCount,
      });

      try {
        const docs = await this.query<T>(collection, {});
        const queryLatency = Date.now() - pollStartTime;
        const currentSnapshot = JSON.stringify(docs);
        const snapshotChanged = currentSnapshot !== lastSnapshot;

        // Sprint 27: Log query results and snapshot comparison
        this.logger.trace?.(`[PostgresDocumentStore] watch.poll.queried`, {
          collection,
          pollCount,
          docCount: docs.length,
          queryLatency,
          snapshotChanged,
          isFirstPoll: lastSnapshot === null,
        });

        // Only trigger callback if data changed
        if (snapshotChanged) {
          lastSnapshot = currentSnapshot;

          // Sprint 27: Log BEFORE callback to detect callback errors
          this.logger.debug?.(`[PostgresDocumentStore] watch.callback.invoking`, {
            collection,
            pollCount,
            docCount: docs.length,
            isFirstPoll: pollCount === 1,
          });

          try {
            callback(docs);

            // Sprint 27: Log successful callback
            this.logger.debug?.(`[PostgresDocumentStore] watch.callback.success`, {
              collection,
              pollCount,
              docCount: docs.length,
            });
          } catch (callbackError) {
            // Sprint 27: Catch and log callback errors (don't break polling)
            this.logger.error?.(`[PostgresDocumentStore] watch.callback.error`, {
              collection,
              pollCount,
              error: callbackError,
            });
          }
        } else {
          this.logger.trace?.(`[PostgresDocumentStore] watch.poll.unchanged`, {
            collection,
            pollCount,
          });
        }
      } catch (error) {
        // Sprint 27: Enhanced error logging
        this.logger.error?.(`[PostgresDocumentStore] watch.poll.error`, {
          collection,
          pollCount,
          error,
        });
      }

      if (!stopped) {
        const pollTotalLatency = Date.now() - pollStartTime;
        this.logger.trace?.(`[PostgresDocumentStore] watch.poll.complete`, {
          collection,
          pollCount,
          totalLatency: pollTotalLatency,
          nextPollIn: pollInterval,
        });

        // Sprint 27: Wrap recursive poll in error handler
        setTimeout(() => {
          poll().catch((err) => {
            this.logger.error?.(`[PostgresDocumentStore] watch.poll.fatal_error`, {
              collection,
              pollCount,
              error: err,
              stack: err?.stack,
            });
          });
        }, pollInterval);
      }
    };

    // Start polling immediately (wrap in Promise to catch errors)
    poll().catch((err) => {
      // Sprint 27: Catch errors from initial poll
      this.logger.error?.(`[PostgresDocumentStore] watch.initial_poll.fatal_error`, {
        collection,
        error: err,
        stack: err?.stack,
      });
    });

    // Return unsubscribe function
    return () => {
      stopped = true;
      this.logger.info?.(`[PostgresDocumentStore] watch.unsubscribe`, {
        collection,
        pollCount,
      });
    };
  }

  /**
   * Batch write operations (transactional)
   */
  async batch(operations: BatchOperation[]): Promise<void> {
    const client: PoolClient = await this.pool.connect();

    try {
      await client.query('BEGIN');

      for (const op of operations) {
        if (op.type === 'set') {
          if (op.merge) {
            // Merge mode: preserve existing fields not in new data
            await client.query(
              `INSERT INTO ${this.sanitizeCollectionName(op.collection)} (id, data, updated_at)
               VALUES ($1, $2, NOW())
               ON CONFLICT (id) DO UPDATE SET data = ${this.sanitizeCollectionName(op.collection)}.data || $2::jsonb, updated_at = NOW()`,
              [op.id, JSON.stringify(op.data)]
            );
          } else {
            // Replace mode: replace entire document
            await client.query(
              `INSERT INTO ${this.sanitizeCollectionName(op.collection)} (id, data, updated_at)
               VALUES ($1, $2, NOW())
               ON CONFLICT (id) DO UPDATE SET data = $2, updated_at = NOW()`,
              [op.id, JSON.stringify(op.data)]
            );
          }
        } else if (op.type === 'delete') {
          await client.query(
            `DELETE FROM ${this.sanitizeCollectionName(op.collection)} WHERE id = $1`,
            [op.id]
          );
        }
      }

      await client.query('COMMIT');
      this.logger.debug?.(`[PostgresDocumentStore] batch committed (${operations.length} ops)`);
    } catch (error) {
      await client.query('ROLLBACK');
      this.logger.error?.(`[PostgresDocumentStore] batch error, rolled back:`, error);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Check if the store is healthy and connected
   */
  async health(): Promise<{ healthy: boolean; latency?: number; error?: string }> {
    const startTime = Date.now();
    try {
      await this.pool.query('SELECT 1');
      const latency = Date.now() - startTime;
      return { healthy: true, latency };
    } catch (error: any) {
      return {
        healthy: false,
        error: error.message || 'Unknown error',
      };
    }
  }

  /**
   * Close the connection pool (for graceful shutdown)
   */
  async close(): Promise<void> {
    await this.pool.end();
    this.logger.info?.('[PostgresDocumentStore] Connection pool closed');
  }

  /**
   * Build WHERE clause for a single filter.
   *
   * filter.field may be a single key ("status") or a dot-separated nested path
   * ("sourceMetadata.mcpServer.name"); see jsonTextExpr/jsonValueExpr. Field paths are validated
   * before any SQL is produced.
   */
  private buildWhereClause(filter: QueryFilter, paramIndex: number): string {
    const text = jsonTextExpr(filter.field);   // data->>'f'  |  data#>>'{a,b}'
    const value = jsonValueExpr(filter.field); // data->'f'   |  data#>'{a,b}'
    const operator = filter.operator;
    const isDateValue = this.isDateString(filter.value);
    const isBooleanValue = typeof filter.value === 'boolean';

    switch (operator) {
      case '==':
        // Use -> for boolean comparisons to preserve JSONB type, ->> for text
        if (isBooleanValue) {
          return `(${value})::boolean = $${paramIndex}`;
        }
        return `${text} = $${paramIndex}`;
      case '!=':
        if (isBooleanValue) {
          return `(${value})::boolean != $${paramIndex}`;
        }
        return `${text} != $${paramIndex}`;
      case '<':
        if (isDateValue) {
          return `(${text})::timestamp < $${paramIndex}::timestamp`;
        }
        return `(${text})::numeric < $${paramIndex}`;
      case '<=':
        if (isDateValue) {
          return `(${text})::timestamp <= $${paramIndex}::timestamp`;
        }
        return `(${text})::numeric <= $${paramIndex}`;
      case '>':
        if (isDateValue) {
          return `(${text})::timestamp > $${paramIndex}::timestamp`;
        }
        return `(${text})::numeric > $${paramIndex}`;
      case '>=':
        if (isDateValue) {
          return `(${text})::timestamp >= $${paramIndex}::timestamp`;
        }
        return `(${text})::numeric >= $${paramIndex}`;
      case 'in':
        return `${text} = ANY($${paramIndex})`;
      case 'array-contains':
        return `${value} @> $${paramIndex}::jsonb`;
      case 'array-contains-any':
        return `${value} ?| $${paramIndex}`;
      case 'array-overlap':
        // Check if JSONB array overlaps with query array (PostgreSQL ?| operator)
        // Returns true if ANY element in document array matches ANY element in query array
        // Uses GIN index on data->'namespaces' for performance
        return `${value} ?| $${paramIndex}`;
      case 'array-prefix-match':
        // Check if any array element starts with prefix (hierarchical queries)
        // Supports namespace hierarchies: 'platform' matches 'platform', 'platform/admin', etc.
        // Uses EXISTS subquery with jsonb_array_elements_text for element extraction
        return `EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(${value}) AS elem
          WHERE elem = $${paramIndex} OR elem LIKE $${paramIndex} || '/%'
        )`;
      default:
        throw new Error(`Unsupported operator: ${operator}`);
    }
  }

  /**
   * Get pgvector distance operator based on measure
   */
  private getDistanceOperator(measure: 'COSINE' | 'L2' | 'INNER_PRODUCT'): string {
    switch (measure) {
      case 'COSINE':
        return '<=>'; // Cosine distance
      case 'L2':
        return '<->'; // Euclidean distance (L2)
      case 'INNER_PRODUCT':
        return '<#>'; // Negative inner product
      default:
        throw new Error(`Unsupported distance measure: ${measure}`);
    }
  }

  /**
   * Sanitize collection name for SQL (prevent injection)
   */
  private sanitizeCollectionName(name: string): string {
    // Collection names must be valid PostgreSQL table names
    // Allow alphanumeric, underscores, hyphens
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
      throw new Error(`Invalid collection name: ${name}`);
    }
    return name;
  }

  /**
   * Detect if a value is an ISO 8601 date string
   * Supports formats: YYYY-MM-DD, YYYY-MM-DDTHH:mm:ss, YYYY-MM-DDTHH:mm:ss.sssZ
   */
  private isDateString(value: any): boolean {
    if (typeof value !== 'string') {
      return false;
    }
    // ISO 8601 date pattern: YYYY-MM-DD with optional time component
    const isoDatePattern = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{3})?Z?)?$/;
    return isoDatePattern.test(value);
  }
}
