/**
 * Minimal in-memory IDocumentStore for lifecycle tests.
 *
 * Mirrors the PostgresDocumentStore semantics the lifecycle code relies on:
 * - set(merge=true) is a TOP-LEVEL merge (Postgres `data || $2::jsonb`), not a deep merge
 * - query '==' supports dot-separated nested paths and compares as text (Postgres `->>` / `#>>`)
 * - query 'array-overlap' (used by ToolRegistry namespace counting)
 * - query results include `id`
 * Sprint 71 additions (heartbeat monitor, metrics):
 * - '!=' and 'in' compare as text; a missing field never matches (SQL NULL semantics)
 * - '<' '<=' '>' '>=' compare as timestamps when the filter value is an ISO date string, else as numbers
 * - orderBy compares the field's TEXT form (Postgres `ORDER BY data->>'f'`): chronological for ISO
 *   timestamps but NOT numeric for numbers; missing values sort last ASC / first DESC
 * - limit/offset apply only when truthy (Postgres builds `if (options.limit)`: limit 0 means no limit)
 * Sprint 74 addition (BL-007):
 * - object keys come back in JSONB order at every nesting level: shorter keys first (UTF-8 byte
 *   length), then bytewise; arrays keep their order. A stored document therefore does NOT
 *   JSON.stringify like the object that was written. Confirmed with a read-only
 *   `SELECT '{…}'::jsonb::text` on PostgreSQL 15.20 (staging, 2026-12-08):
 *   {"properties","required","type"} comes back as type, required, properties (key lengths 4, 8,
 *   10); {"b","aa","a","B","é","10","9","_x"} comes back as 9, B, a, b, 10, _x, aa, é.
 *   JavaScript lists integer-like keys ("9", "10") first whatever the insertion order. That applies
 *   to the driver's JSON.parse of the jsonb text as much as to this fake, so both agree.
 */
import type { BatchOperation, IDocumentStore, QueryOptions } from '../../../../../common/persistence/interfaces';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** JSONB object key order: shorter keys first (UTF-8 byte length), then bytewise. */
function compareJsonbKeys(a: string, b: string): number {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length - y.length || Buffer.compare(x, y);
}

/** Rebuilds a JSON value with object keys in JSONB order at every level; arrays keep their order. */
function inJsonbOrder(value: any): any {
  if (Array.isArray(value)) return value.map(inJsonbOrder);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareJsonbKeys)) out[key] = inJsonbOrder(value[key]);
    return out;
  }
  return value;
}

/** A value as PostgreSQL stores and returns it: a JSON round trip, keys in JSONB order. */
const asStored = <T>(v: T): T => inJsonbOrder(clone(v));
/** Same pattern PostgresDocumentStore.isDateString uses to decide on a ::timestamp comparison. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{3})?Z?)?$/;
const getPath = (doc: any, field: string) => field.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), doc);
/** Text form of a JSONB value as `->>` returns it (objects/arrays serialize; null/undefined stay missing). */
const asText = (v: unknown): string | undefined =>
  v === undefined || v === null ? undefined : typeof v === 'object' ? JSON.stringify(v) : String(v);

function compare(op: string, v: unknown, value: unknown): boolean {
  const text = asText(v);
  if (text === undefined) return false;
  if (typeof value === 'string' && ISO_DATE.test(value)) {
    const a = Date.parse(text);
    const b = Date.parse(value);
    if (Number.isNaN(a)) return false;
    return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
  }
  const a = Number(text);
  const b = Number(value);
  if (Number.isNaN(a)) return false;
  return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
}

export class FakeDocumentStore implements IDocumentStore {
  readonly collections = new Map<string, Map<string, any>>();
  readonly batches: BatchOperation[][] = [];

  private col(name: string): Map<string, any> {
    if (!this.collections.has(name)) this.collections.set(name, new Map());
    return this.collections.get(name)!;
  }

  seed(collection: string, id: string, doc: any): void {
    this.col(collection).set(id, asStored(doc));
  }

  peek(collection: string, id: string): any {
    const d = this.col(collection).get(id);
    return d === undefined ? undefined : clone(d);
  }

  async get<T = any>(collection: string, id: string): Promise<T | null> {
    const d = this.col(collection).get(id);
    return d === undefined ? null : clone(d);
  }

  async set<T = any>(collection: string, id: string, data: T, merge = false): Promise<void> {
    const cur = this.col(collection).get(id);
    // The merged document is a new jsonb value (`data || $2::jsonb`), so its keys are ordered again.
    this.col(collection).set(id, asStored(merge && cur ? { ...cur, ...clone(data as any) } : data));
  }

  async delete(collection: string, id: string): Promise<void> {
    this.col(collection).delete(id);
  }

  async query<T = any>(collection: string, options: QueryOptions): Promise<T[]> {
    const filters = options.filters ?? [];
    let rows = [...this.col(collection).entries()]
      .filter(([, doc]) =>
        filters.every((f) => {
          const v = getPath(doc, f.field);
          switch (f.operator) {
            case 'array-overlap':
              return Array.isArray(v) && Array.isArray(f.value) && f.value.some((x: unknown) => v.includes(x));
            case '==':
              return asText(v) !== undefined && asText(v) === String(f.value);
            case '!=':
              return asText(v) !== undefined && asText(v) !== String(f.value);
            case 'in':
              return asText(v) !== undefined && Array.isArray(f.value) && f.value.map(String).includes(asText(v)!);
            case '<': case '<=': case '>': case '>=':
              return compare(f.operator, v, f.value);
            default:
              throw new Error(`FakeDocumentStore: unsupported operator ${f.operator}`);
          }
        })
      )
      .map(([id, doc]) => ({ ...clone(doc), id }) as any);

    const order = options.orderBy as { field: string; direction: 'asc' | 'desc' } | undefined;
    if (order && 'field' in order) {
      const dir = order.direction === 'desc' ? -1 : 1;
      rows = rows.sort((a, b) => {
        const x = asText(getPath(a, order.field));
        const y = asText(getPath(b, order.field));
        if (x === y) return 0;
        if (x === undefined) return dir === 1 ? 1 : -1;  // NULLS LAST asc, FIRST desc
        if (y === undefined) return dir === 1 ? -1 : 1;
        return (x < y ? -1 : 1) * dir;
      });
    }
    if (options.offset) rows = rows.slice(options.offset);
    if (options.limit) rows = rows.slice(0, options.limit);
    return rows as T[];
  }

  async getAll<T = any>(collection: string): Promise<T[]> {
    return this.query<T>(collection, {});
  }

  watch(): () => void {
    return () => {};
  }

  async batch(operations: BatchOperation[]): Promise<void> {
    this.batches.push(clone(operations));
    for (const op of operations) {
      if (op.type === 'set') await this.set(op.collection, op.id, op.data, op.merge);
      else this.col(op.collection).delete(op.id);
    }
  }

  async health() {
    return { healthy: true };
  }
}
