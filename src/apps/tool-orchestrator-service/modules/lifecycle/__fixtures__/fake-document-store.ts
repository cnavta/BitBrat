/**
 * Minimal in-memory IDocumentStore for lifecycle tests.
 *
 * Mirrors the PostgresDocumentStore semantics the lifecycle code relies on:
 * - set(merge=true) is a TOP-LEVEL merge (Postgres `data || $2::jsonb`), not a deep merge
 * - query '==' supports dot-separated nested paths and compares as text (Postgres `->>` / `#>>`)
 * - query 'array-overlap' (used by ToolRegistry namespace counting)
 * - query results include `id`
 */
import type { BatchOperation, IDocumentStore, QueryOptions } from '../../../../../common/persistence/interfaces';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export class FakeDocumentStore implements IDocumentStore {
  readonly collections = new Map<string, Map<string, any>>();
  readonly batches: BatchOperation[][] = [];

  private col(name: string): Map<string, any> {
    if (!this.collections.has(name)) this.collections.set(name, new Map());
    return this.collections.get(name)!;
  }

  seed(collection: string, id: string, doc: any): void {
    this.col(collection).set(id, clone(doc));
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
    this.col(collection).set(id, merge && cur ? { ...cur, ...clone(data as any) } : clone(data));
  }

  async delete(collection: string, id: string): Promise<void> {
    this.col(collection).delete(id);
  }

  async query<T = any>(collection: string, options: QueryOptions): Promise<T[]> {
    const filters = options.filters ?? [];
    return [...this.col(collection).entries()]
      .filter(([, doc]) =>
        filters.every((f) => {
          const v = f.field.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), doc);
          if (f.operator === 'array-overlap') {
            return Array.isArray(v) && Array.isArray(f.value) && f.value.some((x: unknown) => v.includes(x));
          }
          if (f.operator !== '==') throw new Error(`FakeDocumentStore: unsupported operator ${f.operator}`);
          return v !== undefined && v !== null && String(v) === String(f.value);
        })
      )
      .map(([id, doc]) => ({ ...clone(doc), id }) as T);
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
