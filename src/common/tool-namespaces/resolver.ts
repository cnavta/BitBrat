/**
 * Tool namespace resolver (sprint-381, BL-004): which namespaces a registry row belongs to, from the
 * architecture.yaml `toolNamespaces` section. Design: technical-architecture.md §2, §5.1, §5.2; plan P-4.
 *
 * Rules, in order:
 * 1. `bit.*` → `[fleet/<origin>]` only (control plane never shares a namespace with functional tools).
 * 2. Exactly one capability entry matches → `[capability, ...matching views]` (views sorted, de-duplicated).
 *    `advertisedName` is that entry's `as`, if any.
 * 3. No capability matches and the origin is an external server → `[external/<origin>]`.
 * 4. Otherwise (no match, or more than one capability) → `[unassigned/<origin>]`, `unassigned: true`
 *    (fail closed, TA P7; no consumer profile includes `unassigned`).
 *
 * The origin is normalised to a namespace segment ("Tavily Web Search" → `tavily-web-search`). Callers pass
 * `tool-orchestrator` for its own rows and `composition` for compositions.
 *
 * Pure: no I/O, no Node-only imports.
 */

import { toNamespaceSegment } from '../mcp/namespace-endpoints';
import { COMPOSITION_ORIGIN, globToRegExp, parseToolEntry, type ToolNamespaceKind, type ToolNamespaces } from './contract';

export const FLEET_NAMESPACE = 'fleet';
export const EXTERNAL_NAMESPACE = 'external';
export const UNASSIGNED_NAMESPACE = 'unassigned';

/** True when a row's only namespaces are `unassigned/*`: nobody has decided yet who may use the tool. */
export function isUnassigned(namespaces: readonly string[] | null | undefined): boolean {
  return !!namespaces?.length && namespaces.every((ns) => ns.split('/')[0].toLowerCase() === UNASSIGNED_NAMESPACE);
}
/** Origin segment used when the origin cannot be made a valid segment. */
export const UNKNOWN_ORIGIN = 'unknown';

export type ToolSource = 'mcp' | 'internal' | 'composition' | string;

export interface ResolveInput {
  /** Platform service, external server name, `tool-orchestrator` (own rows) or `composition`. */
  originService: string;
  canonicalName: string;
  source: ToolSource;
}

export type ResolveReason = 'control-plane' | 'mapped' | 'external' | 'no-match' | 'ambiguous';

export interface ResolveResult {
  /** Non-empty; capability first, then views in sorted order. */
  namespaces: string[];
  /** Advertised-name override from the capability entry's `as` (external tools only). */
  advertisedName?: string;
  /** True when the row lands in `unassigned/<origin>`. */
  unassigned: boolean;
  reason: ResolveReason;
  /** The matched capability paths when `reason` is `ambiguous`. */
  conflicts?: string[];
}

export interface NamespaceResolver {
  resolve(input: ResolveInput): ResolveResult;
}

export interface CreateResolverOptions {
  /** Platform service names (`services` keys of architecture.yaml). An origin outside this list is external. */
  services: readonly string[];
}

interface CompiledMatcher {
  path: string;
  kind: ToolNamespaceKind;
  service: string;
  re: RegExp;
  as?: string;
}

export function originSegment(originService: string): string {
  return toNamespaceSegment(originService) ?? UNKNOWN_ORIGIN;
}

export function isControlPlaneTool(canonicalName: string): boolean {
  return canonicalName.startsWith('bit.');
}

/** Builds a resolver for one `toolNamespaces` section; an absent section maps nothing (every functional tool fails closed). */
export function createNamespaceResolver(section: ToolNamespaces | undefined, options: CreateResolverOptions): NamespaceResolver {
  const platform = new Set(options.services.map((s) => originSegment(s)));
  platform.add(COMPOSITION_ORIGIN);
  const matchers: CompiledMatcher[] = [];
  for (const [path, entry] of Object.entries(section ?? {})) {
    if (entry.kind !== 'capability' && entry.kind !== 'view') continue;
    for (const tool of entry.tools) {
      const parsed = parseToolEntry(tool);
      if (!parsed) continue; // rejected by validateToolNamespaces; never matches
      matchers.push({ path, kind: entry.kind, service: parsed.service, re: globToRegExp(parsed.glob), as: parsed.as });
    }
  }

  return {
    resolve({ originService, canonicalName, source }: ResolveInput): ResolveResult {
      const origin = source === 'composition' ? COMPOSITION_ORIGIN : originSegment(originService);
      if (isControlPlaneTool(canonicalName)) {
        return { namespaces: [`${FLEET_NAMESPACE}/${origin}`], unassigned: false, reason: 'control-plane' };
      }

      const hits = matchers.filter((m) => m.service === origin && m.re.test(canonicalName));
      const capabilityHits = hits.filter((m) => m.kind === 'capability');
      const capabilityPaths = [...new Set(capabilityHits.map((m) => m.path))].sort();

      if (capabilityPaths.length === 1) {
        const views = [...new Set(hits.filter((m) => m.kind === 'view').map((m) => m.path))]
          .filter((p) => p !== capabilityPaths[0])
          .sort();
        const as = capabilityHits.find((m) => m.as !== undefined)?.as;
        return {
          namespaces: [capabilityPaths[0], ...views],
          ...(as !== undefined ? { advertisedName: as } : {}),
          unassigned: false,
          reason: 'mapped',
        };
      }

      if (capabilityPaths.length > 1) {
        return { namespaces: [`${UNASSIGNED_NAMESPACE}/${origin}`], unassigned: true, reason: 'ambiguous', conflicts: capabilityPaths };
      }
      if (source === 'mcp' && !platform.has(origin)) {
        return { namespaces: [`${EXTERNAL_NAMESPACE}/${origin}`], unassigned: false, reason: 'external' };
      }
      return { namespaces: [`${UNASSIGNED_NAMESPACE}/${origin}`], unassigned: true, reason: 'no-match' };
    },
  };
}

/** The parts of a registry row that say where it came from. */
export interface ToolOriginFields {
  source: ToolSource;
  sourceMetadata?: { mcpServer?: { name?: string }; bit?: { name?: string } } | null;
}

/**
 * Origin service of a registry row, as a namespace segment: `composition` for compositions, otherwise the MCP
 * server (or Bit) that serves it; tool-orchestrator's own rows carry `bit.name = tool-orchestrator`. `unknown`
 * when nothing usable is recorded.
 */
export function toolOrigin(row: ToolOriginFields): string {
  if (row.source === 'composition') return COMPOSITION_ORIGIN;
  const meta = row.sourceMetadata ?? {};
  const raw = row.source === 'internal' ? (meta.bit?.name ?? meta.mcpServer?.name) : (meta.mcpServer?.name ?? meta.bit?.name);
  return raw ? originSegment(raw) : UNKNOWN_ORIGIN;
}
