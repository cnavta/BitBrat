/**
 * Sprint 74 (BL-012, D8): llm-bot warns when the tools offered to the model exceed
 * LLM_TOOL_COUNT_WARN, once per distinct tool list, and offers every tool all the same.
 */
import { z } from 'zod';

jest.mock('ai', () => ({
  generateText: jest.fn(),
  stepCountIs: jest.fn(() => undefined),
}));

jest.mock('../../common/llm/provider-factory', () => ({
  getLlmProvider: jest.fn(() => 'mock-provider'),
}));

import { generateText } from 'ai';
import { processEvent } from './processor';
import { Bit } from '../../common/base-server';
import { InternalEventV2 } from '../../types/events';
import { ToolListWarner } from '../../common/tool-count-warning';

class TestServer extends Bit {
  public llm = { prepareToolsForLlm: jest.fn(async (tools: any) => tools) };
  constructor() { super({ serviceName: 'test-llm-bot' }); }
}

function request(correlationId: string): InternalEventV2 {
  return {
    v: '2',
    source: 'test',
    correlationId,
    type: 'llm.request.v1',
    message: { id: 'm1', role: 'user', text: 'hello' },
    identity: { external: { id: 'user-1', platform: 'test', roles: [] } },
    ingress: { ingressAt: new Date().toISOString(), source: 'test' },
    egress: { destination: 'internal.egress.v1' },
    routingSlip: [{ id: 'llm-bot', status: 'PENDING', nextTopic: 'internal.finalize.v1' }],
    annotations: [
      { id: 'a1', kind: 'prompt', source: 'test', createdAt: new Date().toISOString(), value: 'answer' },
    ],
  } as any;
}

/** A registry with n tools. Names are not in alphabetical order, so a re-sort would show. */
function registryWith(n: number) {
  const tools: Record<string, any> = {};
  for (let i = n - 1; i >= 0; i--) {
    tools[`mcp_tool_${i}`] = {
      id: `mcp:tool_${i}`, source: 'mcp', description: `tool ${i}`, inputSchema: z.object({ q: z.string() }), execute: jest.fn(),
    };
  }
  return { getTools: () => tools } as any;
}

const WARNING = 'llm_bot.tool_count_above_threshold';

describe('llm-bot: tool-count warning (LLM_TOOL_COUNT_WARN)', () => {
  const OLD = {
    USER_CTX: process.env.USER_CONTEXT_ENABLED,
    DISP: process.env.DISPOSITION_PROMPT_INJECTION_ENABLED,
  };
  let server: TestServer;
  let warn: jest.SpyInstance;
  const warnings = () => warn.mock.calls.filter(([msg]) => msg === WARNING).map(([, context]) => context);
  const offered = (call = 0) => Object.keys((generateText as jest.Mock).mock.calls[call][0].tools);

  beforeAll(() => {
    process.env.USER_CONTEXT_ENABLED = 'false';
    process.env.DISPOSITION_PROMPT_INJECTION_ENABLED = 'false';
  });

  afterAll(() => {
    if (OLD.USER_CTX === undefined) delete process.env.USER_CONTEXT_ENABLED; else process.env.USER_CONTEXT_ENABLED = OLD.USER_CTX;
    if (OLD.DISP === undefined) delete process.env.DISPOSITION_PROMPT_INJECTION_ENABLED; else process.env.DISPOSITION_PROMPT_INJECTION_ENABLED = OLD.DISP;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (generateText as jest.Mock).mockResolvedValue({ text: 'done', steps: [], toolCalls: [], toolResults: [] });
    server = new TestServer();
    warn = jest.spyOn(server.getLogger(), 'warn');
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('warns once with the count and the threshold when 101 tools are offered', async () => {
    const registry = registryWith(101);
    const toolCountWarner = new ToolListWarner(100);

    expect(await processEvent(server, request('c-1'), { registry, toolCountWarner })).toBe('OK');
    expect(await processEvent(server, request('c-2'), { registry, toolCountWarner })).toBe('OK');
    expect(await processEvent(server, request('c-3'), { registry, toolCountWarner })).toBe('OK');

    expect(warnings()).toEqual([expect.objectContaining({
      correlationId: 'c-1', toolCount: 101, threshold: 100, setting: 'LLM_TOOL_COUNT_WARN',
    })]);
  });

  it('offers every tool, in the registry order, with and without the warning', async () => {
    const registry = registryWith(101);
    const expected = Object.keys(registry.getTools());

    await processEvent(server, request('c-1'), { registry, toolCountWarner: new ToolListWarner(100) }); // warns
    await processEvent(server, request('c-2'), { registry, toolCountWarner: new ToolListWarner(0) }); // off
    await processEvent(server, request('c-3'), { registry }); // no warner

    expect(warnings()).toHaveLength(1);
    expect(offered(0)).toEqual(expected);
    expect(offered(1)).toEqual(expected);
    expect(offered(2)).toEqual(expected);
    expect(expected).toHaveLength(101);
    expect(expected[0]).toBe('mcp_tool_100'); // not sorted
  });

  it('logs nothing at the threshold or below it', async () => {
    const toolCountWarner = new ToolListWarner(100);
    await processEvent(server, request('c-1'), { registry: registryWith(100), toolCountWarner });
    await processEvent(server, request('c-2'), { registry: registryWith(3), toolCountWarner });
    await processEvent(server, request('c-3'), { registry: registryWith(0), toolCountWarner });

    expect(warnings()).toEqual([]);
    expect(offered(0)).toHaveLength(100);
  });

  it('warns again when the tool list changes', async () => {
    const toolCountWarner = new ToolListWarner(100);
    await processEvent(server, request('c-1'), { registry: registryWith(101), toolCountWarner });
    await processEvent(server, request('c-2'), { registry: registryWith(101), toolCountWarner });
    await processEvent(server, request('c-3'), { registry: registryWith(105), toolCountWarner });
    await processEvent(server, request('c-4'), { registry: registryWith(105), toolCountWarner });

    expect(warnings().map((w) => [w.correlationId, w.toolCount])).toEqual([['c-1', 101], ['c-3', 105]]);
  });

  it('counts the tools offered after role filtering, not the registry size', async () => {
    const registry = registryWith(101);
    const tools = registry.getTools();
    tools.mcp_tool_0.requiredRoles = ['admin'];
    tools.mcp_tool_1.requiredRoles = ['admin'];

    await processEvent(server, request('c-1'), { registry, toolCountWarner: new ToolListWarner(100) });

    expect(offered(0)).toHaveLength(99);
    expect(warnings()).toEqual([]);
  });

  it('uses a configured threshold', async () => {
    await processEvent(server, request('c-1'), { registry: registryWith(6), toolCountWarner: new ToolListWarner(5) });
    expect(warnings()).toEqual([expect.objectContaining({ toolCount: 6, threshold: 5 })]);
  });
});
