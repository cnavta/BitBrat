/**
 * `platform_tool_namespaces` rebuilt from architecture.yaml (sprint-381, BL-008; technical-architecture.md §1.2, §4.4).
 *
 * The table describes namespaces; it does not count them. One row per:
 * - `toolNamespaces` entry (capability, view, group, holding), with its description, audience and kind;
 * - implied parent of an entry that has no entry of its own (kind `group`, generic description);
 * - `fleet/<service>` for every platform service, and `external/<server>` / `unassigned/<origin>` that a registry
 *   row uses (kind `holding-child`).
 * A path a registry row still uses but the mapping no longer names is kept as kind `unlisted` (logged at warn by the
 * caller) so nothing a tool points at disappears; any other existing row is deleted.
 *
 * Tool counts are not stored: readers compute them from the registry (admin-ui `namespaceCounts`).
 * Pure: the caller reads and writes the store.
 */
import type { ToolNamespaces } from '../../../../common/tool-namespaces/contract';
import { EXTERNAL_NAMESPACE, FLEET_NAMESPACE, UNASSIGNED_NAMESPACE } from '../../../../common/tool-namespaces/resolver';

export const NAMESPACE_TABLE = 'platform_tool_namespaces';

export type NamespaceRowKind = 'capability' | 'view' | 'group' | 'holding' | 'holding-child' | 'unlisted';

export interface NamespaceRow {
  path: string;
  parent: string | null;
  displayName: string;
  description: string;
  audience: string[];
  kind: NamespaceRowKind;
  /** Sprint 381: where the row comes from. */
  source: 'architecture.yaml';
}

export interface NamespaceTablePlan {
  /** Rows to write (upsert, full replace), sorted by path. */
  upsert: NamespaceRow[];
  /** Existing paths no longer wanted and not used by any registry row. */
  remove: string[];
  /** Paths kept only because a registry row still uses them (kind `unlisted`). */
  unlisted: string[];
}

export function displayNameOf(path: string): string {
  return path
    .split('/')
    .map((segment) => segment.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' '))
    .join(' / ');
}

const parentOf = (path: string): string | null => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null);

const HOLDING_CHILD_DESCRIPTION: Record<string, (child: string) => string> = {
  [FLEET_NAMESPACE]: (c) => `Control plane (bit.*) of ${c}`,
  [EXTERNAL_NAMESPACE]: (c) => `Imported tools of external server ${c}, awaiting review`,
  [UNASSIGNED_NAMESPACE]: (c) => `Tools of ${c} that no toolNamespaces entry maps`,
};

export function planNamespaceTable(input: {
  section: ToolNamespaces | undefined;
  /** Platform services (architecture.yaml `services` keys): each gets `fleet/<service>`. */
  services: readonly string[];
  /** Every namespace path a registry row uses. */
  usedPaths: Iterable<string>;
  /** Paths currently in the table. */
  existingPaths: Iterable<string>;
}): NamespaceTablePlan {
  const rows = new Map<string, NamespaceRow>();
  const add = (row: Omit<NamespaceRow, 'parent' | 'displayName' | 'source'>): void => {
    if (!rows.has(row.path)) rows.set(row.path, { ...row, parent: parentOf(row.path), displayName: displayNameOf(row.path), source: 'architecture.yaml' });
  };

  const section = input.section ?? {};
  for (const [path, entry] of Object.entries(section)) {
    add({ path, description: entry.description, audience: [...entry.audience], kind: entry.kind });
  }
  for (const service of input.services) {
    add({ path: `${FLEET_NAMESPACE}/${service}`, description: HOLDING_CHILD_DESCRIPTION[FLEET_NAMESPACE](service), audience: [...(section[FLEET_NAMESPACE]?.audience ?? [])], kind: 'holding-child' });
  }
  const used = new Set(input.usedPaths);
  for (const path of used) {
    const top = path.split('/')[0];
    const describe = HOLDING_CHILD_DESCRIPTION[top];
    if (describe && path.split('/').length === 2) {
      add({ path, description: describe(path.split('/')[1]), audience: [...(section[top]?.audience ?? [])], kind: 'holding-child' });
    }
  }
  // Implied parents (e.g. `fleet` when the section has no holding entry for it, or `chat` without a group entry).
  for (const path of [...rows.keys()]) {
    for (let p = parentOf(path); p !== null; p = parentOf(p)) {
      add({ path: p, description: `Namespaces under ${p}`, audience: [], kind: (HOLDING_CHILD_DESCRIPTION[p] ? 'holding' : 'group') });
    }
  }

  const unlisted: string[] = [];
  for (const path of used) {
    if (rows.has(path)) continue;
    unlisted.push(path);
    add({ path, description: 'Used by registry rows but not named in architecture.yaml toolNamespaces', audience: [], kind: 'unlisted' });
  }

  const remove = [...new Set(input.existingPaths)].filter((p) => !rows.has(p)).sort();
  return { upsert: [...rows.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)), remove, unlisted: unlisted.sort() };
}
