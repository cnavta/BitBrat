/**
 * Namespace endpoint helpers for MCP clients of tool-orchestrator (Sprint 73, D4 and D6).
 *
 * tool-orchestrator serves namespace-filtered MCP endpoints at `/mcp/<namespace>` (Sprint 68). An
 * operator lists the namespaces a client should use in `TOOL_ORCHESTRATOR_NAMESPACES` as a
 * comma-delimited list. These pure functions parse and validate that list and build endpoint URLs
 * from `TOOL_ORCHESTRATOR_URL`. They have no I/O, so callers decide what to log.
 */

/** Environment variable holding the comma-delimited namespace list. */
export const TOOL_ORCHESTRATOR_NAMESPACES_ENV = 'TOOL_ORCHESTRATOR_NAMESPACES';

/** Server-name prefix for namespace connections (`tool-orchestrator:<namespace>`). */
export const NAMESPACE_SERVER_PREFIX = 'tool-orchestrator:';

/**
 * A valid namespace: lowercase alphanumeric or hyphen segments joined by `/`. Stricter than the
 * orchestrator's route check (`^[a-z0-9\-\/]+$`), which also accepts empty segments.
 */
export const NAMESPACE_PATTERN = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

/**
 * One segment of a namespace path (Sprint 75, technical-architecture.md 5.5): trim, lower-case, replace each run of
 * characters outside `a-z0-9-` with one `-`, strip leading and trailing `-`. `null` when nothing is left.
 * `Tavily Web Search` gives `tavily-web-search`. Characters outside ASCII are not transliterated: they become `-`.
 * Migration 036 does the same in SQL and a test keeps the two equal.
 */
export function toNamespaceSegment(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const segment = raw.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return segment === '' ? null : segment;
}

/**
 * A namespace path made valid: split on `/`, normalise every segment with {@link toNamespaceSegment}, drop the empty
 * ones, join with `/`. `null` when nothing is left. The result always matches {@link NAMESPACE_PATTERN}.
 */
export function normalizeNamespacePath(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const segments: string[] = [];
  for (const part of raw.split('/')) {
    const segment = toNamespaceSegment(part);
    if (segment !== null) segments.push(segment);
  }
  return segments.length === 0 ? null : segments.join('/');
}

/** A list of namespace paths made valid: each normalised, the unusable ones dropped, duplicates removed, first-seen order kept. */
export function normalizeNamespaceList(raw: readonly string[]): string[] {
  const result: string[] = [];
  for (const entry of raw) {
    const path = normalizeNamespacePath(entry);
    if (path !== null && !result.includes(path)) result.push(path);
  }
  return result;
}

export interface RejectedNamespace {
  /** The entry as written (trimmed). */
  entry: string;
  reason: string;
}

export interface CollapsedNamespace {
  namespace: string;
  /** The listed ancestor whose endpoint already serves this namespace (prefix match). */
  coveredBy: string;
}

export interface ParsedNamespaces {
  /** Valid, de-duplicated namespaces in first-seen order, with covered descendants removed. */
  namespaces: string[];
  rejected: RejectedNamespace[];
  collapsed: CollapsedNamespace[];
  /** Normalized namespaces listed more than once (each reported once). */
  duplicates: string[];
}

/**
 * True when the variable carries anything other than whitespace. Unset or blank means legacy mode
 * (D2). A value such as `,,` counts as set, and then yields no namespaces (fail closed, D5).
 */
export function isNamespaceListSet(raw: string | undefined | null): boolean {
  return typeof raw === 'string' && raw.trim() !== '';
}

/**
 * Parse a comma-delimited namespace list (D4): split on commas, trim, drop empty entries, strip
 * leading and trailing slashes, lowercase, de-duplicate, reject entries that are not valid
 * namespaces, and collapse entries a listed ancestor already covers (`platform/admin` when
 * `platform` is listed), because the orchestrator matches namespaces as `/`-segment prefixes.
 */
export function parseNamespaceList(raw: string | undefined | null): ParsedNamespaces {
  const result: ParsedNamespaces = { namespaces: [], rejected: [], collapsed: [], duplicates: [] };
  if (!isNamespaceListSet(raw)) return result;

  const unique: string[] = [];
  for (const piece of (raw as string).split(',')) {
    const entry = piece.trim();
    if (entry === '') continue;
    const normalized = entry.replace(/^\/+|\/+$/g, '').toLowerCase();
    if (normalized === '') {
      result.rejected.push({ entry, reason: 'empty after removing slashes' });
      continue;
    }
    if (!NAMESPACE_PATTERN.test(normalized)) {
      result.rejected.push({ entry, reason: 'must be lowercase letters, digits or hyphens, in segments separated by single slashes' });
      continue;
    }
    if (unique.includes(normalized)) {
      if (!result.duplicates.includes(normalized)) result.duplicates.push(normalized);
      continue;
    }
    unique.push(normalized);
  }

  for (const ns of unique) {
    const ancestor = unique.find((other) => other !== ns && ns.startsWith(`${other}/`));
    if (ancestor) result.collapsed.push({ namespace: ns, coveredBy: ancestor });
    else result.namespaces.push(ns);
  }
  return result;
}

export interface OrchestratorBase {
  /** Scheme, authority and base path, without a trailing slash and without `/mcp`. */
  base: string;
  /** Query string and fragment of the configured URL, kept on every built endpoint. */
  suffix: string;
  /** Path found below `/mcp` in the configured URL, which was dropped (D6). */
  droppedPath?: string;
}

/**
 * Reduce a configured `TOOL_ORCHESTRATOR_URL` to its base (D6): remove trailing slashes and
 * everything from the first `/mcp` path segment on. `http://h:3030`, `http://h:3030/`,
 * `http://h:3030/mcp` and `http://h:3030/mcp/` all give `http://h:3030`. A path below `/mcp`
 * (`http://h:3030/mcp/platform`) is dropped and reported, so a built URL never nests `/mcp`.
 */
export function orchestratorBase(url: string): OrchestratorBase {
  const trimmed = url.trim();
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)?([^?#]*)(.*)$/i.exec(trimmed);
  const authority = m?.[1] ?? '';
  const path = m?.[2] ?? trimmed;
  const suffix = m?.[3] ?? '';

  const segments = path.split('/');
  const mcpIndex = segments.indexOf('mcp');
  let basePath: string;
  let droppedPath: string | undefined;
  if (mcpIndex >= 0) {
    basePath = segments.slice(0, mcpIndex).join('/');
    const below = segments.slice(mcpIndex + 1).filter((s) => s !== '').join('/');
    if (below !== '') droppedPath = below;
  } else {
    basePath = path;
  }
  basePath = basePath.replace(/\/+$/, '');
  return { base: `${authority}${basePath}`, suffix, ...(droppedPath !== undefined && { droppedPath }) };
}

/**
 * Endpoint URL for a namespace, or for the root `/mcp` endpoint when `namespace` is omitted
 * (legacy mode). `namespace` must already be parsed by {@link parseNamespaceList}.
 */
export function namespaceEndpointUrl(configuredUrl: string, namespace?: string): string {
  const { base, suffix } = orchestratorBase(configuredUrl);
  return `${base}/mcp${namespace ? `/${namespace}` : ''}${suffix}`;
}

/** MCP server name for a namespace connection, e.g. `tool-orchestrator:domain/creative`. */
export function namespaceServerName(namespace: string): string {
  return `${NAMESPACE_SERVER_PREFIX}${namespace}`;
}
