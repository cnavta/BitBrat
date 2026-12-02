/**
 * ToolMetricsTracker (Sprint 71, BL-010, D8): recording, aggregation math, dirty-set throttling,
 * read-through recomputation, retention paging, timers.
 */
import {
  ToolMetricsTracker,
  computeAggregate,
  nearestRank,
  historicWindowStart,
  TOOL_EXECUTION_METRICS_COLLECTION,
  TOOL_METRICS_AGGREGATES_COLLECTION,
  type ToolExecutionMetric,
} from '../tool-metrics-tracker';
import { ToolUnavailableError } from '../../gateway/tool-unavailable-error';
import { FakeDocumentStore } from '../../lifecycle/__fixtures__/fake-document-store';

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function row(over: Partial<ToolExecutionMetric> & { atMs?: number }): ToolExecutionMetric {
  const { atMs, ...rest } = over;
  return {
    toolId: 'mcp:a', toolStatus: 'active', origin: 'utility', outcome: 'success', success: true, latencyMs: 100,
    timestamp: iso(atMs ?? NOW - 60_000), ...rest,
  };
}

describe('nearestRank', () => {
  it('uses the nearest-rank method', () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    expect([nearestRank(v, 50), nearestRank(v, 95), nearestRank(v, 99)]).toEqual([50, 95, 99]);
    expect(nearestRank([7], 99)).toBe(7);
    expect(nearestRank([], 50)).toBe(0);
    expect(nearestRank([10, 20, 30, 40], 50)).toBe(20);
    expect(nearestRank([10, 20, 30, 40], 95)).toBe(40);
  });
});

describe('computeAggregate (D8 math)', () => {
  it('40 successes + 10 failures -> errorRate 0.2, breakdown, nearest-rank percentiles', () => {
    const rows = [
      ...Array.from({ length: 40 }, (_, i) => row({ latencyMs: i + 1 })),            // 1..40
      ...Array.from({ length: 6 }, (_, i) => row({ outcome: 'error', success: false, latencyMs: 41 + i, errorType: 'timeout' })),
      ...Array.from({ length: 4 }, (_, i) => row({ outcome: 'error', success: false, latencyMs: 47 + i, errorType: 'tool_error' })),
    ];
    const a = computeAggregate('mcp:a', rows, NOW);
    expect(a.current).toMatchObject({
      totalExecutions: 50, successCount: 40, failureCount: 10, unavailableCount: 0, deniedCount: 0, errorRate: 0.2,
      p50LatencyMs: 25, p95LatencyMs: 48, p99LatencyMs: 50, avgLatencyMs: 25.5,
      windowStart: iso(NOW - 3_600_000), windowEnd: iso(NOW),
    });
    expect(a.errorBreakdown).toEqual([
      { errorType: 'timeout', count: 6, percentage: 60 },
      { errorType: 'tool_error', count: 4, percentage: 40 },
    ]);
    expect(a.historic).toHaveLength(7);
    expect(a.historic[6]).toMatchObject({ date: '2026-12-02', totalExecutions: 50, errorRate: 0.2 });
    expect(a).toMatchObject({ toolId: 'mcp:a', origin: 'utility', sampleSize: 50, truncated: false, lastUpdated: iso(NOW) });
  });

  it('counts denials but excludes them from errorRate and latency; unavailable counts as failure', () => {
    const rows = [
      row({}), row({}), row({}),
      row({ outcome: 'unavailable', success: false, latencyMs: 0, errorType: 'tool_unavailable' }),
      row({ outcome: 'denied', success: false, latencyMs: 1, errorType: 'permission_denied' }),
      row({ outcome: 'denied', success: false, latencyMs: 1, errorType: 'permission_denied' }),
    ];
    const a = computeAggregate('mcp:a', rows, NOW);
    expect(a.current).toMatchObject({ totalExecutions: 4, successCount: 3, failureCount: 1, unavailableCount: 1, deniedCount: 2, errorRate: 0.25 });
    expect(a.current.p50LatencyMs).toBe(100); // unavailable (0 ms) and denied excluded from latency
    expect(a.errorBreakdown).toEqual([{ errorType: 'tool_unavailable', count: 1, percentage: 100 }]);
  });

  it('builds 7 UTC daily buckets (oldest first, empty days zero) and a 1-hour current window', () => {
    const rows = [
      row({ atMs: NOW - 30 * 60_000 }),                                                        // today, current hour
      row({ atMs: NOW - 2 * 3_600_000, outcome: 'error', success: false, errorType: 'network' }), // today, not current
      row({ atMs: Date.parse('2026-11-30T23:59:59.000Z') }),                                   // 2 days ago
      row({ atMs: Date.parse('2026-11-26T00:00:00.000Z') }),                                   // oldest bucket start
      row({ atMs: Date.parse('2026-11-25T23:59:59.999Z') }),                                   // outside the window
    ];
    const a = computeAggregate('mcp:a', rows, NOW);
    expect(a.historic.map((b) => b.date)).toEqual(['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
    expect(a.historic.map((b) => b.totalExecutions)).toEqual([1, 0, 0, 0, 1, 0, 2]);
    expect(a.historic[6].errorRate).toBe(0.5);
    expect(a.historic[1]).toMatchObject({ totalExecutions: 0, errorRate: 0, avgLatencyMs: 0 });
    expect(a.current.totalExecutions).toBe(1);
    expect(a.sampleSize).toBe(4);
    expect(historicWindowStart(NOW)).toBe(Date.parse('2026-11-26T00:00:00.000Z'));
  });

  it('empty input yields zeros, not NaN', () => {
    const a = computeAggregate('mcp:a', [], NOW);
    expect(a.current).toMatchObject({ totalExecutions: 0, errorRate: 0, avgLatencyMs: 0, p95LatencyMs: 0 });
    expect(a.errorBreakdown).toEqual([]);
  });
});

describe('ToolMetricsTracker', () => {
  let store: FakeDocumentStore;
  let nowMs: number;
  let logger: { info: jest.Mock; warn: jest.Mock; debug: jest.Mock; error: jest.Mock };
  let tracker: ToolMetricsTracker;
  const rows = () => [...(store.collections.get(TOOL_EXECUTION_METRICS_COLLECTION)?.values() ?? [])] as ToolExecutionMetric[];

  beforeEach(() => {
    nowMs = NOW;
    store = new FakeDocumentStore();
    logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
    tracker = new ToolMetricsTracker({ store, logger, aggregateIntervalMs: 60_000, retentionDays: 30, now: () => new Date(nowMs), prunePageSize: 500 });
  });
  afterEach(() => tracker.stop());

  describe('recordExecution', () => {
    it('stores one row with status, origin, outcome, latency and metadata (no args or results)', async () => {
      await tracker.recordExecution({ toolId: 'mcp:a', toolStatus: 'degraded', origin: 'utility', outcome: 'success', latencyMs: 12.6, userId: 'u', correlationId: 'c', modelId: 'm' });
      expect(rows()).toEqual([{
        toolId: 'mcp:a', toolStatus: 'degraded', origin: 'utility', outcome: 'success', success: true, latencyMs: 13,
        timestamp: iso(NOW), metadata: { userId: 'u', correlationId: 'c', modelId: 'm' },
      }]);
      expect(tracker.dirtyTools()).toEqual(['mcp:a']);
    });

    it('categorizes failures and truncates errorMessage to 500 characters', async () => {
      await tracker.recordExecution({ toolId: 'mcp:a', outcome: 'error', latencyMs: 5, error: new Error(`MCP Tool Error: ${'x'.repeat(1000)}`) });
      await tracker.recordExecution({ toolId: 'mcp:a', outcome: 'unavailable', latencyMs: 0, error: new ToolUnavailableError('mcp:a', 'TOOL_DISABLED', 'disabled', 'r', 'disabled') });
      await tracker.recordExecution({ toolId: 'mcp:a', outcome: 'denied', latencyMs: 1, error: new Error('Access denied: nope') });
      const [e, u, d] = rows();
      expect(e).toMatchObject({ success: false, errorType: 'tool_error', toolStatus: 'unknown' });
      expect(e.errorMessage).toHaveLength(500);
      expect(u).toMatchObject({ outcome: 'unavailable', errorType: 'tool_unavailable', errorMessage: 'disabled' });
      expect(d).toMatchObject({ outcome: 'denied', errorType: 'permission_denied' });
      expect(e).not.toHaveProperty('metadata');
    });

    it('never rejects: a failed write is logged at warn and the tool is not marked dirty', async () => {
      jest.spyOn(store, 'set').mockRejectedValue(new Error('db down'));
      await expect(tracker.recordExecution({ toolId: 'mcp:a', outcome: 'success', latencyMs: 1 })).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith('tool_metrics.record_failed', expect.objectContaining({ toolId: 'mcp:a', error: 'db down' }));
      expect(tracker.dirtyTools()).toEqual([]);
    });
  });

  describe('aggregation', () => {
    it('end to end: 50 recorded executions (40/10) produce errorRate 0.2 in tool_metrics_aggregates', async () => {
      for (let i = 0; i < 40; i++) await tracker.recordExecution({ toolId: 'mcp:a', outcome: 'success', latencyMs: 100 + i });
      for (let i = 0; i < 10; i++) await tracker.recordExecution({ toolId: 'mcp:a', outcome: 'error', latencyMs: 500, error: new Error('Tool execution timeout: 500ms') });
      expect(await tracker.flushDirty()).toBe(1);
      const stored = store.peek(TOOL_METRICS_AGGREGATES_COLLECTION, 'mcp:a');
      expect(stored.current).toMatchObject({ totalExecutions: 50, errorRate: 0.2 });
      expect(stored.errorBreakdown).toEqual([{ errorType: 'timeout', count: 10, percentage: 100 }]);
      expect(await tracker.getCurrentErrorRate('mcp:a')).toBe(0.2);
      expect((await tracker.getHistoricErrorRates('mcp:a')).at(-1)).toEqual({ date: '2026-12-02', errorRate: 0.2, totalExecutions: 50 });
    });

    it('recomputes each dirty tool at most once per aggregate interval', async () => {
      const query = jest.spyOn(store, 'query');
      await tracker.recordExecution({ toolId: 'mcp:a', outcome: 'success', latencyMs: 1 });
      expect(await tracker.flushDirty()).toBe(1);

      await tracker.recordExecution({ toolId: 'mcp:a', outcome: 'success', latencyMs: 1 });
      nowMs += 30_000;
      expect(await tracker.flushDirty()).toBe(0);           // too soon: stays dirty
      expect(tracker.dirtyTools()).toEqual(['mcp:a']);
      nowMs += 30_000;
      expect(await tracker.flushDirty()).toBe(1);
      expect(tracker.dirtyTools()).toEqual([]);
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('uses one bounded query per recomputation (toolId, 7-day window, newest first, limit)', async () => {
      const t = new ToolMetricsTracker({ store, logger, aggregateIntervalMs: 60_000, retentionDays: 30, now: () => new Date(nowMs), maxRowsPerAggregate: 3 });
      for (let i = 0; i < 5; i++) await t.recordExecution({ toolId: 'mcp:a', outcome: 'success', latencyMs: 1 });
      const query = jest.spyOn(store, 'query');
      const a = await t.recomputeAggregate('mcp:a');
      expect(query).toHaveBeenCalledWith(TOOL_EXECUTION_METRICS_COLLECTION, {
        filters: [
          { field: 'toolId', operator: '==', value: 'mcp:a' },
          { field: 'timestamp', operator: '>=', value: '2026-11-26T00:00:00.000Z' },
        ],
        orderBy: { field: 'timestamp', direction: 'desc' },
        limit: 3,
      });
      expect(a).toMatchObject({ sampleSize: 3, truncated: true });
    });

    it('getAggregate: recomputes when missing, stale or dirty; serves a fresh stored aggregate; null without data', async () => {
      expect(await tracker.getAggregate('mcp:none')).toBeNull();

      await tracker.recordExecution({ toolId: 'mcp:a', outcome: 'success', latencyMs: 1 });
      const first = await tracker.getAggregate('mcp:a');  // dirty -> recompute
      expect(first?.current.totalExecutions).toBe(1);

      const query = jest.spyOn(store, 'query');
      nowMs += 10_000;
      expect((await tracker.getAggregate('mcp:a'))?.lastUpdated).toBe(first?.lastUpdated); // fresh -> no query
      expect(query).not.toHaveBeenCalled();

      nowMs += 60_000;
      expect((await tracker.getAggregate('mcp:a'))?.lastUpdated).toBe(iso(nowMs));          // stale -> recompute
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('flushDirty isolates per-tool failures', async () => {
      await tracker.recordExecution({ toolId: 'mcp:a', outcome: 'success', latencyMs: 1 });
      await tracker.recordExecution({ toolId: 'mcp:b', outcome: 'success', latencyMs: 1 });
      const real = store.query.bind(store);
      jest.spyOn(store, 'query').mockImplementation(async (c: string, o: any) => {
        if (o.filters?.[0]?.value === 'mcp:a') throw new Error('db hiccup');
        return real(c, o);
      });
      expect(await tracker.flushDirty()).toBe(1);
      expect(store.peek(TOOL_METRICS_AGGREGATES_COLLECTION, 'mcp:b')).toBeDefined();
      expect(logger.warn).toHaveBeenCalledWith('tool_metrics.aggregate_failed', expect.objectContaining({ toolId: 'mcp:a' }));
    });
  });

  describe('retention', () => {
    it('deletes rows older than the retention window in pages and keeps newer rows', async () => {
      const DAY = 86_400_000;
      for (let i = 0; i < 1200; i++) store.seed(TOOL_EXECUTION_METRICS_COLLECTION, `old-${i}`, row({ atMs: NOW - 31 * DAY }));
      for (let i = 0; i < 5; i++) store.seed(TOOL_EXECUTION_METRICS_COLLECTION, `new-${i}`, row({ atMs: NOW - 29 * DAY }));
      const batch = jest.spyOn(store, 'batch');

      expect(await tracker.pruneOnce()).toBe(1200);
      expect(batch).toHaveBeenCalledTimes(3); // 500 + 500 + 200
      expect(batch.mock.calls[0][0]).toHaveLength(500);
      expect(batch.mock.calls[0][0][0]).toMatchObject({ type: 'delete', collection: TOOL_EXECUTION_METRICS_COLLECTION });
      expect(rows()).toHaveLength(5);
      expect(logger.info).toHaveBeenCalledWith('tool_metrics.pruned', { deleted: 1200, cutoff: iso(NOW - 30 * DAY) });
    });

    it('caps pages per run; the next run continues', async () => {
      const t = new ToolMetricsTracker({ store, logger, aggregateIntervalMs: 60_000, retentionDays: 30, now: () => new Date(nowMs), prunePageSize: 10, maxPrunePages: 2 });
      for (let i = 0; i < 25; i++) store.seed(TOOL_EXECUTION_METRICS_COLLECTION, `old-${i}`, row({ atMs: NOW - 40 * 86_400_000 }));
      expect(await t.pruneOnce()).toBe(20);
      expect(await t.pruneOnce()).toBe(5);
    });

    it('never throws on a store failure', async () => {
      store.seed(TOOL_EXECUTION_METRICS_COLLECTION, 'old', row({ atMs: NOW - 40 * 86_400_000 }));
      jest.spyOn(store, 'batch').mockRejectedValue(new Error('db down'));
      await expect(tracker.pruneOnce()).resolves.toBe(0);
      expect(logger.warn).toHaveBeenCalledWith('tool_metrics.prune_failed', expect.objectContaining({ error: 'db down' }));
    });
  });

  describe('timers', () => {
    afterEach(() => jest.useRealTimers());

    it('flushes every aggregate interval, prunes after the first delay and daily, all unref\'d; stop() clears them', async () => {
      jest.useFakeTimers();
      const t = new ToolMetricsTracker({ store, logger, aggregateIntervalMs: 60_000, retentionDays: 30, firstPruneDelayMs: 300_000 });
      const flush = jest.spyOn(t, 'flushDirty').mockResolvedValue(0);
      const prune = jest.spyOn(t, 'pruneOnce').mockResolvedValue(0);
      t.start();
      t.start(); // idempotent
      expect(((t as any).aggregateTimer).hasRef()).toBe(false);
      expect(((t as any).pruneTimer).hasRef()).toBe(false);
      expect(((t as any).firstPruneTimer).hasRef()).toBe(false);
      await jest.advanceTimersByTimeAsync(300_000);
      expect(flush).toHaveBeenCalledTimes(5);
      expect(prune).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(86_400_000);
      expect(prune).toHaveBeenCalledTimes(2);
      t.stop();
      expect(t.isRunning()).toBe(false);
      const calls = flush.mock.calls.length;
      await jest.advanceTimersByTimeAsync(600_000);
      expect(flush.mock.calls.length).toBe(calls);
    });
  });
});
