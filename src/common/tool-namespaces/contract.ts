/**
 * Tool namespace contract (sprint-381, BL-003): the `toolNamespaces` section of architecture.yaml.
 * Design: planning/sprint-381-td8yje/technical-architecture.md §2, §3 and §5.2.
 *
 * The section maps a namespace path to an entry:
 *
 *   chat/bidding:
 *     kind: capability            # capability | view | holding | group
 *     description: Run audience bidding sessions and read results
 *     audience: [chat]
 *     tools: ["utility:bid.*"]    # <service>:<canonicalName glob>
 *   research/web:
 *     kind: capability
 *     description: Search the web and extract page content
 *     tools:
 *       - { match: "tavily-web-search:tavily-search", as: web.search }
 *
 * Kinds:
 * - capability: groups functional tools by what they do; every functional tool is in exactly one.
 * - view: a purpose-targeted set; may only list tools that a capability entry already covers.
 * - holding: `fleet`, `external` or `unassigned`; describes the generated `<path>/<service>` children; no tools.
 * - group: a top-level parent such as `chat`; description only; no tools.
 *
 * Tool entries name a platform service from `services` in the string form. A server that is not a platform
 * service (an imported external MCP server) may only be named in the object form `{match, as?}`, and `as`
 * (the advertised-name override) is only allowed there. `composition` names registry compositions.
 *
 * Pure: no I/O and no Node-only imports, so admin-ui contracts and the brat CLI can share it.
 */

import { z } from 'zod';

/** Same rule as `NAMESPACE_PATTERN` in src/common/mcp/namespace-endpoints.ts (kept local to stay import-free). */
export const TOOL_NAMESPACE_PATH_PATTERN = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;
/** `<service>:<canonicalName glob>`; the glob allows `*` (any run of characters) and `?` (one character). */
export const TOOL_PATTERN_PATTERN = /^([a-z0-9][a-z0-9-]*):([A-Za-z0-9_.?*-]+)$/;
/** Advertised-name override: `<noun>.<verb>`, lowercase, `_` between words. */
export const ADVERTISED_NAME_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
/** Origin service used for composition rows. */
export const COMPOSITION_ORIGIN = 'composition';
/** The only valid holding paths. */
export const HOLDING_PATHS = ['fleet', 'external', 'unassigned'] as const;
export type HoldingPath = (typeof HOLDING_PATHS)[number];

export const ToolNamespaceKindSchema = z.enum(['capability', 'view', 'holding', 'group']);
export type ToolNamespaceKind = z.infer<typeof ToolNamespaceKindSchema>;

export const ToolMatchEntrySchema = z.union([
  z.string(),
  z.object({ match: z.string(), as: z.string().optional() }).strict(),
]);
export type ToolMatchEntry = z.infer<typeof ToolMatchEntrySchema>;

export const ToolNamespaceEntrySchema = z
  .object({
    kind: ToolNamespaceKindSchema,
    description: z.string().trim().min(1, 'description is required'),
    audience: z.array(z.string().min(1)).default([]),
    tools: z.array(ToolMatchEntrySchema).default([]),
  })
  .strict();
export type ToolNamespaceEntry = z.infer<typeof ToolNamespaceEntrySchema>;

export const ToolNamespacesSchema = z.record(z.string(), ToolNamespaceEntrySchema);
export type ToolNamespaces = z.infer<typeof ToolNamespacesSchema>;

export interface ToolNamespaceIssue {
  /** e.g. `toolNamespaces.chat/bidding.tools[0]` */
  path: string;
  message: string;
}

export interface ParsedToolPattern {
  service: string;
  glob: string;
  /** True when written in the object form (the only form that may name an external server). */
  objectForm: boolean;
  as?: string;
}

/** Splits a tool entry into service, glob and optional `as`. `null` when the pattern is malformed. */
export function parseToolEntry(entry: ToolMatchEntry): ParsedToolPattern | null {
  const raw = typeof entry === 'string' ? entry : entry.match;
  const m = TOOL_PATTERN_PATTERN.exec(raw);
  if (!m) return null;
  return typeof entry === 'string'
    ? { service: m[1], glob: m[2], objectForm: false }
    : { service: m[1], glob: m[2], objectForm: true, ...(entry.as !== undefined ? { as: entry.as } : {}) };
}

function hasWildcard(glob: string): boolean {
  return /[*?]/.test(glob);
}

const globCache = new Map<string, RegExp>();
/** Compiles a canonicalName glob: `*` matches any run of characters (dots included), `?` one character. */
export function globToRegExp(glob: string): RegExp {
  let re = globCache.get(glob);
  if (!re) {
    const body = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    re = new RegExp(`^${body}$`);
    globCache.set(glob, re);
  }
  return re;
}

/** True when the glob is the control plane: it starts with `bit.`, or its literal prefix before a wildcard could. */
function targetsControlPlane(glob: string): boolean {
  if (glob.startsWith('bit.')) return true;
  const wild = glob.search(/[*?]/);
  if (wild <= 0) return false; // no wildcard (and not bit.*), or a leading wildcard such as `*`
  const prefix = glob.slice(0, wild);
  return 'bit.'.startsWith(prefix);
}

export interface ValidateToolNamespacesOptions {
  /** Platform service names (`services` keys of architecture.yaml). */
  services: readonly string[];
}

/**
 * Checks the rules a structural schema cannot express. The section must already have parsed with
 * {@link ToolNamespacesSchema}. Returns one issue per violation, each naming the entry.
 */
export function validateToolNamespaces(section: ToolNamespaces, options: ValidateToolNamespacesOptions): ToolNamespaceIssue[] {
  const issues: ToolNamespaceIssue[] = [];
  const known = new Set<string>([...options.services, COMPOSITION_ORIGIN]);
  const capabilityPatterns = new Map<string, string>(); // `<service>:<glob>` → first capability path
  const capabilities: Array<{ service: string; glob: string }> = [];
  const views: Array<{ at: string; service: string; glob: string }> = [];
  const advertised = new Map<string, string>(); // as → path of first use

  for (const [nsPath, entry] of Object.entries(section)) {
    const at = `toolNamespaces.${nsPath}`;
    if (!TOOL_NAMESPACE_PATH_PATTERN.test(nsPath)) {
      issues.push({ path: at, message: `invalid namespace path '${nsPath}': use lowercase segments of a-z, 0-9 and '-', separated by '/'` });
      continue;
    }
    const depth = nsPath.split('/').length;

    if (entry.kind === 'holding') {
      if (!(HOLDING_PATHS as readonly string[]).includes(nsPath)) {
        issues.push({ path: at, message: `holding entry '${nsPath}' must be one of ${HOLDING_PATHS.join(', ')}` });
      }
    } else if (entry.kind === 'group') {
      if (depth !== 1) issues.push({ path: at, message: `group entry '${nsPath}' must be a single top-level segment` });
    } else {
      if (depth > 2) issues.push({ path: at, message: `${entry.kind} '${nsPath}' is deeper than 2 levels (TA principle P5)` });
      const top = nsPath.split('/')[0];
      if ((HOLDING_PATHS as readonly string[]).includes(top)) {
        issues.push({ path: at, message: `'${nsPath}' is under the reserved '${top}' namespace, which is generated` });
      }
    }

    if ((entry.kind === 'holding' || entry.kind === 'group') && entry.tools.length > 0) {
      issues.push({ path: `${at}.tools`, message: `${entry.kind} entry '${nsPath}' must not list tools` });
      continue;
    }
    if ((entry.kind === 'capability' || entry.kind === 'view') && entry.tools.length === 0) {
      issues.push({ path: `${at}.tools`, message: `${entry.kind} '${nsPath}' lists no tools` });
    }

    entry.tools.forEach((tool, i) => {
      const tat = `${at}.tools[${i}]`;
      const parsed = parseToolEntry(tool);
      if (!parsed) {
        const raw = typeof tool === 'string' ? tool : tool.match;
        issues.push({ path: tat, message: `invalid tool pattern '${raw}': expected <service>:<canonicalName glob>` });
        return;
      }
      const { service, glob } = parsed;
      const isPlatform = known.has(service);
      if (!parsed.objectForm && !isPlatform) {
        issues.push({ path: tat, message: `unknown service '${service}' in '${service}:${glob}': platform services must be listed under services; an external server must use the {match, as?} form` });
      }
      if (targetsControlPlane(glob)) {
        issues.push({ path: tat, message: `'${service}:${glob}' names bit.* control-plane tools, which belong only to fleet/<service>` });
      }
      if (parsed.as !== undefined) {
        if (isPlatform) {
          issues.push({ path: tat, message: `'as: ${parsed.as}' is only allowed for external servers; rename '${service}:${glob}' in its source instead` });
        }
        if (hasWildcard(glob)) issues.push({ path: tat, message: `'as' needs a single tool, but '${glob}' is a glob` });
        if (!ADVERTISED_NAME_PATTERN.test(parsed.as)) {
          issues.push({ path: tat, message: `'as: ${parsed.as}' must be <noun>.<verb> in lowercase with '_' between words` });
        }
        const first = advertised.get(parsed.as);
        if (first) issues.push({ path: tat, message: `'as: ${parsed.as}' is already used in ${first}` });
        else advertised.set(parsed.as, nsPath);
      }

      const key = `${service}:${glob}`;
      if (entry.kind === 'capability') {
        const first = capabilityPatterns.get(key);
        if (first !== undefined) {
          issues.push({ path: tat, message: `'${key}' is in two capability namespaces ('${first}' and '${nsPath}'); a functional tool has exactly one` });
        } else {
          capabilityPatterns.set(key, nsPath);
          capabilities.push({ service, glob });
        }
      } else if (entry.kind === 'view') {
        if (parsed.as !== undefined) issues.push({ path: tat, message: `'as' belongs on the capability entry, not on view '${nsPath}'` });
        views.push({ at: tat, service, glob });
      }
    });
  }

  for (const v of views) {
    const covered = capabilities.some((c) => c.service === v.service && globToRegExp(c.glob).test(v.glob));
    if (!covered) {
      issues.push({ path: v.at, message: `view tool '${v.service}:${v.glob}' matches no capability entry; add it to a capability namespace first` });
    }
  }
  return issues;
}
