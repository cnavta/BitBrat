/**
 * Registry identity carried on advertised tools (Sprint 75, technical-architecture.md section 5.2).
 *
 * tool-orchestrator asserts, in the `_meta` of every tool it advertises, which registry row the
 * advertised name belongs to. Consumers (admin-ui) read it with {@link readRegistryMeta} and never
 * derive identity by parsing a name.
 */
import { DERIVATIONS, type Derivation } from '../../types/tool-workbench';

/** Key under `tool._meta`. */
export const REGISTRY_META_KEY = 'bitbrat.ai/registry';

export interface RegistryMeta {
  toolId: string;
  derivation: Derivation;
}

/** Build the `_meta` object for `registerTool`. */
export function buildRegistryMeta(toolId: string, derivation: Derivation): Record<string, unknown> {
  return { [REGISTRY_META_KEY]: { toolId, derivation } satisfies RegistryMeta };
}

/**
 * Read the assertion from a tool's `_meta`. `'absent'`: no `_meta` or no key. `'malformed'`: the key
 * is present but is not `{ toolId: non-empty string, derivation: one of the known derivations }`.
 */
export function readRegistryMeta(meta: unknown): RegistryMeta | 'absent' | 'malformed' {
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return 'absent';
  if (!(REGISTRY_META_KEY in (meta as Record<string, unknown>))) return 'absent';
  const value = (meta as Record<string, unknown>)[REGISTRY_META_KEY];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'malformed';
  const { toolId, derivation } = value as Record<string, unknown>;
  if (typeof toolId !== 'string' || toolId.length === 0) return 'malformed';
  if (typeof derivation !== 'string' || !(DERIVATIONS as readonly string[]).includes(derivation)) return 'malformed';
  return { toolId, derivation: derivation as Derivation };
}
