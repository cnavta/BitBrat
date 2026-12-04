/**
 * Sprint 72 (BL-006): bookkeeping of the last import of an external server (service_registry
 * `lastImport`, written by tool-orchestrator's import handler). Carried through to discovery so rows
 * created by a later reconnect keep their import provenance.
 */
export interface McpServerImportInfo {
  correlationId: string;
  /** McpImportRequestedBy: { principal, connectionUserId, clientSource? }. */
  requestedBy?: { principal: string; connectionUserId: string; clientSource?: string };
  /** ISO 8601. */
  at: string;
  outcome?: 'completed' | 'failed';
}

export interface McpServerConfig {
  name: string;
  /**
   * Sprint 72 (D3, D5): 'external' for third-party servers imported through mcp.import.requested.v1.
   * External servers get the no-redirect transport, the address check before every connect, lenient
   * tool listing with toolFilter, and the external row identity. Default 'bit' (unchanged behavior).
   */
  kind?: 'bit' | 'external';
  /** Sprint 72: only these tool names are discovered (external servers). */
  toolFilter?: string[];
  /** Sprint 72: last import (external servers). */
  lastImport?: McpServerImportInfo;
  transport?: 'stdio' | 'sse' | 'inactive';
  url?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  requiredRoles?: string[];
  toolPrefix?: string;
  agentAllowlist?: string[];
  status?: 'active' | 'inactive';
  timeoutMs?: number;
  failureThreshold?: number;
  resetTimeoutMs?: number;
}

export interface SessionContext {
  userId?: string;
  roles: string[];
  agentName?: string;
  tenantId?: string;
}
