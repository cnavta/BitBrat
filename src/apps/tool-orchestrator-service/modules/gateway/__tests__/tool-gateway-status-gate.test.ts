/**
 * ToolGateway execution status gate (Sprint 71, BL-008, D6).
 *
 * With tool.status.enforcement.enabled: active executes; degraded executes with a warning (result
 * unmodified); Bit-stopped deprecations, other deprecations and disabled tools fail fast with a typed
 * ToolUnavailableError and make NO MCP call. Flag off: unchanged. invalidateTools() makes status changes
 * visible on the next call instead of after the 5-minute cache TTL.
 */
import { ToolGateway } from '../tool-gateway';
import { ToolUnavailableError, isToolUnavailableError } from '../tool-unavailable-error';
import { features, FF_TOOL_STATUS_ENFORCEMENT } from '../../../../../common/feature-flags';
import type { ToolRegistryDocument, ToolStatus, ToolLifecycleInfo } from '../../types';
import type { ToolExecutionContext } from '../../../../../types/tools';

function mcpTool(status: ToolStatus, lifecycle?: ToolLifecycleInfo, over: Partial<ToolRegistryDocument> = {}): ToolRegistryDocument {
  return {
    id: 'mcp:get_current_time',
    canonicalName: 'get_current_time',
    description: 'time',
    source: 'mcp',
    sourceMetadata: { mcpServer: { name: 'utility' } },
    inputSchema: { type: 'object' },
    rbac: {
      userRoles: { required: [], denied: [] },
      modelRoles: { required: [], denied: [] },
      modelTiers: { allowed: [], denied: [] },
    },
    config: { timeoutMs: 5000, retryPolicy: { maxAttempts: 3, backoffMs: 1000 } },
    health: { status: 'healthy' },
    status,
    ...(lifecycle && { lifecycle }),
    tags: [],
    relatedTools: [],
    importedAt: new Date(),
    lastUpdatedAt: new Date(),
    ...over,
  } as ToolRegistryDocument;
}

const context: ToolExecutionContext = {
  userRoles: ['user'], userId: 'u1', sessionId: 's1', correlationId: 'c1',
} as ToolExecutionContext;

const MCP_RESULT = { content: [{ type: 'text', text: '{"time":"12:00"}' }], isError: false };

describe('ToolGateway status gate (BL-008)', () => {
  let registry: { getTool: jest.Mock; queryTools: jest.Mock };
  let callTool: jest.Mock;
  let getClient: jest.Mock;
  let logger: { debug: jest.Mock; info: jest.Mock; warn: jest.Mock; error: jest.Mock };
  let gateway: ToolGateway;

  beforeEach(() => {
    features.reset();
    registry = { getTool: jest.fn(), queryTools: jest.fn() };
    callTool = jest.fn().mockResolvedValue(MCP_RESULT);
    getClient = jest.fn().mockReturnValue({ callTool });
    logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    gateway = new ToolGateway(registry as any, { getModel: jest.fn() } as any, { defaultTimeoutMs: 5000 }, { getClient } as any, logger);
  });

  afterEach(() => features.reset());

  describe('flag on', () => {
    beforeEach(() => features.setOverride(FF_TOOL_STATUS_ENFORCEMENT, 'true'));

    it('executes active tools normally', async () => {
      registry.getTool.mockResolvedValue(mcpTool('active'));
      await expect(gateway.execute('mcp:get_current_time', {}, context)).resolves.toEqual(MCP_RESULT);
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalledWith('tool_gateway.execute.degraded', expect.anything());
    });

    it('executes degraded tools, warns, and returns the result unmodified', async () => {
      registry.getTool.mockResolvedValue(mcpTool('degraded', {
        degradedBy: 'heartbeat.timeout', degradedReason: 'No heartbeat from utility for 95s (timeout 90s)',
      }));
      const result = await gateway.execute('mcp:get_current_time', {}, context);
      expect(result).toEqual(MCP_RESULT);
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith('tool_gateway.execute.degraded', expect.objectContaining({
        toolId: 'mcp:get_current_time', toolStatus: 'degraded', origin: 'utility',
        reason: 'No heartbeat from utility for 95s (timeout 90s)',
      }));
    });

    it.each([
      ['deprecated by bit.stopped', mcpTool('deprecated', { deprecatedBy: 'bit.stopped', deprecatedReason: 'Source Bit stopped: signal:SIGTERM' }), 'TOOL_SOURCE_STOPPED', 'deprecated', /temporarily unavailable: its source service 'utility' is stopped/],
      ['deprecated (other)', mcpTool('deprecated', { deprecatedBy: 'cleanup.self-import', deprecatedReason: 'self-import' }), 'TOOL_DEPRECATED', 'deprecated', /is deprecated \(self-import\)/],
      ['deprecated (no marker)', mcpTool('deprecated'), 'TOOL_DEPRECATED', 'deprecated', /is deprecated/],
      ['disabled', mcpTool('disabled'), 'TOOL_DISABLED', 'disabled', /disabled by an administrator/],
    ])('%s fails fast with a typed error and makes no MCP call', async (_l, tool, code, toolStatus, text) => {
      registry.getTool.mockResolvedValue(tool);
      const started = Date.now();
      const err = await gateway.execute('mcp:get_current_time', {}, context).catch((e) => e);
      expect(Date.now() - started).toBeLessThan(100);
      expect(err).toBeInstanceOf(ToolUnavailableError);
      expect(isToolUnavailableError(err)).toBe(true);
      expect(err).toMatchObject({ code, toolStatus, toolId: 'mcp:get_current_time' });
      expect(err.message).toMatch(text);
      expect(getClient).not.toHaveBeenCalled();
      expect(callTool).not.toHaveBeenCalled();
    });

    it('still emits the tool.invocation event (status error) for gated failures', async () => {
      registry.getTool.mockResolvedValue(mcpTool('disabled'));
      await gateway.execute('mcp:get_current_time', {}, context).catch(() => undefined);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({
        toolId: 'mcp:get_current_time', status: 'error', errorMessage: expect.stringContaining('disabled by an administrator'),
      }));
    });

    it('keeps the existing not-found error for missing tools', async () => {
      registry.getTool.mockResolvedValue(null);
      await expect(gateway.execute('mcp:nope', {}, context)).rejects.toThrow('Tool not found: mcp:nope');
    });

    it('applies RBAC before the status gate (denied users get the access error)', async () => {
      registry.getTool.mockResolvedValue(mcpTool('disabled', undefined, {
        rbac: {
          userRoles: { required: ['admin'], denied: [] },
          modelRoles: { required: [], denied: [] },
          modelTiers: { allowed: [], denied: [] },
        },
      }));
      await expect(gateway.execute('mcp:get_current_time', {}, context)).rejects.toThrow(/Access denied/);
    });
  });

  describe('flag off (default)', () => {
    it('executes every status exactly as before (no gate, no warning)', async () => {
      registry.getTool.mockResolvedValue(mcpTool('deprecated', { deprecatedBy: 'bit.stopped' }));
      await expect(gateway.execute('mcp:get_current_time', {}, context)).resolves.toEqual(MCP_RESULT);
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalledWith('tool_gateway.execute.degraded', expect.anything());
    });
  });

  describe('invalidateTools (cache)', () => {
    beforeEach(() => features.setOverride(FF_TOOL_STATUS_ENFORCEMENT, 'true'));

    it('without invalidation the cached status is used for up to the TTL', async () => {
      registry.getTool.mockResolvedValueOnce(mcpTool('active')).mockResolvedValue(mcpTool('disabled'));
      await gateway.execute('mcp:get_current_time', {}, context);
      await expect(gateway.execute('mcp:get_current_time', {}, context)).resolves.toEqual(MCP_RESULT);
      expect(registry.getTool).toHaveBeenCalledTimes(1);
    });

    it('a status change takes effect on the next execute after invalidateTools()', async () => {
      registry.getTool.mockResolvedValueOnce(mcpTool('active')).mockResolvedValue(mcpTool('deprecated', { deprecatedBy: 'bit.stopped' }));
      await gateway.execute('mcp:get_current_time', {}, context);
      expect(gateway.invalidateTools(['mcp:get_current_time', 'mcp:not-cached'])).toBe(1);
      await expect(gateway.execute('mcp:get_current_time', {}, context)).rejects.toMatchObject({ code: 'TOOL_SOURCE_STOPPED' });
      expect(callTool).toHaveBeenCalledTimes(1);
    });
  });
});
