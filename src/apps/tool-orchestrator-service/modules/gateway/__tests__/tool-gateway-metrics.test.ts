/**
 * ToolGateway execution metrics (Sprint 71, BL-011, D8): one fire-and-forget metric per execute outcome.
 */
import { ToolGateway } from '../tool-gateway';
import { features, FF_TOOL_EXECUTION_METRICS, FF_TOOL_STATUS_ENFORCEMENT } from '../../../../../common/feature-flags';
import { ToolMetricsTracker, TOOL_METRICS_AGGREGATES_COLLECTION } from '../../metrics/tool-metrics-tracker';
import { FakeDocumentStore } from '../../lifecycle/__fixtures__/fake-document-store';
import type { ToolRegistryDocument, ToolStatus } from '../../types';
import type { ToolExecutionContext } from '../../../../../types/tools';

const tool = (status: ToolStatus = 'active', over: Partial<ToolRegistryDocument> = {}): ToolRegistryDocument => ({
  id: 'mcp:get_current_time', canonicalName: 'get_current_time', description: 'd', source: 'mcp',
  sourceMetadata: { mcpServer: { name: 'utility' } }, inputSchema: { type: 'object' },
  rbac: { userRoles: { required: [], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } },
  config: { timeoutMs: 5000, retryPolicy: { maxAttempts: 1, backoffMs: 1 } }, health: { status: 'healthy' },
  status, tags: [], relatedTools: [], importedAt: new Date(), lastUpdatedAt: new Date(), ...over,
} as ToolRegistryDocument);

const context = { userRoles: ['user'], userId: 'u1', sessionId: 's1', correlationId: 'c1' } as ToolExecutionContext;
const OK = { content: [{ type: 'text' as const, text: 'ok' }], isError: false };

describe('ToolGateway execution metrics (BL-011)', () => {
  let registry: { getTool: jest.Mock; queryTools: jest.Mock };
  let models: { getModel: jest.Mock };
  let callTool: jest.Mock;
  let logger: { debug: jest.Mock; info: jest.Mock; warn: jest.Mock; error: jest.Mock };
  let recorder: { recordExecution: jest.Mock };
  let gateway: ToolGateway;

  beforeEach(() => {
    features.reset();
    features.setOverride(FF_TOOL_EXECUTION_METRICS, 'true');
    registry = { getTool: jest.fn().mockResolvedValue(tool()), queryTools: jest.fn() };
    models = { getModel: jest.fn() };
    callTool = jest.fn().mockResolvedValue(OK);
    logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    recorder = { recordExecution: jest.fn().mockResolvedValue(undefined) };
    gateway = new ToolGateway(registry as any, models as any, { defaultTimeoutMs: 5000 }, { getClient: () => ({ callTool }) } as any, logger);
    gateway.setMetricsRecorder(recorder);
  });
  afterEach(() => features.reset());

  const recorded = () => recorder.recordExecution.mock.calls.map(([input]) => input);

  it('success: one metric with status, origin, latency and context', async () => {
    await expect(gateway.execute('mcp:get_current_time', {}, context)).resolves.toEqual(OK);
    expect(recorded()).toEqual([expect.objectContaining({
      toolId: 'mcp:get_current_time', toolStatus: 'active', origin: 'utility', outcome: 'success',
      latencyMs: expect.any(Number), userId: 'u1', correlationId: 'c1',
    })]);
    expect(recorded()[0]).not.toHaveProperty('error');
  });

  it('error: the thrown error is passed for categorization; the error is rethrown unchanged', async () => {
    callTool.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:3000'));
    await expect(gateway.execute('mcp:get_current_time', {}, context)).rejects.toThrow('ECONNREFUSED');
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]).toMatchObject({ outcome: 'error', error: expect.objectContaining({ message: expect.stringContaining('ECONNREFUSED') }) });
  });

  it('a result with isError (no throw) is recorded as error/tool_error and returned unchanged', async () => {
    const flagged = { content: [{ type: 'text' as const, text: 'bad input' }], isError: true };
    jest.spyOn(gateway as any, 'executeMcp').mockResolvedValue(flagged);
    await expect(gateway.execute('mcp:get_current_time', {}, context)).resolves.toBe(flagged);
    expect(recorded()).toEqual([expect.objectContaining({ outcome: 'error', errorType: 'tool_error' })]);
  });

  it('RBAC denial: outcome denied', async () => {
    registry.getTool.mockResolvedValue(tool('active', {
      rbac: { userRoles: { required: ['admin'], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } },
    }));
    await expect(gateway.execute('mcp:get_current_time', {}, context)).rejects.toThrow(/Access denied/);
    expect(recorded()).toEqual([expect.objectContaining({ outcome: 'denied' })]);
  });

  it('unknown model: outcome denied (rejected before execution)', async () => {
    models.getModel.mockResolvedValue(null);
    await expect(gateway.execute('mcp:get_current_time', {}, { ...context, modelId: 'nope' } as any)).rejects.toThrow('Model not found');
    expect(recorded()).toEqual([expect.objectContaining({ outcome: 'denied', modelId: 'nope' })]);
  });

  it('status gate refusal: outcome unavailable with the tool status at execution time', async () => {
    features.setOverride(FF_TOOL_STATUS_ENFORCEMENT, 'true');
    registry.getTool.mockResolvedValue(tool('disabled'));
    await expect(gateway.execute('mcp:get_current_time', {}, context)).rejects.toMatchObject({ code: 'TOOL_DISABLED' });
    expect(recorded()).toEqual([expect.objectContaining({ outcome: 'unavailable', toolStatus: 'disabled' })]);
    expect(callTool).not.toHaveBeenCalled();
  });

  it('degraded execution records toolStatus degraded', async () => {
    features.setOverride(FF_TOOL_STATUS_ENFORCEMENT, 'true');
    registry.getTool.mockResolvedValue(tool('degraded', { lifecycle: { degradedBy: 'heartbeat.timeout' } }));
    await gateway.execute('mcp:get_current_time', {}, context);
    expect(recorded()).toEqual([expect.objectContaining({ outcome: 'success', toolStatus: 'degraded' })]);
  });

  it('tool not found: nothing recorded (no tool to attribute)', async () => {
    registry.getTool.mockResolvedValue(null);
    await expect(gateway.execute('mcp:nope', {}, context)).rejects.toThrow('Tool not found');
    expect(recorder.recordExecution).not.toHaveBeenCalled();
  });

  describe('fire-and-forget', () => {
    it('execute resolves while the metrics write is still pending', async () => {
      recorder.recordExecution.mockReturnValue(new Promise(() => undefined));
      await expect(gateway.execute('mcp:get_current_time', {}, context)).resolves.toEqual(OK);
    });

    it('a rejected write leaves the result unchanged (warn only)', async () => {
      recorder.recordExecution.mockRejectedValue(new Error('db down'));
      await expect(gateway.execute('mcp:get_current_time', {}, context)).resolves.toEqual(OK);
      await new Promise((r) => setImmediate(r));
      expect(logger.warn).toHaveBeenCalledWith('tool_gateway.metrics_record_failed', expect.objectContaining({ error: 'db down', outcome: 'success' }));
    });

    it('a throwing recorder leaves the error unchanged (warn only)', async () => {
      recorder.recordExecution.mockImplementation(() => { throw new Error('boom'); });
      callTool.mockRejectedValue(new Error('MCP Tool Error: x'));
      await expect(gateway.execute('mcp:get_current_time', {}, context)).rejects.toThrow('MCP Tool Error: x');
      expect(logger.warn).toHaveBeenCalledWith('tool_gateway.metrics_record_failed', expect.objectContaining({ error: 'boom', outcome: 'error' }));
    });
  });

  it('flag off: the recorder is never called', async () => {
    features.setOverride(FF_TOOL_EXECUTION_METRICS, 'false');
    await gateway.execute('mcp:get_current_time', {}, context);
    callTool.mockRejectedValue(new Error('x'));
    await gateway.execute('mcp:get_current_time', {}, context).catch(() => undefined);
    expect(recorder.recordExecution).not.toHaveBeenCalled();
  });

  it('end to end with ToolMetricsTracker: 40 successes + 10 failures -> errorRate 0.2', async () => {
    const store = new FakeDocumentStore();
    const tracker = new ToolMetricsTracker({ store, logger, aggregateIntervalMs: 60_000, retentionDays: 30 });
    gateway.setMetricsRecorder(tracker);
    for (let i = 0; i < 40; i++) await gateway.execute('mcp:get_current_time', {}, context);
    callTool.mockRejectedValue(new Error('MCP Tool Error: upstream'));
    for (let i = 0; i < 10; i++) await gateway.execute('mcp:get_current_time', {}, context).catch(() => undefined);
    await new Promise((r) => setImmediate(r)); // let fire-and-forget writes settle
    expect(store.collections.get('tool_execution_metrics')?.size).toBe(50);
    await tracker.flushDirty();
    expect(store.peek(TOOL_METRICS_AGGREGATES_COLLECTION, 'mcp:get_current_time')).toMatchObject({
      current: { totalExecutions: 50, successCount: 40, failureCount: 10, errorRate: 0.2 },
      errorBreakdown: [{ errorType: 'tool_error', count: 10, percentage: 100 }],
    });
  });
});
