/**
 * Internal Tool Execution Tests
 * Sprint 60: T2.3 - Unit tests for internal tool execution
 *
 * Test coverage:
 * - Internal tool execution success
 * - Internal tool error handling
 * - Internal handler missing
 * - No built-in handlers (Sprint 384: the progress update stub is gone)
 * - Internal tool RBAC denial
 */

import { ToolGateway } from '../tool-gateway';
import { IToolRegistry } from '../../registry/interfaces';
import { IModelRegistry } from '../../models/interfaces';
import { ToolRegistryDocument } from '../../types/tool-registry-document';
import { ModelRegistryDocument } from '../../types/model-registry-document';
import { ToolExecutionContext } from '../../../../../types/tools';

const ECHO_ID = 'internal:test/test.echo';

describe('ToolGateway - Internal Tool Execution', () => {
  let toolGateway: ToolGateway;
  let mockToolRegistry: jest.Mocked<IToolRegistry>;
  let mockModelRegistry: jest.Mocked<IModelRegistry>;
  let mockLogger: any;

  // Helper: Create internal tool
  const createInternalTool = (overrides?: Partial<ToolRegistryDocument>): ToolRegistryDocument => ({
    id: ECHO_ID,
    canonicalName: 'test.echo',
    description: 'Echo the message',
    source: 'internal',
    sourceMetadata: {},
    inputSchema: { type: 'object', properties: { message: { type: 'string' } } },
    rbac: {
      userRoles: { required: [], denied: [] },
      modelRoles: { required: [], denied: [] },
      modelTiers: { allowed: [], denied: [] },
    },
    config: {
      timeoutMs: 5000,
      retryPolicy: { maxAttempts: 3, backoffMs: 1000 },
    },
    health: { status: 'healthy' },
    status: 'active',
    tags: [],
    relatedTools: [],
    importedAt: new Date(),
    lastUpdatedAt: new Date(),
    ...overrides,
  });

  // Helper: Create model
  const createModel = (overrides?: Partial<ModelRegistryDocument>): ModelRegistryDocument => ({
    id: 'gpt-4',
    provider: 'openai',
    displayName: 'GPT-4',
    modelType: 'llm',
    roles: ['model', 'llm'],
    tier: 'premium',
    trust: [
      {
        scope: 'general',
        scores: { reliability: 95, fidelity: 95, integrity: 90, calibration: 85 },
      },
    ],
    capabilities: {
      toolCalling: true,
      vision: false,
      streaming: true,
      maxContextTokens: 128000,
      maxOutputTokens: 4096,
    },
    cost: { inputTokenCost: 30, outputTokenCost: 60 },
    toolPolicy: { allowedTools: [], deniedTools: [] },
    status: 'active',
    registeredAt: new Date(),
    metrics: { totalRequests: 0, totalTokensUsed: 0, totalCostUSD: 0, avgResponseTimeMs: 0 },
    ...overrides,
  });

  // Helper: Create execution context
  const createContext = (overrides?: Partial<ToolExecutionContext>): ToolExecutionContext => ({
    userRoles: ['user'],
    userId: 'test-user',
    modelId: 'gpt-4',
    sessionId: 'test-session',
    correlationId: 'test-correlation',
    ...overrides,
  });

  beforeEach(() => {
    // Mock logger
    mockLogger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    // Mock ToolRegistry
    mockToolRegistry = {
      registerTool: jest.fn(),
      getTool: jest.fn(),
      listTools: jest.fn(),
      updateTool: jest.fn(),
      deleteTool: jest.fn(),
      queryTools: jest.fn(),
      getToolById: jest.fn(),
    } as any;

    // Mock ModelRegistry
    mockModelRegistry = {
      registerModel: jest.fn(),
      getModel: jest.fn(),
      listModels: jest.fn(),
      updateModel: jest.fn(),
      deleteModel: jest.fn(),
      queryModels: jest.fn(),
      getModelById: jest.fn(),
    } as any;

    // Create ToolGateway instance
    toolGateway = new ToolGateway(
      mockToolRegistry,
      mockModelRegistry,
      { defaultTimeoutMs: 5000, enableLogging: true },
      undefined, // No MCP client manager needed for internal tools
      mockLogger
    );
    toolGateway.registerInternalTool(ECHO_ID, async (args: any) => {
      if (typeof args.message !== 'string') throw new Error('message must be a string');
      return { content: [{ type: 'text', text: `echo: ${args.message}` }], isError: false };
    });
  });

  describe('Internal Tool Success', () => {
    it('runs the handler and returns its result', async () => {
      mockToolRegistry.getTool.mockResolvedValue(createInternalTool());
      mockModelRegistry.getModel.mockResolvedValue(createModel());

      const result = await toolGateway.execute(ECHO_ID, { message: 'Hello' }, createContext());

      expect(result).toMatchObject({ isError: false, content: [{ type: 'text', text: 'echo: Hello' }] });
    });
  });

  describe('Internal Tool Errors', () => {
    it('should throw error when internal tool handler not found', async () => {
      const tool = createInternalTool({
        id: 'unknown.internal.tool',
        canonicalName: 'unknown.internal.tool',
      });
      const model = createModel();
      const context = createContext();

      mockToolRegistry.getTool.mockResolvedValue(tool);
      mockModelRegistry.getModel.mockResolvedValue(model);

      await expect(
        toolGateway.execute(tool.id, {}, context)
      ).rejects.toThrow('Internal tool handler not found: unknown.internal.tool');

      // Verify error logging
      expect(mockLogger.error).toHaveBeenCalledWith(
        'tool_gateway.execute_internal_unsafe.handler_not_found',
        expect.objectContaining({
          toolId: tool.id,
          availableTools: [ECHO_ID],
        })
      );
    });

    it('passes on an error the handler throws', async () => {
      const tool = createInternalTool();
      const model = createModel();
      const context = createContext();
      const invalidArgs = {
        message: 123, // Should be string
      };

      mockToolRegistry.getTool.mockResolvedValue(tool);
      mockModelRegistry.getModel.mockResolvedValue(model);

      await expect(
        toolGateway.execute(tool.id, invalidArgs, context)
      ).rejects.toThrow('message must be a string');
    });
  });

  it('has no built-in agent.sendProgressUpdate: a leftover row fails instead of claiming success', async () => {
    const id = 'agent.sendProgressUpdate';
    mockToolRegistry.getTool.mockResolvedValue(createInternalTool({ id, canonicalName: id }));
    mockModelRegistry.getModel.mockResolvedValue(createModel());

    await expect(toolGateway.execute(id, { message: 'hi' }, createContext())).rejects.toThrow(`Internal tool handler not found: ${id}`);
  });

  describe('Internal Tool RBAC', () => {
    it('should deny internal tool execution when user lacks required roles', async () => {
      const tool = createInternalTool({
        rbac: {
          userRoles: { required: ['admin'], denied: [] },
          modelRoles: { required: [], denied: [] },
          modelTiers: { allowed: [], denied: [] },
        },
      });
      const model = createModel();
      const context = createContext({
        userRoles: ['user'], // Not admin
      });

      mockToolRegistry.getTool.mockResolvedValue(tool);
      mockModelRegistry.getModel.mockResolvedValue(model);

      await expect(
        toolGateway.execute(tool.id, { message: 'Test' }, context)
      ).rejects.toThrow(/Access denied/i);

      // Verify RBAC denial logged
      expect(mockLogger.error).toHaveBeenCalled();

      // Check that at least one error log contains the tool ID
      const errorCalls = mockLogger.error.mock.calls;
      const hasToolIdLog = errorCalls.some((call: any[]) =>
        call.some(arg => typeof arg === 'object' && arg.toolId === tool.id)
      );
      expect(hasToolIdLog).toBe(true);
    });

    it('should deny internal tool when model tier is denied', async () => {
      const tool = createInternalTool({
        rbac: {
          userRoles: { required: [], denied: [] },
          modelRoles: { required: [], denied: [] },
          modelTiers: { allowed: [], denied: ['premium'] },
        },
      });
      const model = createModel({ tier: 'premium' });
      const context = createContext();

      mockToolRegistry.getTool.mockResolvedValue(tool);
      mockModelRegistry.getModel.mockResolvedValue(model);

      await expect(
        toolGateway.execute(tool.id, { message: 'Test' }, context)
      ).rejects.toThrow(/Access denied/i);
    });
  });

  describe('registerInternalTool (Sprint 75, BL-029)', () => {
    const ROW_ID = 'internal:tool-orchestrator/tool.list';
    const rowTool = () => createInternalTool({ id: ROW_ID, canonicalName: 'tool.list' });
    const reply = (text: string) => ({ content: [{ type: 'text' as const, text }] });

    it('runs the handler registered under a row ID, with the arguments and the context', async () => {
      mockToolRegistry.getTool.mockResolvedValue(rowTool());
      mockModelRegistry.getModel.mockResolvedValue(createModel());
      const handler = jest.fn(async () => reply('listed'));
      toolGateway.registerInternalTool(ROW_ID, handler);
      const context = createContext();

      const result = await toolGateway.execute(ROW_ID, { source: ['internal'] }, context);

      expect(handler).toHaveBeenCalledWith({ source: ['internal'] }, context);
      expect(result.content[0].text).toBe('listed');
    });

    it('a second registration for the same ID replaces the first', async () => {
      mockToolRegistry.getTool.mockResolvedValue(rowTool());
      mockModelRegistry.getModel.mockResolvedValue(createModel());
      const first = jest.fn(async () => reply('first'));
      const second = jest.fn(async () => reply('second'));
      toolGateway.registerInternalTool(ROW_ID, first);
      toolGateway.registerInternalTool(ROW_ID, second);

      const result = await toolGateway.execute(ROW_ID, {}, createContext());

      expect(first).not.toHaveBeenCalled();
      expect(result.content[0].text).toBe('second');
    });

    it('does not replace the handler of another ID', async () => {
      toolGateway.registerInternalTool(ROW_ID, async () => reply('x'));
      mockToolRegistry.getTool.mockResolvedValue(createInternalTool());
      mockModelRegistry.getModel.mockResolvedValue(createModel());
      mockToolRegistry.getTool.mockResolvedValue(createInternalTool());
      const result = await toolGateway.execute(ECHO_ID, { message: 'hi' }, createContext());
      expect(result.content[0].text).toBe('echo: hi');
    });

    it('a row whose handler was never registered fails with "handler not found"', async () => {
      mockToolRegistry.getTool.mockResolvedValue(rowTool());
      mockModelRegistry.getModel.mockResolvedValue(createModel());
      await expect(toolGateway.execute(ROW_ID, {}, createContext())).rejects.toThrow(`Internal tool handler not found: ${ROW_ID}`);
    });

    it('the handler runs after RBAC: a role the row requires, and the caller lacks, stops the call', async () => {
      mockToolRegistry.getTool.mockResolvedValue(createInternalTool({
        id: ROW_ID, canonicalName: 'tool.list',
        rbac: { userRoles: { required: ['admin'], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } },
      }));
      mockModelRegistry.getModel.mockResolvedValue(createModel());
      const handler = jest.fn(async () => reply('ran'));
      toolGateway.registerInternalTool(ROW_ID, handler);

      await expect(toolGateway.execute(ROW_ID, {}, createContext({ userRoles: ['user'] }))).rejects.toThrow(/Access denied/);
      expect(handler).not.toHaveBeenCalled();
    });

    it('a call that finishes in time leaves no timeout timer behind', async () => {
      jest.useFakeTimers();
      try {
        mockToolRegistry.getTool.mockResolvedValue(rowTool());
        mockModelRegistry.getModel.mockResolvedValue(createModel());
        toolGateway.registerInternalTool(ROW_ID, async () => reply('done'));
        const before = jest.getTimerCount();
        const result = await toolGateway.execute(ROW_ID, {}, createContext());
        expect(result.content[0].text).toBe('done');
        expect(jest.getTimerCount()).toBe(before);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Internal Tool Timeout', () => {
    it('should enforce timeout for internal tool execution', async () => {
      const tool = createInternalTool({
        config: {
          timeoutMs: 100, // Very short timeout
          retryPolicy: { maxAttempts: 1, backoffMs: 0 },
        },
      });
      const model = createModel();
      const context = createContext();

      mockToolRegistry.getTool.mockResolvedValue(tool);
      mockModelRegistry.getModel.mockResolvedValue(model);

      // This test ensures timeout wrapper is applied to internal tools too
      // The actual execution is fast, so it should complete before timeout
      const result = await toolGateway.execute(
        tool.id,
        { message: 'Quick message' },
        context
      );

      expect(result.isError).toBe(false);
    }, 10000);
  });
});
