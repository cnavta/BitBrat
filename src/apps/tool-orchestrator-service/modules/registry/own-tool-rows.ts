/**
 * Registry rows for tool-orchestrator's own tools (Sprint 75, BL-029; technical-architecture.md 5.4, decision D-9).
 *
 * tool-orchestrator serves its own tools (`tool.list`, `bit.info`, ...) bare on root, and until now they had no
 * registry row, so the catalog could not find them and `_meta` could not name them. Each own tool now has one row:
 *   id `internal:tool-orchestrator/<registered name>`, source `internal`,
 *   sourceMetadata.bit = { name: 'tool-orchestrator', version }.
 * Sprint 381: a new row's namespaces (and advertised name) come from the architecture.yaml toolNamespaces resolver
 * (e.g. `tool.trace` → admin/tools + admin/diagnostics, `bit.info` → fleet/tool-orchestrator); without a resolver,
 * `bit.*` goes to fleet/tool-orchestrator and anything else to unassigned/tool-orchestrator. An existing row's
 * namespaces are left to the namespace sync (TOOL_NAMESPACE_SYNC), so `report` never writes them here.
 *
 * Rows are written here, at startup, and never through `ToolRegistry.registerTool`. They carry no
 * `sourceMetadata.mcpServer`, which is what the heartbeat monitor and the lifecycle coordinator select rows by, so
 * neither can ever change them.
 *
 * A refresh rewrites only what is derived from the code (description, input schema, identity fields). `status`,
 * `rbac`, `config`, `health`, `tags`, `importedAt` and the namespaces are kept.
 *
 * Pure except for the store passed to {@link syncOwnToolRows}: no logger, no clock of its own.
 */
import { z } from 'zod';
import type { ToolRegistryDocument } from '../types';
import { sameJson } from '../import/external-tool-rows';
import { createNamespaceResolver, type NamespaceResolver } from '../../../../common/tool-namespaces/resolver';
import { assignmentFor } from './namespace-sync';

/** Name of the service whose own tools these rows describe. */
export const OWN_TOOL_SERVICE = 'tool-orchestrator';

/** Resolver used when none is given: maps nothing (bit.* to fleet/<service>, the rest to unassigned/<service>). */
const EMPTY_RESOLVER = createNamespaceResolver(undefined, { services: [OWN_TOOL_SERVICE] });

/** Registry ID of an own tool's row. */
export function ownToolRowId(name: string, service: string = OWN_TOOL_SERVICE): string {
  return `internal:${service}/${name}`;
}

/** True for a row written by {@link syncOwnToolRows}: the ID prefix, source `internal` and the Bit name all agree. */
export function isOwnToolRow(
  row: Pick<ToolRegistryDocument, 'id' | 'source' | 'sourceMetadata'>,
  service: string = OWN_TOOL_SERVICE,
): boolean {
  return (
    row.source === 'internal' &&
    typeof row.id === 'string' &&
    row.id.startsWith(`internal:${service}/`) &&
    row.sourceMetadata?.bit?.name === service
  );
}

/** What the base class keeps for each registered tool. */
export interface OwnToolSpec {
  description: string;
  /** A Zod schema, or a raw Zod shape (the two forms `registerTool` accepts). */
  schema: unknown;
  handler?: (args: any, extra?: any) => Promise<unknown>;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isZodType = (v: unknown): v is z.ZodType => isPlainObject(v) && '_zod' in v && typeof (v as any).safeParse === 'function';

/** The Zod schema of an own tool (a raw shape is wrapped in `z.object`), or `null` when it is neither. */
export function ownToolZodSchema(schema: unknown): z.ZodType | null {
  if (isZodType(schema)) return schema;
  if (isPlainObject(schema) && Object.keys(schema).length > 0 && Object.values(schema).every(isZodType)) {
    return z.object(schema as Record<string, z.ZodType>);
  }
  if (isPlainObject(schema) && Object.keys(schema).length === 0) return z.object({});
  return null;
}

/**
 * JSON Schema of an own tool's input: zod 4 `z.toJSONSchema(schema, { io: 'input' })` with the target the MCP SDK
 * converts with, so it equals the `inputSchema` a client receives from `tools/list` (the base class has no
 * converter of its own). Throws when the schema cannot be converted.
 */
export function ownToolInputSchema(schema: unknown): Record<string, unknown> {
  const zodSchema = ownToolZodSchema(schema);
  if (!zodSchema) throw new Error('input schema is neither a Zod schema nor a raw Zod shape');
  const json = z.toJSONSchema(zodSchema, { io: 'input', target: 'draft-2020-12' }) as Record<string, unknown>;
  // The SDK refuses a tool whose input is not an object when it builds tools/list; so does a row for it.
  if (json.type !== undefined && json.type !== 'object') throw new Error(`input schema must describe an object (got type ${JSON.stringify(json.type)})`);
  return json;
}

/** A new own-tool row (pure). Defaults for rbac, config and health are the ones discovered tools get. */
export function buildOwnToolRow(
  name: string,
  tool: Pick<OwnToolSpec, 'description' | 'schema'>,
  serviceVersion: string,
  now: Date,
  service: string = OWN_TOOL_SERVICE,
  resolver: NamespaceResolver = EMPTY_RESOLVER,
): ToolRegistryDocument {
  const assignment = assignmentFor(resolver, { canonicalName: name, source: 'internal', sourceMetadata: { bit: { name: service } } });
  return {
    id: ownToolRowId(name, service),
    canonicalName: name,
    description: tool.description,
    source: 'internal',
    sourceMetadata: { bit: { name: service, version: serviceVersion } },
    inputSchema: ownToolInputSchema(tool.schema),
    rbac: {
      userRoles: { required: [], denied: [] },
      modelRoles: { required: [], denied: [] },
      modelTiers: { allowed: [], denied: [] },
    },
    config: { timeoutMs: 30000, retryPolicy: { maxAttempts: 3, backoffMs: 1000 } },
    health: { status: 'healthy', consecutiveFailures: 0 },
    status: 'active',
    tags: [],
    relatedTools: [],
    namespaces: assignment.namespaces,
    ...(assignment.advertisedName !== undefined ? { advertisedName: assignment.advertisedName } : {}),
    importedAt: now,
    lastUpdatedAt: now,
  };
}

/** What a refresh would change on an existing row: only the fields the code determines. */
function derivedChanges(existing: ToolRegistryDocument, wanted: ToolRegistryDocument): Partial<ToolRegistryDocument> {
  const changes: Partial<ToolRegistryDocument> = {};
  if ((existing.description ?? '') !== (wanted.description ?? '')) changes.description = wanted.description;
  if (existing.canonicalName !== wanted.canonicalName) changes.canonicalName = wanted.canonicalName;
  if (existing.source !== wanted.source) changes.source = wanted.source;
  if (!sameJson(existing.inputSchema, wanted.inputSchema)) changes.inputSchema = wanted.inputSchema;
  if (!sameJson(existing.sourceMetadata, wanted.sourceMetadata)) changes.sourceMetadata = wanted.sourceMetadata; // whole object: stores merge shallowly
  return changes;
}

/** The registry operations {@link syncOwnToolRows} needs. */
export interface OwnToolRowStore {
  /** Every row for which {@link isOwnToolRow} is true. */
  listOwn(): Promise<ToolRegistryDocument[]>;
  /** Writes a new row. */
  put(row: ToolRegistryDocument): Promise<void>;
  /** Merges `updates` into an existing row. */
  merge(id: string, updates: Partial<ToolRegistryDocument>): Promise<void>;
  /** Deletes a row whose tool no longer exists. */
  remove(id: string): Promise<void>;
}

export interface OwnToolSyncResult {
  /** Rows written for the first time (the caller publishes `tool.registered` for these only). */
  created: ToolRegistryDocument[];
  /** IDs of rows whose derived fields changed, with the names of the fields. */
  updated: Array<{ id: string; fields: string[] }>;
  unchanged: string[];
  /** IDs of rows deleted because their tool is no longer registered. */
  deleted: string[];
  /** Tools that got no row: the schema could not be converted, or the store failed. */
  skipped: Array<{ name: string; reason: 'schema' | 'store'; error: string }>;
  /** Registered names that have a row after the sync (created, updated or unchanged). */
  withRow: string[];
}

/**
 * Brings the own-tool rows in line with the tools the service has registered: creates missing rows, refreshes the
 * derived fields of existing ones, deletes rows of tools that no longer exist. One failing tool does not stop the
 * others; a store failure while listing the rows throws.
 */
export async function syncOwnToolRows(input: {
  tools: ReadonlyArray<readonly [string, Pick<OwnToolSpec, 'description' | 'schema'>]>;
  serviceVersion: string;
  store: OwnToolRowStore;
  now?: Date;
  service?: string;
  /** Sprint 381: assigns the namespaces of rows created here. */
  resolver?: NamespaceResolver;
}): Promise<OwnToolSyncResult> {
  const service = input.service ?? OWN_TOOL_SERVICE;
  const now = input.now ?? new Date();
  const result: OwnToolSyncResult = { created: [], updated: [], unchanged: [], deleted: [], skipped: [], withRow: [] };

  const existing = new Map((await input.store.listOwn()).map((row) => [row.id, row] as const));
  const registered = new Set<string>();

  for (const [name, tool] of input.tools) {
    registered.add(ownToolRowId(name, service));
    let wanted: ToolRegistryDocument;
    try {
      wanted = buildOwnToolRow(name, tool, input.serviceVersion, now, service, input.resolver);
    } catch (err) {
      result.skipped.push({ name, reason: 'schema', error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    try {
      const current = existing.get(wanted.id);
      if (!current) {
        await input.store.put(wanted);
        result.created.push(wanted);
      } else {
        const changes = derivedChanges(current, wanted);
        const fields = Object.keys(changes);
        if (fields.length === 0) {
          result.unchanged.push(wanted.id);
        } else {
          await input.store.merge(wanted.id, { ...changes, lastUpdatedAt: now });
          result.updated.push({ id: wanted.id, fields });
        }
      }
      result.withRow.push(name);
    } catch (err) {
      result.skipped.push({ name, reason: 'store', error: err instanceof Error ? err.message : String(err) });
    }
  }

  // A tool whose row could not be (re)built still exists, so its row stays: only rows of vanished tools go.
  for (const id of existing.keys()) {
    if (registered.has(id)) continue;
    try {
      await input.store.remove(id);
      result.deleted.push(id);
    } catch (err) {
      result.skipped.push({ name: id, reason: 'store', error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

/**
 * The inputs of root's advertisement plan, from the cached registry rows. One function for the serving path and the
 * explanation, so they cannot disagree:
 * - registry tools: servable rows that are not own-tool rows (root serves those by their bare name, below);
 * - own tools: every registered name, carrying its row's ID when the cache holds that row, so `_meta` can name it.
 *   An own tool is advertised whatever its row's status says: root has always served them unconditionally.
 */
export function rootPlanInputs(
  cachedRows: ReadonlyArray<ToolRegistryDocument>,
  ownToolNames: ReadonlyArray<string>,
  isServable: (row: ToolRegistryDocument) => boolean,
  service: string = OWN_TOOL_SERVICE,
): { registryTools: ToolRegistryDocument[]; ownTools: Array<{ name: string; toolId?: string }> } {
  const ownRowIds = new Set<string>();
  const registryTools: ToolRegistryDocument[] = [];
  for (const row of cachedRows) {
    if (isOwnToolRow(row, service)) ownRowIds.add(row.id);
    else if (isServable(row)) registryTools.push(row);
  }
  const ownTools = ownToolNames.map((name) => {
    const id = ownToolRowId(name, service);
    return ownRowIds.has(id) ? { name, toolId: id } : { name };
  });
  return { registryTools, ownTools };
}

type ToolResultLike = { content: Array<Record<string, unknown>>; isError?: boolean };

/**
 * The function the gateway runs for an own tool's row (`ToolGateway.registerInternalTool`). The gateway passes the
 * arguments as they arrived, so they are parsed with the tool's schema first, as the MCP SDK does on root: a call
 * through a namespace endpoint or the REST endpoint behaves like a call on root.
 */
export function ownToolGatewayHandler(
  tool: Pick<OwnToolSpec, 'schema'> & { handler: (args: any, extra?: any) => Promise<unknown> },
): (args: unknown, context: unknown) => Promise<ToolResultLike> {
  const schema = ownToolZodSchema(tool.schema);
  return async (args, context) => {
    let parsed: unknown = args ?? {};
    if (schema) {
      const checked = schema.safeParse(args ?? {});
      if (!checked.success) {
        const issues = checked.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'Invalid arguments', issues }) }], isError: true };
      }
      parsed = checked.data;
    }
    return (await tool.handler(parsed, context)) as ToolResultLike;
  };
}
