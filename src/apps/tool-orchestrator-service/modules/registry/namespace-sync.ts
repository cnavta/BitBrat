/**
 * Namespace assignment and sync (sprint-381, BL-007; technical-architecture.md §5.2, Q3; plan P-1, P-4).
 *
 * - New rows: every registry writer takes `namespaces` and `advertisedName` from {@link assignmentFor}.
 * - Existing rows: only the sync changes them, by `TOOL_NAMESPACE_SYNC`:
 *     off    – nothing;
 *     report – log `tool_registry.namespace_drift` {toolId, actual, expected} (default; writes nothing);
 *     apply  – rewrite drifted rows, except rows a person edited (`namespaceAssignment: 'manual'`, sprint 380).
 *
 * Pure apart from the injected logger and writer.
 */
import type { NamespaceResolver } from '../../../../common/tool-namespaces/resolver';
import { toolOrigin } from '../../../../common/tool-namespaces/resolver';
import type { ToolRegistryDocument } from '../types';
import type { ModuleLogger as Logger } from '../types/logger';

export const TOOL_NAMESPACE_SYNC_ENV = 'TOOL_NAMESPACE_SYNC';
export const NAMESPACE_SYNC_MODES = ['off', 'report', 'apply'] as const;
export type NamespaceSyncMode = (typeof NAMESPACE_SYNC_MODES)[number];
export const DEFAULT_NAMESPACE_SYNC_MODE: NamespaceSyncMode = 'report';

/** Value of `namespaceAssignment` on a row whose memberships a person set (sprint 380); the sync leaves it alone. */
export const MANUAL_NAMESPACE_ASSIGNMENT = 'manual';

/** Parses `TOOL_NAMESPACE_SYNC`; an unknown value falls back to the default and says so. */
export function parseNamespaceSyncMode(raw: string | undefined): { mode: NamespaceSyncMode; invalid?: string } {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === '') return { mode: DEFAULT_NAMESPACE_SYNC_MODE };
  return (NAMESPACE_SYNC_MODES as readonly string[]).includes(v)
    ? { mode: v as NamespaceSyncMode }
    : { mode: DEFAULT_NAMESPACE_SYNC_MODE, invalid: raw };
}

export interface NamespaceAssignment {
  namespaces: string[];
  /** Absent when the tool is advertised by its canonical name. */
  advertisedName?: string;
  unassigned: boolean;
  reason: string;
  conflicts?: string[];
}

/** What the resolver says a row's namespaces and advertised name should be. */
export function assignmentFor(
  resolver: NamespaceResolver,
  row: Pick<ToolRegistryDocument, 'canonicalName' | 'source' | 'sourceMetadata'>,
): NamespaceAssignment {
  const r = resolver.resolve({ originService: toolOrigin(row), canonicalName: row.canonicalName ?? '', source: row.source });
  return {
    namespaces: r.namespaces,
    ...(r.advertisedName !== undefined ? { advertisedName: r.advertisedName } : {}),
    unassigned: r.unassigned,
    reason: r.reason,
    ...(r.conflicts ? { conflicts: r.conflicts } : {}),
  };
}

/**
 * Sets `namespaces` and `advertisedName` on a row about to be written for the first time, and logs an unassigned
 * tool at warn (`tool_registry.namespace_unassigned`). A manually assigned row keeps its namespaces.
 */
export function applyAssignment(resolver: NamespaceResolver, row: ToolRegistryDocument, logger: Logger): ToolRegistryDocument {
  const a = assignmentFor(resolver, row);
  if (row.namespaceAssignment !== MANUAL_NAMESPACE_ASSIGNMENT) row.namespaces = a.namespaces;
  if (a.advertisedName !== undefined) row.advertisedName = a.advertisedName;
  else delete row.advertisedName;
  if (a.unassigned) logUnassigned(logger, row, a);
  return row;
}

function logUnassigned(logger: Logger, row: Pick<ToolRegistryDocument, 'id' | 'canonicalName'>, a: NamespaceAssignment): void {
  logger.warn('tool_registry.namespace_unassigned', {
    toolId: row.id,
    canonicalName: row.canonicalName,
    namespaces: a.namespaces,
    reason: a.reason,
    ...(a.conflicts ? { conflicts: a.conflicts } : {}),
    hint: 'Map the tool in architecture.yaml toolNamespaces; no consumer profile includes unassigned/*',
  });
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
};

export interface NamespaceDrift {
  toolId: string;
  actual: { namespaces: string[]; advertisedName?: string };
  expected: { namespaces: string[]; advertisedName?: string };
  manual: boolean;
}

/** The drift of one row, or `null` when its namespaces (as a set) and advertised name already agree. */
export function driftOf(resolver: NamespaceResolver, row: ToolRegistryDocument): NamespaceDrift | null {
  const a = assignmentFor(resolver, row);
  const actualNs = row.namespaces ?? [];
  const actualName = row.advertisedName ?? undefined; // null (a cleared override) counts as none
  if (sameSet(actualNs, a.namespaces) && actualName === a.advertisedName) return null;
  return {
    toolId: row.id,
    actual: { namespaces: actualNs, ...(actualName !== undefined ? { advertisedName: actualName } : {}) },
    expected: { namespaces: a.namespaces, ...(a.advertisedName !== undefined ? { advertisedName: a.advertisedName } : {}) },
    manual: row.namespaceAssignment === MANUAL_NAMESPACE_ASSIGNMENT,
  };
}

export interface NamespaceSyncResult {
  mode: NamespaceSyncMode;
  checked: number;
  drifted: number;
  applied: number;
  skippedManual: number;
  failed: number;
}

/**
 * What the sync writes to a drifted row. `advertisedName: null` clears an override the mapping no longer sets (the
 * store merges with JSONB `||`, which keeps a key whose new value is undefined).
 */
export type NamespaceSyncWriter = (toolId: string, updates: { namespaces: string[]; advertisedName: string | null }) => Promise<void>;

/** Called after each rewritten row with what changed, so the change can be announced (Sprint 384, BL-004). */
export type NamespaceSyncObserver = (row: ToolRegistryDocument, changes: Array<{ field: string; oldValue: unknown; newValue: unknown }>) => void;

/** Compares every row with the resolver and, by `mode`, reports or rewrites the drift. Never throws for one row. */
export async function syncNamespaces(input: {
  mode: NamespaceSyncMode;
  rows: ToolRegistryDocument[];
  resolver: NamespaceResolver;
  write: NamespaceSyncWriter;
  onApplied?: NamespaceSyncObserver;
  logger: Logger;
}): Promise<NamespaceSyncResult> {
  const { mode, rows, resolver, write, onApplied, logger } = input;
  const result: NamespaceSyncResult = { mode, checked: 0, drifted: 0, applied: 0, skippedManual: 0, failed: 0 };
  if (mode === 'off') return result;

  for (const row of rows) {
    result.checked++;
    const drift = driftOf(resolver, row);
    if (!drift) continue;
    result.drifted++;
    if (mode === 'report' || drift.manual) {
      if (drift.manual) result.skippedManual++;
      logger.info('tool_registry.namespace_drift', { toolId: drift.toolId, actual: drift.actual, expected: drift.expected, mode, manual: drift.manual });
      continue;
    }
    try {
      await write(drift.toolId, { namespaces: drift.expected.namespaces, advertisedName: drift.expected.advertisedName ?? null });
      result.applied++;
      logger.info('tool_registry.namespace_synced', { toolId: drift.toolId, from: drift.actual, to: drift.expected });
      const { actual, expected } = drift;
      onApplied?.(row, [
        ...(sameSet(actual.namespaces, expected.namespaces) ? [] : [{ field: 'namespaces', oldValue: actual.namespaces, newValue: expected.namespaces }]),
        ...(actual.advertisedName === expected.advertisedName
          ? []
          : [{ field: 'advertisedName', oldValue: actual.advertisedName ?? null, newValue: expected.advertisedName ?? null }]),
      ]);
    } catch (err) {
      result.failed++;
      logger.error('tool_registry.namespace_sync_failed', { toolId: drift.toolId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  logger.info('tool_registry.namespace_sync_complete', { ...result });
  return result;
}
