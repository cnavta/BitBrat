/**
 * Sprint 71 (BL-008): tool-orchestrator wiring around the execution status gate.
 * - lifecycle/monitor transitions invalidate the gateway's tool cache
 * - tool.update_config invalidates the updated tool
 * - REST POST /v1/tools/:tool maps ToolUnavailableError to 503 with code and toolStatus
 */
import request from 'supertest';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { ToolUnavailableError } from '../modules/gateway/tool-unavailable-error';

describe('tool-orchestrator status gate wiring (BL-008)', () => {
  let server: ToolOrchestratorServer;
  let s: any;

  beforeEach(() => {
    server = new ToolOrchestratorServer();
    s = server as any;
    s.toolGateway = { execute: jest.fn(), invalidateTools: jest.fn().mockReturnValue(1) };
  });

  afterEach(async () => {
    await server.close('test');
  });

  it('invalidates every tool in a transition batch', async () => {
    await s.handleToolTransitions({
      bitName: 'utility', instanceId: 'i1', trigger: 'heartbeat.timeout', correlationId: 'c', to: 'degraded', at: 't',
      tools: [{ id: 'mcp:a', from: 'active' }, { id: 'mcp:b', from: 'active' }],
    });
    expect(s.toolGateway.invalidateTools).toHaveBeenCalledWith(['mcp:a', 'mcp:b']);
  });

  it('tool.update_config invalidates the updated tool', async () => {
    s.toolRegistry = { updateTool: jest.fn().mockResolvedValue(undefined) };
    s.registerMcpTools();
    const registered = s.registeredTools.get('tool.update_config');
    expect(registered).toBeDefined();
    await registered.handler({ toolId: 'mcp:a', config: { timeoutMs: 1000 } }, {});
    expect(s.toolRegistry.updateTool).toHaveBeenCalled();
    expect(s.toolGateway.invalidateTools).toHaveBeenCalledWith(['mcp:a']);
  });

  it('REST returns 503 with code and toolStatus when the status gate refuses', async () => {
    s.toolGateway.execute.mockRejectedValue(new ToolUnavailableError(
      'mcp:a', 'TOOL_SOURCE_STOPPED', 'deprecated', 'Source Bit stopped', "Tool 'mcp:a' is temporarily unavailable",
    ));
    s.setupRestApiEndpoint();
    const res = await request(server.getApp())
      .post('/v1/tools/mcp:a')
      .set('Authorization', 'Bearer t')
      .send({ arguments: {} });
    expect(res.status).toBe(503);
    expect(res.body.isError).toBe(true);
    expect(JSON.parse(res.body.content[0].text)).toEqual({
      error: "Tool 'mcp:a' is temporarily unavailable", tool: 'mcp:a', code: 'TOOL_SOURCE_STOPPED', toolStatus: 'deprecated',
    });
  });

  it('REST keeps 500 for other errors', async () => {
    s.toolGateway.execute.mockRejectedValue(new Error('boom'));
    s.setupRestApiEndpoint();
    const res = await request(server.getApp()).post('/v1/tools/mcp:a').set('Authorization', 'Bearer t').send({});
    expect(res.status).toBe(500);
    expect(JSON.parse(res.body.content[0].text)).toEqual({ error: 'boom', tool: 'mcp:a' });
  });
});

describe('tool-orchestrator metrics tracker wiring (Sprint 71, BL-011)', () => {
  const saved = { ...process.env };
  let server: ToolOrchestratorServer;
  let s: any;

  beforeEach(() => {
    server = new ToolOrchestratorServer();
    s = server as any;
  });
  afterEach(async () => {
    await server.close('test');
    process.env = { ...saved };
  });

  it('builds the tracker from the optional numeric settings', () => {
    process.env.TOOL_METRICS_RETENTION_DAYS = '7';
    process.env.TOOL_METRICS_AGGREGATE_INTERVAL_MS = '120000';
    const tracker = s.createMetricsTracker({});
    expect((tracker as any).deps).toMatchObject({ retentionDays: 7, aggregateIntervalMs: 120000 });
  });

  it('close() stops the tracker timers', async () => {
    s.metricsTracker = s.createMetricsTracker({});
    s.metricsTracker.start();
    expect(s.metricsTracker.isRunning()).toBe(true);
    await server.close('test');
    expect(s.metricsTracker.isRunning()).toBe(false);
  });
});
