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

// ---------------------------------------------------------------------------------------------
// Sprint 72: external MCP server import settings (planning/sprint-72-5vrcoa/execution-plan.md D12).
// Optional tool-orchestrator env vars with code defaults, never listed under architecture.yaml `env:`.
// ---------------------------------------------------------------------------------------------

/** Upper bound for one import's connect-and-discover step (D8). */
export const MCP_IMPORT_TIMEOUT_MS: NumericSettingSpec = {
  name: 'MCP_IMPORT_TIMEOUT_MS', defaultValue: 30_000, min: 1_000,
};
/** Most tools one external server may contribute after filtering (D6); more fails with TOO_MANY_TOOLS. */
export const MCP_IMPORT_MAX_TOOLS: NumericSettingSpec = {
  name: 'MCP_IMPORT_MAX_TOOLS', defaultValue: 25, min: 1,
};
/** Import requests older than this (by ingress.ingressAt) are rejected as EXPIRED (D17). */
export const MCP_IMPORT_REQUEST_MAX_AGE_MS: NumericSettingSpec = {
  name: 'MCP_IMPORT_REQUEST_MAX_AGE_MS', defaultValue: 300_000, min: 1_000,
};
/** Liveness probe period for imported servers (D10). `0` disables the probe. */
export const EXTERNAL_MCP_PROBE_INTERVAL_MS: NumericSettingSpec = {
  name: 'EXTERNAL_MCP_PROBE_INTERVAL_MS', defaultValue: 60_000, min: 1_000, allowZero: true,
};
/** Consecutive failed probes before a server's tools are degraded (D10). */
export const EXTERNAL_MCP_PROBE_FAILURES: NumericSettingSpec = {
  name: 'EXTERNAL_MCP_PROBE_FAILURES', defaultValue: 3, min: 1,
};

/** Every Sprint 72 numeric setting (used by the architecture.yaml source guard and docs). */
export const SPRINT_72_NUMERIC_SETTINGS: readonly NumericSettingSpec[] = [
  MCP_IMPORT_TIMEOUT_MS,
  MCP_IMPORT_MAX_TOOLS,
  MCP_IMPORT_REQUEST_MAX_AGE_MS,
  EXTERNAL_MCP_PROBE_INTERVAL_MS,
  EXTERNAL_MCP_PROBE_FAILURES,
];

/** Env var holding the external MCP host allowlist (D3). */
export const EXTERNAL_MCP_ALLOWED_HOSTS = 'EXTERNAL_MCP_ALLOWED_HOSTS';

/** One parsed allowlist entry. */
export interface AllowedHostEntry {
  /** Normalized entry as written (lowercase, no trailing dot), e.g. '*.example.com' or 'mcp.example.com:8443'. */
  pattern: string;
  /** Host part without the '*.' prefix and port; IPv6 literals keep their brackets. */
  host: string;
  /** True for '*.domain': matches any subdomain of `host`, not `host` itself. */
  wildcard: boolean;
  /** When set, only this port matches; otherwise any port. */
  port?: number;
}

const HOSTNAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV6_LITERAL_RE = /^\[[0-9a-f:.]+\]$/;

function parseAllowedHostEntry(raw: string): AllowedHostEntry | null {
  let rest = raw.trim().toLowerCase();
  if (!rest) return null;
  let port: number | undefined;
  const portMatch = rest.match(/^(.*\]|[^:]*):(\d{1,5})$/);
  if (portMatch) {
    port = Number(portMatch[2]);
    if (port < 1 || port > 65535) return null;
    rest = portMatch[1];
  }
  const wildcard = rest.startsWith('*.');
  let host = wildcard ? rest.slice(2) : rest;
  if (host.endsWith('.')) host = host.slice(0, -1);
  const validHost = IPV6_LITERAL_RE.test(host) ? !wildcard : HOSTNAME_RE.test(host);
  // A wildcard needs at least two labels below it ('*.com' would allow a whole TLD).
  if (!validHost || (wildcard && !host.includes('.'))) return null;
  const pattern = `${wildcard ? '*.' : ''}${host}${port !== undefined ? `:${port}` : ''}`;
  return { pattern, host, wildcard, ...(port !== undefined && { port }) };
}

/**
 * Parses EXTERNAL_MCP_ALLOWED_HOSTS: a comma list of exact hosts, '*.domain' or 'host:port'. Unset or
 * empty means an empty list (every import is rejected, deny by default). Invalid entries, including a
 * bare '*', a '*.tld' wildcard, URLs and paths, are dropped with one warn log each. Duplicates are removed.
 * Always-denied targets (loopback, link-local, Bit hosts) are the import policy's job, not this parser's.
 */
export function readAllowedHosts(env: EnvSource = process.env, logger?: WarnLogger): AllowedHostEntry[] {
  const raw = env[EXTERNAL_MCP_ALLOWED_HOSTS];
  if (raw === undefined || raw.trim() === '') return [];
  const out: AllowedHostEntry[] = [];
  for (const part of raw.split(',')) {
    if (part.trim() === '') continue;
    const entry = parseAllowedHostEntry(part);
    if (!entry) {
      logger?.warn('config.allowed_hosts.invalid_entry', { setting: EXTERNAL_MCP_ALLOWED_HOSTS, entry: part.trim() });
      continue;
    }
    if (!out.some((e) => e.pattern === entry.pattern)) out.push(entry);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Sprint 74: Bit shutdown (planning/sprint-74-825vr9/execution-plan.md D3).
// Optional env var with a code default, never listed under architecture.yaml `env:`.
// ---------------------------------------------------------------------------------------------

/**
 * How long a Bit may spend in close() after SIGTERM/SIGINT before it exits with code 1.
 * The default stays below Docker's 10 s stop grace period, so a hung shutdown ends as a logged
 * exit 1 instead of an unlogged SIGKILL (exit 137).
 */
export const BIT_SHUTDOWN_TIMEOUT_MS: NumericSettingSpec = {
  name: 'BIT_SHUTDOWN_TIMEOUT_MS', defaultValue: 8_000, min: 100,
};

/**
 * How long close() waits for open HTTP connections to finish before it destroys them. Fixed, not
 * configurable: it only has to cover a response that is already being written.
 */
export const HTTP_CLOSE_GRACE_MS = 1_500;
