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
 * Advertised name of one registry tool, including the 128-character rule:
 *  1. `namespaces.join('.') + '.' + canonicalName`, or the canonical name when there is no namespace (`namespaced`);
 *  2. over 128 characters and with namespaces: each namespace reduced to its first character (`abbreviated`);
 *  3. still too long, or no namespace: that name cut to 120 characters plus `_` and the hash of the tool ID (`truncated`).
 */
export function advertisedName(
  tool: Pick<ToolRegistryDocument, 'id' | 'canonicalName' | 'namespaces'>,
): { name: string; derivation: Derivation } | { omitted: 'missing-canonical-name' } {
  if (!tool.canonicalName) return { omitted: 'missing-canonical-name' };
  const namespaces = tool.namespaces ?? [];
  const full = (namespaces.length > 0 ? `${namespaces.join('.')}.` : '') + tool.canonicalName;
  if (full.length <= MAX_TOOL_NAME_LENGTH) return { name: full, derivation: 'namespaced' };

  let base = tool.canonicalName;
  if (namespaces.length > 0) {
    const abbreviated = `${namespaces.map((ns) => ns.charAt(0)).join('.')}.${tool.canonicalName}`;
    if (abbreviated.length <= MAX_TOOL_NAME_LENGTH) return { name: abbreviated, derivation: 'abbreviated' };
    base = abbreviated;
  }
  return { name: `${base.substring(0, TRUNCATED_BASE_LENGTH)}_${toolNameHash(tool.id)}`, derivation: 'truncated' };
}

const isAdminTool = (t: ToolRegistryDocument): boolean =>
  !!t.canonicalName && (t.canonicalName.startsWith('tool.') || t.canonicalName.startsWith('model.') || t.canonicalName.startsWith('composition.'));
const isPlatformTool = (t: ToolRegistryDocument): boolean =>
  !!t.canonicalName && (t.canonicalName === 'bit' || t.canonicalName.startsWith('bit.'));

/**
 * Which tools an endpoint serves and in what order. Root: admin tools, then every platform (`bit.*`) tool,
 * then domain tools up to what is left under `cap`. A namespace endpoint serves what it is given, uncapped.
 * (Technical-architecture 5.3 changes the root order in a later backlog item; this is today's rule.)
 */
export function selectForScope(
  tools: ToolRegistryDocument[],
  scope: EndpointScope,
): { selected: ToolRegistryDocument[]; overCap: ToolRegistryDocument[] } {
  if (scope.kind === 'namespace') return { selected: [...tools], overCap: [] };
  const admin = tools.filter(isAdminTool);
  const platform = tools.filter((t) => !isAdminTool(t) && isPlatformTool(t));
  const domain = tools.filter((t) => !isAdminTool(t) && !isPlatformTool(t));
  const room = Math.max(0, scope.cap - admin.length - platform.length);
  return { selected: [...admin, ...platform, ...domain.slice(0, room)], overCap: domain.slice(room) };
}

/**
 * Full plan for an endpoint. `registryTools` are already servable and already filtered to the scope.
 * `ownTools` are tool-orchestrator's own tools (root only; pass `[]` for namespace scope).
 */
export function planAdvertisements(input: {
  scope: EndpointScope;
  registryTools: ToolRegistryDocument[];
  ownTools: { name: string; toolId?: string }[];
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
    for (const own of input.ownTools) {
      const name = sanitizeOwnToolName(own.name);
      // A registry tool that took the name, or whose ID is the name, wins (the rule the service has always applied).
      if (taken.has(name) || registryIds.has(name)) continue;
      taken.add(name);
      advertised.push({ name, ...(own.toolId !== undefined && { toolId: own.toolId }), derivation: 'bare', origin: 'own' });
    }
  }

  return { advertised, omitted };
}
