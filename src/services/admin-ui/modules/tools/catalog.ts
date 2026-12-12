/**
 * Catalog queries over a registry snapshot (Sprint 75, technical-architecture.md 6.4). Pure: no I/O, no clock.
 */
import { NAMESPACE_PATTERN } from '../../../../common/mcp/namespace-endpoints';
import type { CatalogRecord } from '../../../../types/tool-workbench';

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;

export interface CatalogQuery {
  /** Case-insensitive fragment of the registry ID or canonical name. */
  q?: string;
  /** A normalised namespace; matches it and its sub-namespaces. */
  ns?: string;
  source?: string;
  status?: string;
  limit: number;
  offset: number;
}

export interface FacetCount {
  value: string;
  count: number;
}

const byText = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);

/** Lowercase, no leading or trailing slashes; null when the result is not a valid namespace path. */
export function normalizeNamespaceFilter(raw: string): string | null {
  const normalized = raw.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  return NAMESPACE_PATTERN.test(normalized) ? normalized : null;
}

/** True when the row has the namespace, or one beneath it, matched by whole `/` segments. */
export function inNamespace(row: CatalogRecord, ns: string): boolean {
  return row.namespaces.some((n) => n === ns || n.startsWith(`${ns}/`));
}

/** Filters, orders (by ID) and pages. `total` counts every match, before paging. */
export function queryCatalog(rows: readonly CatalogRecord[], query: CatalogQuery): { records: CatalogRecord[]; total: number } {
  const q = query.q?.toLowerCase();
  const matches = rows.filter(
    (r) =>
      (q === undefined || r.id.toLowerCase().includes(q) || r.canonicalName.toLowerCase().includes(q)) &&
      (query.ns === undefined || inNamespace(r, query.ns)) &&
      (query.source === undefined || r.source === query.source) &&
      (query.status === undefined || r.status === query.status),
  );
  matches.sort((x, y) => byText(x.id, y.id));
  return { records: matches.slice(query.offset, query.offset + query.limit), total: matches.length };
}

function countBy(values: Iterable<string>): FacetCount[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].map(([value, count]) => ({ value, count })).sort((x, y) => byText(x.value, y.value));
}

/**
 * Distinct namespaces, sources and statuses of the whole snapshot, with the number of rows that carry each.
 * They describe the registry, not the current filter, so choosing one option does not hide the others.
 * A row with several namespaces counts once under each; a row with none counts under none.
 */
export function buildFacets(rows: readonly CatalogRecord[]): { namespaces: FacetCount[]; sources: FacetCount[]; statuses: FacetCount[] } {
  return {
    namespaces: countBy(rows.flatMap((r) => [...new Set(r.namespaces)])),
    sources: countBy(rows.map((r) => r.source)),
    statuses: countBy(rows.map((r) => r.status)),
  };
}

/**
 * Namespaces an operator can ask a namespace endpoint for: every namespace in the registry and each of its ancestors,
 * with the number of rows that endpoint would carry (the namespace itself or anything beneath it). Ancestors are
 * listed because `/mcp/domain` serves `domain/creative` even when no row is tagged exactly `domain`. Only valid
 * namespace paths are listed.
 */
export function namespaceCounts(rows: readonly CatalogRecord[]): Array<{ path: string; toolCount: number }> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const prefixes = new Set<string>();
    for (const n of row.namespaces) {
      // A stored namespace that is not a valid path cannot be written as `ns:<path>`, so it is not offered here
      // (the catalog facets still show it as stored). Normalising stored namespaces is BL-028.
      if (!NAMESPACE_PATTERN.test(n)) continue;
      const parts = n.split('/');
      for (let i = 1; i <= parts.length; i++) prefixes.add(parts.slice(0, i).join('/'));
    }
    for (const p of prefixes) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  return [...counts.entries()].map(([path, toolCount]) => ({ path, toolCount })).sort((x, y) => byText(x.path, y.path));
}
