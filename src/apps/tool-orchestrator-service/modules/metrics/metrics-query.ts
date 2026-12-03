/**
 * Tool metrics queries for the `tool.metrics` admin tool (Sprint 71, BL-012, D9).
 *
 * Sorting happens in memory: PostgresDocumentStore orders by `data->>'field'`, i.e. as TEXT, which is
 * wrong for numbers ('1000' < '200'). Aggregates are one row per executed tool, so the set is small.
 */

import type { ToolMetricsAggregate } from './tool-metrics-tracker';

export type MetricsSortField = 'errorRate' | 'p95LatencyMs';

export interface TopToolsQuery {
  sortBy: MetricsSortField;
  /** 'desc' = worst first (highest error rate / slowest). */
  order: 'asc' | 'desc';
  limit: number;
  /** Minimum executions in the current window for a tool to be ranked (avoids 1-sample noise). */
  minExecutions: number;
}

export const TOP_TOOLS_DEFAULTS: TopToolsQuery = { sortBy: 'errorRate', order: 'desc', limit: 10, minExecutions: 10 };
export const TOP_TOOLS_MAX_LIMIT = 50;

/** Rank aggregates by a current-window metric; ties broken by more executions, then toolId. */
export function selectTopTools(aggregates: ToolMetricsAggregate[], query: TopToolsQuery): ToolMetricsAggregate[] {
  const dir = query.order === 'asc' ? 1 : -1;
  return aggregates
    .filter((a) => (a.current?.totalExecutions ?? 0) >= query.minExecutions)
    .sort((a, b) =>
      dir * ((a.current[query.sortBy] ?? 0) - (b.current[query.sortBy] ?? 0))
      || (b.current.totalExecutions - a.current.totalExecutions)
      || a.toolId.localeCompare(b.toolId))
    .slice(0, Math.min(Math.max(1, query.limit), TOP_TOOLS_MAX_LIMIT));
}

/** Compact view for ranked lists (the 7-day history is available per tool). */
export function summarizeAggregate(a: ToolMetricsAggregate) {
  return {
    toolId: a.toolId,
    ...(a.origin && { origin: a.origin }),
    current: a.current,
    errorBreakdown: a.errorBreakdown.slice(0, 3),
    lastUpdated: a.lastUpdated,
  };
}
