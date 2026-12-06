/**
 * Tool status policy (Sprint 71, BL-004).
 *
 * Pure functions, no I/O. Single place that decides:
 * 1. which lifecycle-driven status transitions are allowed (TRANSITIONS / canTransition),
 * 2. how a tool's status affects execution (executionPolicy, used by ToolGateway when
 *    tool.status.enforcement.enabled is on), and
 * 3. the complete `lifecycle` object written for each transition (lifecycleFor*).
 *
 * Design: planning/sprint-71-ygjyxw/execution-plan.md D1 (status model), D5 (recovery), D6 (execution).
 */

import type { ToolLifecycleInfo, ToolRegistryDocument, ToolStatus } from '../types';

/** Marker for tools deprecated because their source Bit published `stopped` (Sprint 70). */
export const DEPRECATED_BY_BIT_STOPPED = 'bit.stopped' as const;
/** Marker for tools degraded because their source Bit stopped heartbeating (Sprint 71). */
export const DEGRADED_BY_HEARTBEAT_TIMEOUT = 'heartbeat.timeout' as const;
/** Marker for tools degraded because the liveness probe could not reach their imported external server (Sprint 72, D10). */
export const DEGRADED_BY_EXTERNAL_UNREACHABLE = 'external.unreachable' as const;

export type DegradationMarker = typeof DEGRADED_BY_HEARTBEAT_TIMEOUT | typeof DEGRADED_BY_EXTERNAL_UNREACHABLE;

/** What caused a lifecycle-driven transition (mirrors ToolLifecycleTriggerV2 in src/types/events.ts). */
export type StatusTransitionTrigger =
  | 'bit.stopped' | 'bit.started' | 'bit.heartbeat' | 'heartbeat.timeout'
  | 'external.unreachable' | 'external.recovered';

export interface StatusTransition {
  from: ToolStatus;
  to: ToolStatus;
  trigger: StatusTransitionTrigger;
  /** Lifecycle marker the tool must carry for the transition to apply (recovery undoes only its own work). */
  requires?: { deprecatedBy?: typeof DEPRECATED_BY_BIT_STOPPED; degradedBy?: DegradationMarker };
}

/**
 * Every lifecycle-driven transition. Anything not listed is never performed by lifecycle handling.
 * `disabled` and non-lifecycle deprecations (e.g. cleanup.self-import) appear only as targets of admin
 * actions, so lifecycle events can never re-enable a tool an admin turned off.
 */
export const TRANSITIONS: readonly StatusTransition[] = [
  { from: 'active', to: 'degraded', trigger: 'heartbeat.timeout' },
  { from: 'degraded', to: 'active', trigger: 'bit.heartbeat', requires: { degradedBy: DEGRADED_BY_HEARTBEAT_TIMEOUT } },
  { from: 'degraded', to: 'active', trigger: 'bit.started', requires: { degradedBy: DEGRADED_BY_HEARTBEAT_TIMEOUT } },
  { from: 'active', to: 'deprecated', trigger: 'bit.stopped' },
  // A degraded Bit that then shuts down gracefully: its tools become temporarily unavailable.
  { from: 'degraded', to: 'deprecated', trigger: 'bit.stopped', requires: { degradedBy: DEGRADED_BY_HEARTBEAT_TIMEOUT } },
  { from: 'deprecated', to: 'active', trigger: 'bit.started', requires: { deprecatedBy: DEPRECATED_BY_BIT_STOPPED } },
  // Sprint 72 (D10): an imported external server stopped answering probes / answered again. Recovery
  // undoes only the probe's own degradation; deprecated and disabled tools never change.
  { from: 'active', to: 'degraded', trigger: 'external.unreachable' },
  { from: 'degraded', to: 'active', trigger: 'external.recovered', requires: { degradedBy: DEGRADED_BY_EXTERNAL_UNREACHABLE } },
];

type StatusCarrier = Pick<ToolRegistryDocument, 'status'> & { lifecycle?: ToolLifecycleInfo };

/** True when `tool` may move to `to` because of `trigger` (status and lifecycle marker both match). */
export function canTransition(tool: StatusCarrier, to: ToolStatus, trigger: StatusTransitionTrigger): boolean {
  return TRANSITIONS.some((t) =>
    t.from === tool.status &&
    t.to === to &&
    t.trigger === trigger &&
    (!t.requires?.deprecatedBy || tool.lifecycle?.deprecatedBy === t.requires.deprecatedBy) &&
    (!t.requires?.degradedBy || tool.lifecycle?.degradedBy === t.requires.degradedBy)
  );
}

// ---------------------------------------------------------------------------------------------
// Serving policy (what MCP clients see in tools/list)
// ---------------------------------------------------------------------------------------------

/**
 * Tools offered to MCP clients (tools/list). Served: `active`, `degraded`, and tools deprecated because
 * their Bit stopped. Hidden: `disabled`, and tools deprecated for any other reason (e.g. the self-import
 * cleanup); those stay in the registry and in `tool.list`.
 *
 * Temporarily unavailable tools stay visible because clients such as llm-bot list tools only when they
 * connect (no tools/list_changed is sent): hiding them left llm-bot with 74 of 278 tools after a staging
 * deploy (Sprint 70 BL-014). Execution, not listing, tells the caller a tool is unavailable (D6).
 */
export function isServableTool(tool: StatusCarrier): boolean {
  return (
    tool.status === 'active' ||
    tool.status === 'degraded' ||
    (tool.status === 'deprecated' && tool.lifecycle?.deprecatedBy === DEPRECATED_BY_BIT_STOPPED)
  );
}

// ---------------------------------------------------------------------------------------------
// Execution policy (D6)
// ---------------------------------------------------------------------------------------------

export type ToolUnavailableCode = 'TOOL_SOURCE_STOPPED' | 'TOOL_DEPRECATED' | 'TOOL_DISABLED';

export type ExecutionDecision =
  | { action: 'execute' }
  | { action: 'execute-with-warning'; reason: string }
  | { action: 'fail-fast'; code: ToolUnavailableCode; reason: string; message: string };

type PolicyInput = Pick<ToolRegistryDocument, 'id' | 'status'> & {
  lifecycle?: ToolLifecycleInfo;
  sourceMetadata?: ToolRegistryDocument['sourceMetadata'];
};

/**
 * How execution treats a tool, by status:
 * - active (or no status, legacy rows): execute.
 * - degraded: execute and warn; the Bit may still answer (it may only have missed heartbeats).
 * - deprecated by bit.stopped: fail fast; the source Bit's MCP client is disconnected, so a call
 *   would spend its retries and timeout and still fail.
 * - deprecated otherwise: fail fast (permanent).
 * - disabled: fail fast.
 * - unrecognized status: execute and warn (fail-open for data written by newer/older builds).
 * `message` is written for the LLM that called the tool: what happened and what to do instead.
 */
export function executionPolicy(tool: PolicyInput): ExecutionDecision {
  const source = tool.sourceMetadata?.mcpServer?.name;
  switch (tool.status) {
    case undefined:
    case 'active':
      return { action: 'execute' };
    case 'degraded':
      return {
        action: 'execute-with-warning',
        reason: tool.lifecycle?.degradedReason
          ?? (tool.lifecycle?.degradedBy === DEGRADED_BY_EXTERNAL_UNREACHABLE
            ? `External MCP server${source ? ` '${source}'` : ''} did not answer its liveness probes`
            : `Source service${source ? ` '${source}'` : ''} missed its heartbeats`),
      };
    case 'deprecated': {
      if (tool.lifecycle?.deprecatedBy === DEPRECATED_BY_BIT_STOPPED) {
        const reason = tool.lifecycle.deprecatedReason ?? 'Source Bit stopped';
        return {
          action: 'fail-fast',
          code: 'TOOL_SOURCE_STOPPED',
          reason,
          message:
            `Tool '${tool.id}' is temporarily unavailable: its source service` +
            `${source ? ` '${source}'` : ''} is stopped. It becomes available again when the service ` +
            'restarts. Try again later or use a different tool.',
        };
      }
      const reason = tool.lifecycle?.deprecatedReason ?? 'no reason recorded';
      return {
        action: 'fail-fast',
        code: 'TOOL_DEPRECATED',
        reason,
        message: `Tool '${tool.id}' is deprecated (${reason}) and cannot be executed. Use a different tool.`,
      };
    }
    case 'disabled':
      return {
        action: 'fail-fast',
        code: 'TOOL_DISABLED',
        reason: 'disabled by an administrator',
        message: `Tool '${tool.id}' is disabled by an administrator and cannot be executed. Use a different tool.`,
      };
    default:
      return { action: 'execute-with-warning', reason: `Unrecognized tool status '${String(tool.status)}'` };
  }
}

// ---------------------------------------------------------------------------------------------
// Complete lifecycle objects (shallow-merge safe)
//
// Stores merge documents shallowly (`data || $new`), so whatever `lifecycle` object is written REPLACES
// the stored one. Each helper starts from the previous object, removes only the markers of the state
// being left, and sets the markers of the state being entered. Unrelated fields (instanceId, the last
// reactivatedAt/recoveredAt, fields written by newer builds) are carried forward.
// ---------------------------------------------------------------------------------------------

const DEPRECATION_KEYS = ['deprecatedBy', 'deprecatedAt', 'deprecatedReason'] as const;
const DEGRADATION_KEYS = ['degradedBy', 'degradedAt', 'degradedReason'] as const;

function without(prev: ToolLifecycleInfo | undefined, keys: readonly string[]): ToolLifecycleInfo {
  const next: Record<string, unknown> = { ...(prev ?? {}) };
  for (const k of keys) delete next[k];
  return next as ToolLifecycleInfo;
}

export interface TransitionContext {
  /** ISO 8601 time of the transition. */
  at: string;
  /** Bit process instance that caused it (omit to keep the previous one). */
  instanceId?: string;
}

/** active|degraded -> deprecated because the source Bit stopped. */
export function lifecycleForBitStopped(
  prev: ToolLifecycleInfo | undefined,
  ctx: TransitionContext & { reason: string },
): ToolLifecycleInfo {
  return {
    ...without(prev, [...DEPRECATION_KEYS, ...DEGRADATION_KEYS]),
    deprecatedBy: DEPRECATED_BY_BIT_STOPPED,
    deprecatedAt: ctx.at,
    deprecatedReason: ctx.reason,
    ...(ctx.instanceId !== undefined && { instanceId: ctx.instanceId }),
  };
}

/** deprecated(bit.stopped) -> active because the source Bit restarted. */
export function lifecycleForReactivation(prev: ToolLifecycleInfo | undefined, ctx: TransitionContext): ToolLifecycleInfo {
  return {
    ...without(prev, [...DEPRECATION_KEYS, ...DEGRADATION_KEYS]),
    reactivatedAt: ctx.at,
    ...(ctx.instanceId !== undefined && { instanceId: ctx.instanceId }),
  };
}

/**
 * active -> degraded because the source Bit stopped heartbeating, or (Sprint 72, `by`
 * 'external.unreachable') because an imported external server stopped answering probes.
 */
export function lifecycleForDegradation(
  prev: ToolLifecycleInfo | undefined,
  ctx: TransitionContext & { reason: string; by?: DegradationMarker },
): ToolLifecycleInfo {
  return {
    ...without(prev, [...DEPRECATION_KEYS, ...DEGRADATION_KEYS]),
    degradedBy: ctx.by ?? DEGRADED_BY_HEARTBEAT_TIMEOUT,
    degradedAt: ctx.at,
    degradedReason: ctx.reason,
    ...(ctx.instanceId !== undefined && { instanceId: ctx.instanceId }),
  };
}

/** degraded -> active: the Bit heartbeated again or restarted, or (Sprint 72) a probe of the external server succeeded. */
export function lifecycleForRecovery(prev: ToolLifecycleInfo | undefined, ctx: TransitionContext): ToolLifecycleInfo {
  return {
    ...without(prev, DEGRADATION_KEYS),
    recoveredAt: ctx.at,
    ...(ctx.instanceId !== undefined && { instanceId: ctx.instanceId }),
  };
}
