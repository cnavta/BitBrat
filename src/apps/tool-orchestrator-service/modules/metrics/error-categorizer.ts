/**
 * Error categorization for tool execution metrics (Sprint 71, BL-010).
 *
 * Maps an execution error to a small fixed set of categories so error breakdowns are comparable across
 * tools. Rules are checked in order and the first match wins. Order matters: a tool that ran and
 * reported failure ('MCP Tool Error: ...') is a tool_error even when its own text mentions a timeout or
 * a missing item.
 */

import { isToolUnavailableError } from '../gateway/tool-unavailable-error';

export type ErrorCategory =
  | 'tool_unavailable'   // status gate refusal, or no usable MCP connection to the source server
  | 'tool_error'         // the tool executed and returned isError
  | 'permission_denied'  // RBAC / auth
  | 'timeout'
  | 'network'
  | 'schema_validation'  // invalid arguments / params
  | 'not_found'          // tool, model, method or handler not found
  | 'unknown';

export const ERROR_CATEGORIES: readonly ErrorCategory[] = [
  'tool_unavailable', 'tool_error', 'permission_denied', 'timeout', 'network', 'schema_validation', 'not_found', 'unknown',
];

const RULES: ReadonlyArray<[ErrorCategory, RegExp]> = [
  ['tool_unavailable', /MCP client not found for server|MCP client manager not configured|not connected|client (is )?closed/i],
  ['tool_error', /^MCP Tool Error\b/],
  ['permission_denied', /access denied|forbidden|permission denied|unauthori[sz]ed|\b40[13]\b/i],
  ['timeout', /timed? ?out|timeout|aborted|AbortError|ETIMEDOUT|-32001/i],
  ['network', /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|socket hang up|fetch failed|network/i],
  ['schema_validation', /-32602|invalid (params|parameters|arguments|input)|validation|schema|ZodError|expected .+ received/i],
  ['not_found', /not found|-32601|unknown tool|no such tool/i],
];

/** Categorize an execution error (Error, string, or anything else). Never throws. */
export function categorizeError(err: unknown): ErrorCategory {
  if (isToolUnavailableError(err)) return 'tool_unavailable';
  const name = err && typeof err === 'object' ? String((err as { name?: unknown }).name ?? '') : '';
  if (name === 'AbortError') return 'timeout';
  if (name === 'ZodError') return 'schema_validation';
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  for (const [category, pattern] of RULES) {
    if (pattern.test(message)) return category;
  }
  return 'unknown';
}
