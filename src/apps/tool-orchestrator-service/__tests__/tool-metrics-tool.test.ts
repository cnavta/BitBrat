/**
 * Sprint 71 (BL-012, D9): the platform-only `tool.metrics` read tool.
 */
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { ToolMetricsTracker, computeAggregate, type ToolExecutionMetric } from '../modules/metrics/tool-metrics-tracker';
import { selectTopTools, TOP_TOOLS_DEFAULTS } from '../modules/metrics/metrics-query';
import { FakeDocumentStore } from '../modules/lifecycle/__fixtures__/fake-document-store';

const NOW = Date.parse('2026-12-02T12:00:00.000Z');

/** Aggregate with `n` executions in the current hour, `failures` of them failed, at `latency` ms. */
function agg(toolId: string, n: number, failures: number, latency: number) {
  const rows: ToolExecutionMetric[] = Array.from({ length: n }, (_, i) => ({
    toolId, toolStatus: 'active', outcome: i < failures ? 'error' : 'success', success: i >= failures,
    latencyMs: latency, timestamp: new Date(NOW - 60_000).toISOString(), ...(i < failures && { errorType: 'timeout' as const }),
  }));
  return computeAggregate(toolId, rows, NOW);
}

describe('selectTopTools', () => {
  const aggs = [agg('a', 20, 2, 1000), agg('b', 20, 10, 200), agg('c', 5, 5, 50), agg('d', 40, 4, 30)];

  it('ranks by errorRate, worst first, among tools with enough executions', () => {
    expect(selectTopTools(aggs, TOP_TOOLS_DEFAULTS).map((a) => a.toolId)).toEqual(['b', 'd', 'a']); // c: 5 < 10
  });

  it('ranks p95LatencyMs numerically (1000 > 200), not as text', () => {
    expect(selectTopTools(aggs, { ...TOP_TOOLS_DEFAULTS, sortBy: 'p95LatencyMs' }).map((a) => a.toolId)).toEqual(['a', 'b', 'd']);
  });

  it('supports asc order, limit, and minExecutions 0; ties broken by more executions', () => {
    expect(selectTopTools(aggs, { sortBy: 'errorRate', order: 'asc', limit: 2, minExecutions: 0 }).map((a) => a.toolId)).toEqual(['d', 'a']);
    expect(selectTopTools(aggs, { ...TOP_TOOLS_DEFAULTS, limit: 500 })).toHaveLength(3); // capped at 50
  });
});

describe('tool.metrics admin tool (BL-012)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let store: FakeDocumentStore;
  let nowMs: number;
  let tool: { schema: any; handler: (args: any, extra?: any) => Promise<any>; scopes?: string[] };
  const call = async (args: any) => JSON.parse((await tool.handler(args, {})).content[0].text);

  beforeEach(async () => {
    nowMs = NOW;
    server = new ToolOrchestratorServer();
    s = server as any;
    store = new FakeDocumentStore();
    s.metricsTracker = new ToolMetricsTracker({ store, logger: s.getLogger(), aggregateIntervalMs: 60_000, retentionDays: 30, now: () => new Date(nowMs) });
    s.registerMcpTools();
    tool = s.registeredTools.get('tool.metrics');
    // 20 executions each: mcp:slow 1 failure @ 900 ms, mcp:flaky 8 failures @ 50 ms; mcp:rare 3 executions.
    for (let i = 0; i < 20; i++) await s.metricsTracker.recordExecution({ toolId: 'mcp:slow', origin: 'utility', outcome: i < 1 ? 'error' : 'success', latencyMs: 900, error: i < 1 ? new Error('Tool execution timeout: 900ms') : undefined });
    for (let i = 0; i < 20; i++) await s.metricsTracker.recordExecution({ toolId: 'mcp:flaky', origin: 'scheduler', outcome: i < 8 ? 'error' : 'success', latencyMs: 50, error: i < 8 ? new Error('MCP Tool Error: x') : undefined });
    for (let i = 0; i < 3; i++) await s.metricsTracker.recordExecution({ toolId: 'mcp:rare', outcome: 'error', latencyMs: 5 });
    await s.metricsTracker.flushDirty();
  });

  afterEach(async () => { await server.close('test'); });

  it('is registered as a read tool', () => {
    expect(tool).toBeDefined();
    expect(tool.scopes).toEqual(['bit:read']);
  });

  it('returns one tool\'s full aggregate by toolId', async () => {
    const r = await call({ toolId: 'mcp:flaky' });
    expect(r).toMatchObject({ mode: 'tool', toolId: 'mcp:flaky', aggregate: { origin: 'scheduler', current: { totalExecutions: 20, errorRate: 0.4 } } });
    expect(r.aggregate.historic).toHaveLength(7);
  });

  it('an unknown toolId returns an empty result, not an error', async () => {
    expect(await call({ toolId: 'mcp:nope' })).toEqual({ mode: 'tool', toolId: 'mcp:nope', aggregate: null });
  });

  it('ranks tools by errorRate (default) with the default minimum sample size', async () => {
    const r = await call({});
    expect(r).toMatchObject({ mode: 'top', sortBy: 'errorRate', order: 'desc', limit: 10, minExecutions: 10, count: 2 });
    expect(r.tools.map((t: any) => [t.toolId, t.current.errorRate])).toEqual([['mcp:flaky', 0.4], ['mcp:slow', 0.05]]);
    expect(r.tools[0]).not.toHaveProperty('historic');
  });

  it('ranks by p95LatencyMs and honors minExecutions and limit', async () => {
    const r = await call({ sortBy: 'p95LatencyMs', minExecutions: 0, limit: 2 });
    expect(r.tools.map((t: any) => [t.toolId, t.current.p95LatencyMs])).toEqual([['mcp:slow', 900], ['mcp:flaky', 50]]);
  });

  it('refreshes stale selected aggregates before ranking', async () => {
    nowMs += 2 * 3_600_000; // all executions fell out of the current hour
    const r = await call({ minExecutions: 0 });
    expect(r.tools.every((t: any) => t.current.totalExecutions === 0)).toBe(true);
  });

  it('validates input with zod', () => {
    expect(tool.schema.safeParse({}).success).toBe(true);
    expect(tool.schema.safeParse({ limit: 50, sortBy: 'p95LatencyMs', order: 'asc', minExecutions: 0 }).success).toBe(true);
    for (const bad of [{ limit: 0 }, { limit: 51 }, { sortBy: 'latency' }, { toolId: '' }, { minExecutions: -1 }, { limit: 2.5 }]) {
      expect(tool.schema.safeParse(bad).success).toBe(false);
    }
  });

  it('fails clearly when metrics are not initialized', async () => {
    s.metricsTracker = undefined;
    await expect(tool.handler({}, {})).rejects.toThrow('Tool metrics not initialized');
  });
});
