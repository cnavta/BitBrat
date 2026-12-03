/**
 * ToolMetricsTracker (Sprint 71, BL-010)
 *
 * Records one row per tool execution outcome and maintains per-tool aggregates for future LLM-driven
 * tool selection (error rates now and historically, latency percentiles, error breakdown).
 *
 * Design (planning/sprint-71-ygjyxw/execution-plan.md D8):
 * - recordExecution writes one tool_execution_metrics row and NEVER rejects; callers fire and forget.
 *   Tool arguments and results are never stored; errorMessage is truncated to 500 characters.
 * - Aggregates are NOT recomputed per execution. Recorded tools join a dirty set, and a timer recomputes
 *   each dirty tool at most once per TOOL_METRICS_AGGREGATE_INTERVAL_MS. getAggregate recomputes on read
 *   when the stored aggregate is missing, stale, or its tool is dirty.
 * - DocumentStore has no aggregate API, so aggregation runs in memory over one bounded query per tool
 *   (7 UTC days, newest first, capped at maxRowsPerAggregate).
 * - errorRate = (error + unavailable) / (success + error + unavailable). RBAC denials are counted
 *   (deniedCount) but excluded: they say nothing about the tool's reliability. Latency statistics use
 *   executions that actually ran (success + error); fail-fast refusals would skew them toward zero.
 * - Percentiles use the nearest-rank method. Historic data is 7 UTC daily buckets (oldest first,
 *   today last, empty days included). errorBreakdown covers the same 7 days.
 * - Raw rows older than TOOL_METRICS_RETENTION_DAYS are pruned daily in pages via batch delete.
 */

import { randomUUID } from 'crypto';
import type { BatchOperation, IDocumentStore } from '../../../../common/persistence/interfaces';
import { categorizeError, type ErrorCategory } from './error-categorizer';

export const TOOL_EXECUTION_METRICS_COLLECTION = 'tool_execution_metrics';
export const TOOL_METRICS_AGGREGATES_COLLECTION = 'tool_metrics_aggregates';

export const ERROR_MESSAGE_MAX_LENGTH = 500;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const HISTORIC_DAYS = 7;

export type ExecutionOutcome = 'success' | 'error' | 'denied' | 'unavailable';

/** One raw row in tool_execution_metrics (TA App. A.3.1 plus `outcome`). */
export interface ToolExecutionMetric {
  toolId: string;
  /** Registry status at execution time (active, degraded, deprecated, disabled). */
  toolStatus: string;
  /** Source server (sourceMetadata.mcpServer.name) when known. */
  origin?: string;
  outcome: ExecutionOutcome;
  success: boolean;
  latencyMs: number;
  errorType?: ErrorCategory;
  errorMessage?: string;
  timestamp: string;
  metadata?: { userId?: string; correlationId?: string; modelId?: string };
}

export interface RecordExecutionInput {
  toolId: string;
  toolStatus?: string;
  origin?: string;
  outcome: ExecutionOutcome;
  latencyMs: number;
  /** The thrown error for error/denied/unavailable outcomes (categorized and truncated here). */
  error?: unknown;
  /** Explicit category (e.g. tool_error for a result with isError and no thrown error). */
  errorType?: ErrorCategory;
  userId?: string;
  correlationId?: string;
  modelId?: string;
}

export interface ToolMetricsWindow {
  /** success + error + unavailable (denials excluded). */
  totalExecutions: number;
  successCount: number;
  /** error + unavailable. */
  failureCount: number;
  unavailableCount: number;
  deniedCount: number;
  /** failureCount / totalExecutions; 0 when there were no executions. */
  errorRate: number;
  avgLatencyMs: number;
}

export interface ToolMetricsCurrentWindow extends ToolMetricsWindow {
  p50LatencyMs: number;
  p95LatencyMs: number;
  p99LatencyMs: number;
  windowStart: string;
  windowEnd: string;
}

export interface ToolMetricsDailyBucket extends ToolMetricsWindow {
  date: string; // YYYY-MM-DD (UTC)
}

export interface ToolMetricsAggregate {
  toolId: string;
  origin?: string;
  /** Rolling 1-hour window ending at lastUpdated. */
  current: ToolMetricsCurrentWindow;
  /** 7 UTC days, oldest first; today (partial) last. */
  historic: ToolMetricsDailyBucket[];
  /** Failure categories over the 7-day window, most frequent first. */
  errorBreakdown: Array<{ errorType: string; count: number; percentage: number }>;
  /** Raw rows considered (7-day window). */
  sampleSize: number;
  /** True when the 7-day window held more rows than maxRowsPerAggregate (oldest rows ignored). */
  truncated: boolean;
  lastUpdated: string;
}

interface Logger {
  info: (msg: string, ctx?: Record<string, unknown>) => void;
  warn: (msg: string, ctx?: Record<string, unknown>) => void;
  debug: (msg: string, ctx?: Record<string, unknown>) => void;
  error: (msg: string, ctx?: Record<string, unknown>) => void;
}

export interface ToolMetricsTrackerDeps {
  store: IDocumentStore;
  logger: Logger;
  /** TOOL_METRICS_AGGREGATE_INTERVAL_MS. */
  aggregateIntervalMs: number;
  /** TOOL_METRICS_RETENTION_DAYS. */
  retentionDays: number;
  now?: () => Date;
  /** Cap on raw rows loaded per aggregate recomputation (default 20000). */
  maxRowsPerAggregate?: number;
  /** Rows deleted per prune page (default 500). */
  prunePageSize?: number;
  /** Max pages per prune run (default 200); the next run continues. */
  maxPrunePages?: number;
  /** Delay before the first prune after start() (default 5 minutes). */
  firstPruneDelayMs?: number;
}

// ---------------------------------------------------------------------------------------------
// Pure aggregation (exported for tests)
// ---------------------------------------------------------------------------------------------

/** Nearest-rank percentile of an ascending-sorted array (0 for an empty array). */
export function nearestRank(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const rank = Math.max(1, Math.ceil((p / 100) * sortedAsc.length));
  return sortedAsc[Math.min(rank, sortedAsc.length) - 1];
}

const round = (n: number, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits;

function summarize(rows: ToolExecutionMetric[]): ToolMetricsWindow & { latencies: number[] } {
  let successCount = 0, errorCount = 0, unavailableCount = 0, deniedCount = 0;
  const latencies: number[] = [];
  for (const r of rows) {
    if (r.outcome === 'success') successCount++;
    else if (r.outcome === 'error') errorCount++;
    else if (r.outcome === 'unavailable') unavailableCount++;
    else if (r.outcome === 'denied') deniedCount++;
    if ((r.outcome === 'success' || r.outcome === 'error') && Number.isFinite(r.latencyMs)) latencies.push(r.latencyMs);
  }
  const failureCount = errorCount + unavailableCount;
  const totalExecutions = successCount + failureCount;
  latencies.sort((a, b) => a - b);
  const avg = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
  return {
    totalExecutions,
    successCount,
    failureCount,
    unavailableCount,
    deniedCount,
    errorRate: totalExecutions ? round(failureCount / totalExecutions) : 0,
    avgLatencyMs: round(avg, 1),
    latencies,
  };
}

const utcDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const startOfUtcDay = (ms: number) => Date.parse(`${utcDate(ms)}T00:00:00.000Z`);

/** Start of the oldest daily bucket (UTC midnight, 6 days before today). */
export function historicWindowStart(nowMs: number): number {
  return startOfUtcDay(nowMs) - (HISTORIC_DAYS - 1) * DAY_MS;
}

/** Compute a tool's aggregate from its raw rows (any order; rows outside the 7-day window are ignored). */
export function computeAggregate(
  toolId: string,
  rows: ToolExecutionMetric[],
  nowMs: number,
  opts: { truncated?: boolean } = {},
): ToolMetricsAggregate {
  const windowStartMs = historicWindowStart(nowMs);
  const inWindow = rows.filter((r) => {
    const t = Date.parse(r.timestamp);
    return t >= windowStartMs && t <= nowMs;
  });

  const currentStartMs = nowMs - HOUR_MS;
  const cur = summarize(inWindow.filter((r) => Date.parse(r.timestamp) > currentStartMs));
  const { latencies, ...curCounts } = cur;

  const historic: ToolMetricsDailyBucket[] = [];
  for (let d = 0; d < HISTORIC_DAYS; d++) {
    const dayStart = windowStartMs + d * DAY_MS;
    const { latencies: _l, ...counts } = summarize(inWindow.filter((r) => {
      const t = Date.parse(r.timestamp);
      return t >= dayStart && t < dayStart + DAY_MS;
    }));
    historic.push({ date: utcDate(dayStart), ...counts });
  }

  const failures = inWindow.filter((r) => r.outcome === 'error' || r.outcome === 'unavailable');
  const byType = new Map<string, number>();
  for (const f of failures) byType.set(f.errorType ?? 'unknown', (byType.get(f.errorType ?? 'unknown') ?? 0) + 1);
  const errorBreakdown = [...byType.entries()]
    .map(([errorType, count]) => ({ errorType, count, percentage: round((count / failures.length) * 100, 2) }))
    .sort((a, b) => b.count - a.count || a.errorType.localeCompare(b.errorType));

  const origin = inWindow.find((r) => r.origin)?.origin;
  return {
    toolId,
    ...(origin && { origin }),
    current: {
      ...curCounts,
      p50LatencyMs: nearestRank(latencies, 50),
      p95LatencyMs: nearestRank(latencies, 95),
      p99LatencyMs: nearestRank(latencies, 99),
      windowStart: new Date(currentStartMs).toISOString(),
      windowEnd: new Date(nowMs).toISOString(),
    },
    historic,
    errorBreakdown,
    sampleSize: inWindow.length,
    truncated: !!opts.truncated,
    lastUpdated: new Date(nowMs).toISOString(),
  };
}

// ---------------------------------------------------------------------------------------------
// Tracker
// ---------------------------------------------------------------------------------------------

export class ToolMetricsTracker {
  private readonly now: () => Date;
  private readonly maxRows: number;
  private readonly prunePageSize: number;
  private readonly maxPrunePages: number;
  private readonly dirty = new Set<string>();
  private readonly lastComputedMs = new Map<string, number>();
  private aggregateTimer?: NodeJS.Timeout;
  private pruneTimer?: NodeJS.Timeout;
  private firstPruneTimer?: NodeJS.Timeout;
  private flushing = false;
  private pruning = false;

  constructor(private readonly deps: ToolMetricsTrackerDeps) {
    this.now = deps.now ?? (() => new Date());
    this.maxRows = deps.maxRowsPerAggregate ?? 20_000;
    this.prunePageSize = deps.prunePageSize ?? 500;
    this.maxPrunePages = deps.maxPrunePages ?? 200;
  }

  /** Start the aggregation and daily retention timers (idempotent; all unref'd). */
  start(): void {
    if (this.aggregateTimer) return;
    this.aggregateTimer = setInterval(() => { void this.flushDirty(); }, this.deps.aggregateIntervalMs);
    this.aggregateTimer.unref?.();
    this.firstPruneTimer = setTimeout(() => { void this.pruneOnce(); }, this.deps.firstPruneDelayMs ?? 300_000);
    this.firstPruneTimer.unref?.();
    this.pruneTimer = setInterval(() => { void this.pruneOnce(); }, DAY_MS);
    this.pruneTimer.unref?.();
    this.deps.logger.info('tool_metrics.started', {
      aggregateIntervalMs: this.deps.aggregateIntervalMs,
      retentionDays: this.deps.retentionDays,
    });
  }

  /** Stop all timers (idempotent). In-flight work finishes on its own. */
  stop(): void {
    for (const t of [this.aggregateTimer, this.pruneTimer]) if (t) clearInterval(t);
    if (this.firstPruneTimer) clearTimeout(this.firstPruneTimer);
    this.aggregateTimer = this.pruneTimer = this.firstPruneTimer = undefined;
  }

  isRunning(): boolean {
    return !!this.aggregateTimer;
  }

  /** Tools waiting for an aggregate recomputation (for tests and diagnostics). */
  dirtyTools(): string[] {
    return [...this.dirty];
  }

  /**
   * Record one execution outcome. Never rejects: a failed write is logged at warn and dropped, so
   * metrics can never change a tool result.
   */
  async recordExecution(input: RecordExecutionInput): Promise<void> {
    try {
      const failed = input.outcome !== 'success';
      const message = failed && input.error !== undefined
        ? (input.error instanceof Error ? input.error.message : String(input.error))
        : undefined;
      const metadata = {
        ...(input.userId && { userId: input.userId }),
        ...(input.correlationId && { correlationId: input.correlationId }),
        ...(input.modelId && { modelId: input.modelId }),
      };
      const row: ToolExecutionMetric = {
        toolId: input.toolId,
        toolStatus: input.toolStatus ?? 'unknown',
        ...(input.origin && { origin: input.origin }),
        outcome: input.outcome,
        success: !failed,
        latencyMs: Math.max(0, Math.round(input.latencyMs)),
        ...(failed && { errorType: input.errorType ?? this.categorize(input) }),
        ...(message !== undefined && { errorMessage: message.slice(0, ERROR_MESSAGE_MAX_LENGTH) }),
        timestamp: this.now().toISOString(),
        ...(Object.keys(metadata).length > 0 && { metadata }),
      };
      await this.deps.store.set(TOOL_EXECUTION_METRICS_COLLECTION, randomUUID(), row);
      this.dirty.add(input.toolId);
    } catch (err) {
      this.deps.logger.warn('tool_metrics.record_failed', {
        toolId: input.toolId,
        outcome: input.outcome,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Category for a failed outcome; denials that match no rule are permission_denied. */
  private categorize(input: RecordExecutionInput): ErrorCategory {
    const category = categorizeError(input.error);
    return category === 'unknown' && input.outcome === 'denied' ? 'permission_denied' : category;
  }

  /**
   * Recompute dirty tools whose aggregate is older than the aggregate interval (timer callback).
   * Tools computed too recently stay dirty for a later tick. Never throws; runs never overlap.
   * @returns the number of tools recomputed.
   */
  async flushDirty(): Promise<number> {
    if (this.flushing) return 0;
    this.flushing = true;
    let recomputed = 0;
    try {
      const nowMs = this.now().getTime();
      for (const toolId of [...this.dirty]) {
        const last = this.lastComputedMs.get(toolId);
        if (last !== undefined && nowMs - last < this.deps.aggregateIntervalMs) continue;
        try {
          await this.recomputeAggregate(toolId);
          recomputed++;
        } catch (err) {
          this.deps.logger.warn('tool_metrics.aggregate_failed', {
            toolId, error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return recomputed;
    } finally {
      this.flushing = false;
    }
  }

  /** Recompute and store one tool's aggregate from its raw rows (one bounded query). */
  async recomputeAggregate(toolId: string): Promise<ToolMetricsAggregate> {
    const nowMs = this.now().getTime();
    // Clear before reading: an execution recorded during the query re-marks the tool dirty.
    this.dirty.delete(toolId);
    this.lastComputedMs.set(toolId, nowMs);
    const rows = await this.deps.store.query<ToolExecutionMetric>(TOOL_EXECUTION_METRICS_COLLECTION, {
      filters: [
        { field: 'toolId', operator: '==', value: toolId },
        { field: 'timestamp', operator: '>=', value: new Date(historicWindowStart(nowMs)).toISOString() },
      ],
      orderBy: { field: 'timestamp', direction: 'desc' }, // ISO text order is chronological
      limit: this.maxRows,
    });
    const aggregate = computeAggregate(toolId, rows, nowMs, { truncated: rows.length >= this.maxRows });
    await this.deps.store.set(TOOL_METRICS_AGGREGATES_COLLECTION, toolId, aggregate);
    this.deps.logger.debug('tool_metrics.aggregate_recomputed', {
      toolId, sampleSize: aggregate.sampleSize, errorRate: aggregate.current.errorRate, truncated: aggregate.truncated,
    });
    return aggregate;
  }

  /**
   * A tool's aggregate, recomputed first when it is missing, older than the aggregate interval, or the
   * tool has unaggregated executions. Returns null when the tool has no recorded executions.
   */
  async getAggregate(toolId: string): Promise<ToolMetricsAggregate | null> {
    const stored = await this.deps.store.get<ToolMetricsAggregate>(TOOL_METRICS_AGGREGATES_COLLECTION, toolId);
    const fresh = stored
      && !this.dirty.has(toolId)
      && this.now().getTime() - Date.parse(stored.lastUpdated) < this.deps.aggregateIntervalMs;
    if (fresh) return stored;
    const aggregate = await this.recomputeAggregate(toolId);
    return aggregate.sampleSize > 0 || stored ? aggregate : null;
  }

  /** All stored aggregates (no recomputation). */
  async listAggregates(): Promise<ToolMetricsAggregate[]> {
    return this.deps.store.query<ToolMetricsAggregate>(TOOL_METRICS_AGGREGATES_COLLECTION, {});
  }

  /** Current (1-hour) error rate, or null when the tool has no recorded executions. */
  async getCurrentErrorRate(toolId: string): Promise<number | null> {
    const aggregate = await this.getAggregate(toolId);
    return aggregate ? aggregate.current.errorRate : null;
  }

  /** Daily error rates for the last 7 UTC days (oldest first), or [] when nothing was recorded. */
  async getHistoricErrorRates(toolId: string): Promise<Array<{ date: string; errorRate: number; totalExecutions: number }>> {
    const aggregate = await this.getAggregate(toolId);
    return aggregate
      ? aggregate.historic.map((b) => ({ date: b.date, errorRate: b.errorRate, totalExecutions: b.totalExecutions }))
      : [];
  }

  /**
   * Delete raw rows older than the retention window, in pages of prunePageSize, up to maxPrunePages
   * per run. Never throws; runs never overlap.
   * @returns the number of rows deleted.
   */
  async pruneOnce(): Promise<number> {
    if (this.pruning) return 0;
    this.pruning = true;
    let deleted = 0;
    try {
      const cutoff = new Date(this.now().getTime() - this.deps.retentionDays * DAY_MS).toISOString();
      for (let page = 0; page < this.maxPrunePages; page++) {
        const old = await this.deps.store.query<ToolExecutionMetric & { id: string }>(TOOL_EXECUTION_METRICS_COLLECTION, {
          filters: [{ field: 'timestamp', operator: '<', value: cutoff }],
          limit: this.prunePageSize,
        });
        if (old.length === 0) break;
        await this.deps.store.batch(old.map((r): BatchOperation => ({
          type: 'delete', collection: TOOL_EXECUTION_METRICS_COLLECTION, id: r.id,
        })));
        deleted += old.length;
        if (old.length < this.prunePageSize) break;
      }
      if (deleted > 0) this.deps.logger.info('tool_metrics.pruned', { deleted, cutoff });
      return deleted;
    } catch (err) {
      this.deps.logger.warn('tool_metrics.prune_failed', { deleted, error: err instanceof Error ? err.message : String(err) });
      return deleted;
    } finally {
      this.pruning = false;
    }
  }
}
