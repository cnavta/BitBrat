/**
 * Registry rows of imported external MCP servers (Sprint 72, BL-006; decisions D5, D6, D9).
 *
 * One function writes an external tool row, used by both the import handler (with the request's
 * provenance) and the McpClientManager discovery path through the registry adapter (reconnects):
 * - identity (D5): id `mcp:<server>/<tool>`, canonicalName `<server>.<tool>`; namespaces from the toolNamespaces
 *   resolver when registered (sprint 381: `external/<server>` unless architecture.yaml maps the tool)
 *   (set explicitly, so the registry's keyword heuristics never run), source 'mcp',
 *   sourceMetadata.mcpServer.name = <server> (status gate, metrics and tool events work unchanged),
 *   sourceMetadata.external = { remoteName, correlationId?, requestedBy?, importedVia, importedAt };
 * - never adopts or overwrites a row of another origin: the outcome is `conflict` (D5);
 * - an existing row of the same server is refreshed: changed description, inputSchema and required
 *   roles are persisted (`updated` with the list of changed fields); otherwise `unchanged`.
 * Status and lifecycle fields are never touched here (they belong to the probe and the status policy).
 */

import type { ToolRegistryDocument, ExternalToolProvenance } from '../types';
import { externalToolIdentity } from './import-policy';

/** The registry operations this module needs (ToolRegistry, or a test double over the fake store). */
export interface ExternalRowRegistry {
  getTool(id: string): Promise<ToolRegistryDocument | null>;
  registerTool(tool: ToolRegistryDocument): Promise<void>;
  updateTool(id: string, updates: Partial<ToolRegistryDocument>): Promise<void>;
}

export interface ExternalToolRowInput {
  serverName: string;
  /** Tool name on the external server. */
  remoteName: string;
  description: string;
  /** Validated, normalized JSON Schema (import-policy selectTools). */
  inputSchema: Record<string, unknown>;
  requiredRoles: string[];
  provenance: Omit<ExternalToolProvenance, 'remoteName'>;
}

export type ExternalRowOutcome =
  | { status: 'registered'; id: string; row: ToolRegistryDocument }
  | { status: 'updated'; id: string; row: ToolRegistryDocument; changes: Array<{ field: string; oldValue: unknown; newValue: unknown }> }
  | { status: 'unchanged'; id: string; row: ToolRegistryDocument }
  | { status: 'conflict'; id: string; reason: string };

/** Object keys sorted recursively; array order kept. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>).sort().reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = sortedKeys((value as Record<string, unknown>)[key]);
      return acc;
    }, {});
  }
  return value;
}

/**
 * JSON equality independent of object key order: PostgreSQL JSONB returns keys in its own order
 * (shorter keys first), so a stored schema never stringifies like the server's copy (found in the
 * Sprint 72 staging E2E: every reconnect reported an inputSchema change).
 */
export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortedKeys(a ?? null)) === JSON.stringify(sortedKeys(b ?? null));
}

function sameRoles(a: readonly string[] = [], b: readonly string[] = []): boolean {
  return sameJson([...a].sort(), [...b].sort());
}

/** Builds a new external row (pure). */
export function buildExternalToolRow(input: ExternalToolRowInput, now: Date): ToolRegistryDocument {
  const identity = externalToolIdentity(input.serverName, input.remoteName);
  return {
    id: identity.id,
    canonicalName: identity.canonicalName,
    description: input.description,
    source: 'mcp',
    sourceMetadata: {
      mcpServer: { name: input.serverName },
      external: { remoteName: input.remoteName, ...input.provenance },
    },
    inputSchema: input.inputSchema,
    rbac: {
      userRoles: { required: [...input.requiredRoles], denied: [] },
      modelRoles: { required: [], denied: [] },
      modelTiers: { allowed: [], denied: [] },
    },
    config: { timeoutMs: 30000, retryPolicy: { maxAttempts: 3, backoffMs: 1000 } },
    health: { status: 'healthy', consecutiveFailures: 0 },
    status: 'active',
    tags: ['external'],
    relatedTools: [],
    namespaces: [...identity.namespaces],
    importedAt: now,
    lastUpdatedAt: now,
  };
}

/** Writes (or refreshes) one external tool row. Never throws for a conflict; rethrows store errors. */
export async function upsertExternalToolRow(
  registry: ExternalRowRegistry,
  input: ExternalToolRowInput,
  now: Date = new Date(),
): Promise<ExternalRowOutcome> {
  const row = buildExternalToolRow(input, now);
  const existing = await registry.getTool(row.id);

  if (existing) {
    const origin = existing.sourceMetadata?.mcpServer?.name;
    if (origin !== input.serverName || !existing.sourceMetadata?.external) {
      return { status: 'conflict', id: row.id, reason: `row ${row.id} belongs to ${origin ?? 'another source'}` };
    }
    const changes: Array<{ field: string; oldValue: unknown; newValue: unknown }> = [];
    const updates: Partial<ToolRegistryDocument> = {};
    if ((existing.description ?? '') !== row.description) {
      changes.push({ field: 'description', oldValue: existing.description ?? '', newValue: row.description });
      updates.description = row.description;
    }
    if (!sameJson(existing.inputSchema, row.inputSchema)) {
      changes.push({ field: 'inputSchema', oldValue: existing.inputSchema, newValue: row.inputSchema });
      updates.inputSchema = row.inputSchema;
    }
    const oldRoles = existing.rbac?.userRoles?.required ?? [];
    if (!sameRoles(oldRoles, row.rbac.userRoles.required)) {
      changes.push({ field: 'rbac.userRoles.required', oldValue: oldRoles, newValue: row.rbac.userRoles.required });
      updates.rbac = { ...existing.rbac, userRoles: { ...existing.rbac?.userRoles, required: row.rbac.userRoles.required, denied: existing.rbac?.userRoles?.denied ?? [] } };
    }
    if (changes.length === 0) return { status: 'unchanged', id: row.id, row: existing };
    // Provenance follows the write that changed the row (whole object: the store merge is shallow).
    updates.sourceMetadata = { ...existing.sourceMetadata, external: { ...row.sourceMetadata.external! } };
    await registry.updateTool(row.id, updates);
    return { status: 'updated', id: row.id, row: { ...existing, ...updates, lastUpdatedAt: now }, changes };
  }

  try {
    await registry.registerTool(row);
  } catch (err) {
    // ToolRegistry rejects a canonicalName another row already uses.
    if (err instanceof Error && /already exists/i.test(err.message)) {
      return { status: 'conflict', id: row.id, reason: err.message };
    }
    throw err;
  }
  return { status: 'registered', id: row.id, row };
}
