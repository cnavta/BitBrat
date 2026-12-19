/**
 * Tool Registry Document Types
 * Persistent tool metadata with RBAC configuration
 * Sprint 57: Foundation - tool-orchestrator with Persistent Registries
 */

export type ToolSource = 'internal' | 'mcp' | 'composition';

/**
 * Registry status of a tool.
 * - `active`: served and executed normally.
 * - `degraded` (Sprint 71): its source Bit stopped heartbeating without a `stopped` event. Still served
 *   and still executed (with a warning); restored when the Bit heartbeats again or restarts.
 * - `deprecated`: see `lifecycle.deprecatedBy`. `bit.stopped` is temporary (served, fails fast at
 *   execution, reactivated on restart); any other deprecation is permanent until an admin acts.
 * - `disabled`: turned off by an admin. Never changed by lifecycle handling.
 * The TA's `inactive` is `disabled`; its `removed` is a deleted row (planning/sprint-71-ygjyxw D1).
 */
export type ToolStatus = 'active' | 'degraded' | 'deprecated' | 'disabled';

/**
 * Lifecycle bookkeeping written by tool-orchestrator's Bit lifecycle handlers (Sprint 70) and heartbeat
 * monitor (Sprint 71). Lets recovery undo ONLY lifecycle-driven transitions (never manual/admin ones).
 *
 * Always written as a COMPLETE object (see modules/lifecycle/tool-status-policy.ts): stores merge
 * shallowly, so a partial `lifecycle` would silently drop the fields it leaves out.
 */
export interface ToolLifecycleInfo {
  /**
   * Why the tool was deprecated. `bit.stopped`: its source Bit stopped (reactivated on restart).
   * `cleanup.self-import`: a circular self-import row deprecated by a one-off data cleanup
   * (Sprint 70 BL-014); never reactivated. Cleared when the tool is reactivated.
   */
  deprecatedBy?: 'bit.stopped' | 'cleanup.self-import';
  deprecatedAt?: string;       // ISO 8601
  deprecatedReason?: string;   // e.g. 'Source Bit stopped: signal:SIGTERM'
  /**
   * Sprint 71: why the tool is degraded. `heartbeat.timeout`: its source Bit went silent. Cleared on
   * recovery (heartbeat from the same instance, or a restart).
   * Sprint 72 (D10): `external.unreachable`: the liveness probe could not reach the tool's imported
   * external MCP server; cleared when a probe succeeds again.
   */
  degradedBy?: 'heartbeat.timeout' | 'external.unreachable';
  degradedAt?: string;         // ISO 8601
  degradedReason?: string;     // e.g. 'No heartbeat from utility for 95s (timeout 90s)'
  /** Bit process instance that triggered the last lifecycle transition. */
  instanceId?: string;
  reactivatedAt?: string;      // ISO 8601, last deprecated -> active
  recoveredAt?: string;        // ISO 8601, last degraded -> active (Sprint 71)
}

export interface ToolSourceMetadata {
  mcpServer?: {
    name: string;
    version?: string;
  };
  /**
   * Sprint 72 (D5): present on rows of imported external MCP servers. `remoteName` is the tool's name on
   * the external server (tools/call uses it; canonicalName is `<server>.<remoteName>`).
   */
  external?: ExternalToolProvenance;
  bit?: {
    name: string;
    version?: string;
  };
  composition?: {
    toolIds: string[];
    strategy: 'sequential' | 'parallel' | 'conditional';
  };
}

export interface ExternalToolProvenance {
  remoteName: string;
  /** correlationId of the import request that created or last refreshed the row. */
  correlationId?: string;
  requestedBy?: { principal: string; connectionUserId: string; clientSource?: string };
  /** How the row was written: the import handler or a later discovery (reconnect). */
  importedVia: 'internal.mcp.import.requested.v1' | 'discovery';
  /** ISO 8601. */
  importedAt: string;
}

export interface ToolRBAC {
  userRoles: {
    required: string[];
    denied: string[];
  };
  modelRoles: {
    required: string[];
    denied: string[];
  };
  modelTiers: {
    allowed: string[];
    denied: string[];
  };
  minTrustThresholds?: {
    scope?: string; // Default: 'tool-use'
    reliability?: number; // 0-100
    fidelity?: number; // 0-100
    integrity?: number; // 0-100
    calibration?: number; // 0-100
  };
}

export interface ToolRetryPolicy {
  maxAttempts: number;
  backoffMs: number;
}

export interface ToolConfig {
  timeoutMs: number;
  retryPolicy: ToolRetryPolicy;
}

export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy';

export interface ToolHealth {
  status: HealthStatus;
  lastError?: string;
  lastErrorAt?: Date;
  lastInvocationAt?: Date;
  lastSuccessAt?: Date;
  consecutiveFailures?: number;
}

/**
 * Main tool registry document
 * Maps to platform_tool_registry PostgreSQL table
 */
export interface ToolRegistryDocument {
  id: string;
  canonicalName: string;
  description?: string;
  source: ToolSource;
  sourceMetadata: ToolSourceMetadata;
  inputSchema: any; // JSON Schema
  outputSchema?: any; // JSON Schema
  rbac: ToolRBAC;
  config: ToolConfig;
  health: ToolHealth;
  status: ToolStatus;
  tags: string[];
  category?: string;
  relatedTools: string[];
  namespaces?: string[]; // Sprint 67: Hierarchical namespace paths for tool categorization
  /**
   * Sprint 381: advertised-name override from the toolNamespaces mapping (`as:`, external tools only).
   * Absent or null (a cleared override): the name is the canonical name (`bit.*`: `<service>.<canonicalName>`).
   */
  advertisedName?: string | null;
  /**
   * Sprint 381 / sprint 380: `manual` when a person set this row's namespaces; the namespace sync then leaves
   * them alone (TA Q3: YAML seeds, a manual edit wins). Absent: namespaces follow architecture.yaml.
   */
  namespaceAssignment?: 'manual';
  lifecycle?: ToolLifecycleInfo; // Sprint 70: Bit lifecycle bookkeeping (see ToolLifecycleInfo)
  importedAt: Date;
  lastHealthCheckAt?: Date;
  lastUpdatedAt: Date;
}

/**
 * Tool query filters for registry searches
 */
export interface ToolQueryFilters {
  source?: ToolSource[];
  status?: ToolStatus[];
  category?: string;
  tags?: string[];
  namespaceFilter?: string[]; // Sprint 67: Filter by namespace paths (array-overlap)
  rbacFilter?: {
    userRoles?: string[];
    modelId?: string;
  };
}
