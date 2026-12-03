/**
 * Sprint 71: numeric settings for Bit heartbeats, heartbeat monitoring and tool execution metrics.
 *
 * All settings are OPTIONAL env vars with code defaults. They are deliberately NOT listed under any
 * `architecture.yaml` `env:` list, because listed keys are required and a service exits when one is
 * missing (planning/sprint-71-ygjyxw/execution-plan.md D10). A malformed, negative or too-small value
 * falls back to the default with a warn log instead of failing startup.
 */

export interface NumericSettingSpec {
  /** Env var name. */
  name: string;
  defaultValue: number;
  /** Smallest accepted value (inclusive). Smaller values are invalid. */
  min: number;
  /** When true, `0` is accepted and means "disabled" (below `min` otherwise). */
  allowZero?: boolean;
}

/** Minimal logger surface so callers can pass a Bit logger or a test double. */
export interface WarnLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
}

export type EnvSource = Record<string, string | undefined>;

/** Heartbeat period of a Bit, in ms. `0` disables heartbeats. */
export const BIT_HEARTBEAT_INTERVAL_MS: NumericSettingSpec = {
  name: 'BIT_HEARTBEAT_INTERVAL_MS', defaultValue: 30_000, min: 1_000, allowZero: true,
};
/** Minimum silence before tool-orchestrator degrades a Bit; effective timeout is max(this, 3 × interval). */
export const BIT_HEARTBEAT_TIMEOUT_MS: NumericSettingSpec = {
  name: 'BIT_HEARTBEAT_TIMEOUT_MS', defaultValue: 90_000, min: 1_000,
};
/** How often tool-orchestrator's heartbeat monitor evaluates bit_registry. */
export const HEARTBEAT_CHECK_INTERVAL_MS: NumericSettingSpec = {
  name: 'HEARTBEAT_CHECK_INTERVAL_MS', defaultValue: 60_000, min: 1_000,
};
/** Minimum time between two aggregate recomputations of the same tool. */
export const TOOL_METRICS_AGGREGATE_INTERVAL_MS: NumericSettingSpec = {
  name: 'TOOL_METRICS_AGGREGATE_INTERVAL_MS', defaultValue: 60_000, min: 1_000,
};
/** Raw tool_execution_metrics rows older than this many days are pruned. */
export const TOOL_METRICS_RETENTION_DAYS: NumericSettingSpec = {
  name: 'TOOL_METRICS_RETENTION_DAYS', defaultValue: 30, min: 1,
};

/** Every Sprint 71 numeric setting (used by the architecture.yaml source guard and docs). */
export const SPRINT_71_NUMERIC_SETTINGS: readonly NumericSettingSpec[] = [
  BIT_HEARTBEAT_INTERVAL_MS,
  BIT_HEARTBEAT_TIMEOUT_MS,
  HEARTBEAT_CHECK_INTERVAL_MS,
  TOOL_METRICS_AGGREGATE_INTERVAL_MS,
  TOOL_METRICS_RETENTION_DAYS,
];

/**
 * Reads a numeric setting. Unset or empty means the default (silently). A value that is not a finite
 * integer, is negative, or is below `min` (except an allowed `0`) means the default plus a warn log.
 */
export function readNumericSetting(
  spec: NumericSettingSpec,
  env: EnvSource = process.env,
  logger?: WarnLogger,
): number {
  const raw = env[spec.name];
  if (raw === undefined || raw.trim() === '') return spec.defaultValue;
  const value = Number(raw.trim());
  const valid =
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    ((spec.allowZero && value === 0) || value >= spec.min);
  if (valid) return value;
  logger?.warn('config.numeric_setting.invalid', {
    setting: spec.name,
    value: raw,
    min: spec.min,
    zeroAllowed: !!spec.allowZero,
    usingDefault: spec.defaultValue,
  });
  return spec.defaultValue;
}

/**
 * Effective heartbeat timeout for one Bit: never shorter than three of its own heartbeat intervals,
 * so a Bit configured with a long interval is not degraded between two on-time heartbeats.
 */
export function effectiveHeartbeatTimeoutMs(baseTimeoutMs: number, heartbeatIntervalMs: number): number {
  return Math.max(baseTimeoutMs, 3 * heartbeatIntervalMs);
}

/** Floor for the heartbeat message TTL (Sprint 71, BL-018). */
export const HEARTBEAT_MESSAGE_TTL_FLOOR_MS = 300_000;

/**
 * How long the message bus keeps one heartbeat message, in whole seconds: max(5 min, 3 × interval).
 * A heartbeat only matters until tool-orchestrator reads it, normally within milliseconds. The TTL just
 * has to outlast an orchestrator restart, so the latest heartbeat of each Bit is still there when it
 * resumes. Without a TTL the JetStream stream would keep every heartbeat forever (REQ-018).
 */
export function heartbeatMessageTtlSeconds(heartbeatIntervalMs: number): number {
  return Math.ceil(Math.max(HEARTBEAT_MESSAGE_TTL_FLOOR_MS, 3 * heartbeatIntervalMs) / 1000);
}
