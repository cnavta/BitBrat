/**
 * What tool-orchestrator advertises on `tools/list` (Sprint 75, technical-architecture.md section 5.1).
 *
 * One place decides the advertised name of a registry tool, which tools an endpoint serves and in what
 * order, and why a tool is left out. Root `/mcp` and `/mcp/<namespace>` both register exactly the plan
 * returned by {@link planAdvertisements}, and the explanation read (`tool.advertisement.explain`) uses
 * the same functions, so what is advertised and what is explained cannot disagree.
 *
 * Pure functions: no I/O, no logger, no clock.
 */
import type { Derivation } from '../../../../types/tool-workbench';
import type { ToolRegistryDocument } from '../types';
import { isControlPlaneTool, toolOrigin } from '../../../../common/tool-namespaces/resolver';

export type EndpointScope =
  | { kind: 'root'; cap: number }
  | { kind: 'namespace'; paths: string[] };

export interface PlannedAdvertisement {
  name: string;
  /** Absent only for an own tool that has no registry row. */
  toolId?: string;
  derivation: Derivation;
  origin: 'registry' | 'own';
}

export type OmissionReason = 'over-cap' | 'duplicate-name' | 'missing-canonical-name' | 'invalid-name';

export interface AdvertisementPlan {
  /** In registration order: registry tools first, then own tools. */
  advertised: PlannedAdvertisement[];
  omitted: { toolId: string; reason: OmissionReason }[];
}

/** Default service of own tools. */
export const OWN_SERVICE = 'tool-orchestrator';

/** OpenAI's limit on tool names; llm-bot passes the names on. */
export const MAX_TOOL_NAME_LENGTH = 128;
const TRUNCATED_BASE_LENGTH = MAX_TOOL_NAME_LENGTH - 8; // room for '_' and a hash of up to 6 characters
const VALID_ADVERTISED_NAME = /^[A-Za-z0-9_\-./]+$/;
const INVALID_OWN_NAME_CHARS = /[^A-Za-z0-9_.\-]/g;

/** An own tool's advertised name: characters outside `A-Za-z0-9_.-` become `_`. */
export function sanitizeOwnToolName(name: string): string {
  return name.replace(INVALID_OWN_NAME_CHARS, '_');
}

/**
 * Short hash of a tool ID used to keep truncated names unique. Byte-for-byte the function the service
 * has always used, so names that are already truncated do not change.
 */
export function toolNameHash(toolId: string): string {
  return Math.abs(Array.from(toolId).reduce((acc, char) => ((acc << 5) - acc + char.charCodeAt(0)) | 0, 0))
    .toString(36)
    .substring(0, 6);
}

/** True when the name only has characters tool-orchestrator allows on the wire. */
export function isValidAdvertisedName(name: string): boolean {
  return name.length > 0 && VALID_ADVERTISED_NAME.test(name);
}

/**
 * Advertised name of one registry tool (sprint 381, technical-architecture.md §5.1). It never depends on the
 * tool's namespaces, so a tool has the same name on root and on every namespace endpoint, and adding or removing
 * a view never renames it:
 *  1. `bit.*`: `<origin service>.<canonicalName>`, always (`qualified`), so each Bit's control plane is distinct;
 *  2. otherwise the row's `advertisedName` when set (`override`; external tools mapped with `as:`);
 *  3. otherwise the canonical name (`canonical`).
 * Guard: a name over 128 characters is cut to 120 plus `_` and the hash of the tool ID (`truncated`).
 */
export function advertisedName(
  tool: Pick<ToolRegistryDocument, 'id' | 'canonicalName' | 'source' | 'sourceMetadata' | 'advertisedName'>,
): { name: string; derivation: Derivation } | { omitted: 'missing-canonical-name' } {
  if (!tool.canonicalName) return { omitted: 'missing-canonical-name' };
  let built: { name: string; derivation: Derivation };
  if (isControlPlaneTool(tool.canonicalName)) {
    built = { name: `${toolOrigin(tool)}.${tool.canonicalName}`, derivation: 'qualified' };
  } else if (tool.advertisedName) {
    built = { name: tool.advertisedName, derivation: 'override' };
  } else {
    built = { name: tool.canonicalName, derivation: 'canonical' };
  }
  if (built.name.length <= MAX_TOOL_NAME_LENGTH) return built;
  return { name: `${built.name.substring(0, TRUNCATED_BASE_LENGTH)}_${toolNameHash(tool.id)}`, derivation: 'truncated' };
}

/** An own tool's advertised name: sanitised, and `bit.*` qualified with the service like its registry row. */
export function ownToolAdvertisedName(name: string, service: string): { name: string; derivation: Derivation } {
  const sanitized = sanitizeOwnToolName(name);
  return isControlPlaneTool(sanitized)
    ? { name: `${service}.${sanitized}`, derivation: 'qualified' }
    : { name: sanitized, derivation: 'bare' };
}

const isAdminTool = (t: Pick<ToolRegistryDocument, 'canonicalName'>): boolean =>
  !!t.canonicalName && (t.canonicalName.startsWith('tool.') || t.canonicalName.startsWith('model.') || t.canonicalName.startsWith('composition.'));
const isPlatformTool = (t: Pick<ToolRegistryDocument, 'canonicalName'>): boolean =>
  !!t.canonicalName && (t.canonicalName === 'bit' || t.canonicalName.startsWith('bit.'));

/** The three groups root orders by. Decided by the canonical name alone. */
export type ToolGroup = 'admin' | 'domain' | 'platform';

/** Root's selection order (technical-architecture.md 5.3, decision H11). */
export const ROOT_GROUP_ORDER: readonly ToolGroup[] = ['admin', 'domain', 'platform'];

/**
 * Admin tools are `tool.*`, `model.*` and `composition.*`; platform tools are `bit` and `bit.*` (a Bit's control
 * plane, also reachable on that Bit's own namespace endpoint); everything else, including a tool without a
 * canonical name, is a domain tool.
 */
export function toolGroup(tool: Pick<ToolRegistryDocument, 'canonicalName'>): ToolGroup {
  if (isAdminTool(tool)) return 'admin';
  return isPlatformTool(tool) ? 'platform' : 'domain';
}

const byId = (a: ToolRegistryDocument, b: ToolRegistryDocument): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Which tools an endpoint serves and in what order.
 * - Root: admin tools, then domain tools, then platform tools; ascending by `id` inside a group (plain code-unit
 *   comparison, so the order does not depend on the registry's cache order or on the locale). The first `cap` are
 *   selected and the rest are `over-cap`. A cap that is not a number (`parseInt` of a bad `MCP_MAX_TOOLS_LIST`) or is
 *   negative selects none: nothing is guessed on the operator's behalf, and `mcp_server.root_cap_applied` shows it.
 * - Namespace: what it is given, in the given order, uncapped.
 */
export function selectForScope(
  tools: ToolRegistryDocument[],
  scope: EndpointScope,
): { selected: ToolRegistryDocument[]; overCap: ToolRegistryDocument[] } {
  if (scope.kind === 'namespace') return { selected: [...tools], overCap: [] };
  const grouped: Record<ToolGroup, ToolRegistryDocument[]> = { admin: [], domain: [], platform: [] };
  for (const tool of tools) grouped[toolGroup(tool)].push(tool);
  const ordered = ROOT_GROUP_ORDER.flatMap((group) => grouped[group].sort(byId));
  const room = Number.isNaN(scope.cap) ? 0 : Math.max(0, Math.floor(scope.cap));
  return { selected: ordered.slice(0, room), overCap: ordered.slice(room) };
}

export interface RootCapSummary {
  /** Registry tools the endpoint could serve (already servable). */
  servable: number;
  /** Registry tools advertised (own tools are outside the cap and not counted). */
  advertised: number;
  /** Registry tools left out because of the cap. */
  omitted: number;
  omittedByGroup: Record<ToolGroup, number>;
  cap: number;
}

/** What the cap did to a root plan, or `null` when it left nothing out. Feeds `mcp_server.root_cap_applied`. */
export function summariseRootCap(registryTools: ToolRegistryDocument[], plan: AdvertisementPlan, cap: number): RootCapSummary | null {
  const byToolId = new Map(registryTools.map((t) => [t.id, t] as const));
  const omittedByGroup: Record<ToolGroup, number> = { admin: 0, domain: 0, platform: 0 };
  let omitted = 0;
  for (const o of plan.omitted) {
    if (o.reason !== 'over-cap') continue;
    omitted++;
    const tool = byToolId.get(o.toolId);
    omittedByGroup[tool ? toolGroup(tool) : 'domain']++; // a plan only names tools it was given
  }
  if (omitted === 0) return null;
  return {
    servable: registryTools.length,
    advertised: plan.advertised.filter((a) => a.origin === 'registry').length,
    omitted,
    omittedByGroup,
    cap,
  };
}

/**
 * Full plan for an endpoint. `registryTools` are already servable and already filtered to the scope.
 * `ownTools` are tool-orchestrator's own tools (root only; pass `[]` for namespace scope).
 */
export function planAdvertisements(input: {
  scope: EndpointScope;
  registryTools: ToolRegistryDocument[];
  ownTools: { name: string; toolId?: string }[];
  /** Service the own tools belong to (qualifies their `bit.*` names). Defaults to `tool-orchestrator`. */
  ownService?: string;
}): AdvertisementPlan {
  const { selected, overCap } = selectForScope(input.registryTools, input.scope);
  const advertised: PlannedAdvertisement[] = [];
  const omitted: AdvertisementPlan['omitted'] = [];
  const taken = new Set<string>();

  for (const tool of selected) {
    const built = advertisedName(tool);
    if ('omitted' in built) {
      omitted.push({ toolId: tool.id, reason: built.omitted });
      continue;
    }
    if (!isValidAdvertisedName(built.name)) {
      omitted.push({ toolId: tool.id, reason: 'invalid-name' });
      continue;
    }
    if (taken.has(built.name)) {
      omitted.push({ toolId: tool.id, reason: 'duplicate-name' });
      continue;
    }
    taken.add(built.name);
    advertised.push({ name: built.name, toolId: tool.id, derivation: built.derivation, origin: 'registry' });
  }
  for (const tool of overCap) omitted.push({ toolId: tool.id, reason: 'over-cap' });

  if (input.scope.kind === 'root') {
    const registryIds = new Set(input.registryTools.map((t) => t.id));
    const ownService = input.ownService ?? OWN_SERVICE;
    for (const own of input.ownTools) {
      const { name, derivation } = ownToolAdvertisedName(own.name, ownService);
      // A registry tool that took the name, or whose ID is the name, wins (the rule the service has always applied).
      // An own tool that has a row is reported as omitted, so the explanation can say why it is not on root.
      if (taken.has(name) || registryIds.has(name)) {
        if (own.toolId !== undefined) omitted.push({ toolId: own.toolId, reason: 'duplicate-name' });
        continue;
      }
      taken.add(name);
      advertised.push({ name, ...(own.toolId !== undefined && { toolId: own.toolId }), derivation, origin: 'own' });
    }
  }

  return { advertised, omitted };
}
