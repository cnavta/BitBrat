/**
 * tool-orchestrator wiring of the import handler (Sprint 72, BL-007): flag-gated subscription on the
 * step topic with explicit ack in finally, reply through next(event, 'OK'), and no import-capable MCP
 * tool (the never-implemented `tool.import` stub is gone).
 */
import * as fs from 'fs';
import * as path from 'path';
import { ToolOrchestratorServer } from '../../tool-orchestrator-service';
import { features, FF_EXTERNAL_MCP_IMPORT } from '../../../common/feature-flags';

describe('tool-orchestrator import subscription (BL-007)', () => {
  let server: ToolOrchestratorServer;
  let s: any;
  let handler: ((event: unknown, attrs: unknown, ctx: { ack: jest.Mock }) => Promise<void>) | undefined;

  beforeEach(() => {
    features.reset();
    server = new ToolOrchestratorServer();
    s = server as any;
    handler = undefined;
    s.onMessage = jest.fn(async (_cfg: any, h: any) => { handler = h; });
  });
  afterEach(async () => {
    features.reset();
    await server.close('test');
  });

  it('does not subscribe when tool.external.import.enabled is off (default)', async () => {
    await expect(s.subscribeMcpImport()).resolves.toBe(false);
    expect(s.onMessage).not.toHaveBeenCalled();
    expect(s.mcpImportHandler).toBeUndefined();
  });

  it('subscribes to the step topic on the tool-orchestrator queue with explicit ack when on', async () => {
    features.setOverride(FF_EXTERNAL_MCP_IMPORT, 'true');
    await expect(s.subscribeMcpImport()).resolves.toBe(true);
    expect(s.onMessage).toHaveBeenCalledWith(
      { destination: 'internal.mcp.import.requested.v1', queue: 'tool-orchestrator', ack: 'explicit' },
      expect.any(Function),
    );
    expect(s.mcpImportHandler).toBeDefined();
  });

  it('acks every delivery, also when the handler throws', async () => {
    features.setOverride(FF_EXTERNAL_MCP_IMPORT, 'true');
    await s.subscribeMcpImport();
    s.mcpImportHandler = { handle: jest.fn().mockResolvedValueOnce({ status: 'completed' }).mockRejectedValueOnce(new Error('boom')) };
    const ctx1 = { ack: jest.fn() };
    const ctx2 = { ack: jest.fn() };
    await handler!({ correlationId: 'a' }, {}, ctx1);
    await handler!({ correlationId: 'b' }, {}, ctx2);
    expect(ctx1.ack).toHaveBeenCalledTimes(1);
    expect(ctx2.ack).toHaveBeenCalledTimes(1);
  });

  it('replies to the requester with next(event, "OK")', async () => {
    s.next = jest.fn(async () => undefined);
    const importHandler = s.createMcpImportHandler();
    const event = { correlationId: 'c' };
    await (importHandler as any).deps.reply(event);
    expect(s.next).toHaveBeenCalledWith(event, 'OK');
  });

  it('starts the liveness probe (BL-009) by default interval, honours 0, and stops it on close', async () => {
    s.toolRegistry = { queryToolsByNamespaces: jest.fn(async () => []), updateTool: jest.fn() };
    expect(s.startExternalProbe()).toBe(true);
    expect(s.externalProbe.isRunning()).toBe(true);
    await server.close('test');
    expect(s.externalProbe.isRunning()).toBe(false);

    process.env.EXTERNAL_MCP_PROBE_INTERVAL_MS = '0';
    try {
      expect(s.startExternalProbe()).toBe(false);
    } finally {
      delete process.env.EXTERNAL_MCP_PROBE_INTERVAL_MS;
    }
  });

  it('serves no import-capable MCP tool (tool.import removed)', () => {
    s.registerMcpTools();
    const names: string[] = [...s.registeredTools.keys()];
    expect(names.length).toBeGreaterThan(5);
    expect(names.filter((n) => /import/i.test(n))).toEqual([]);
  });

  it('source guard: no registerTool call registers an import tool', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'tool-orchestrator-service.ts'), 'utf8');
    expect(src).not.toMatch(/registerTool(WithContext)?\(\s*['"`][^'"`]*import[^'"`]*['"`]/i);
  });
});
