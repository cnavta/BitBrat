/**
 * Sprint 74 (BL-009): preparing tools for the LLM reads no database.
 *
 * Until this sprint LlmProfile.prepareToolsForLlm() queried `platform_tool_registry` once or twice
 * per tool on every llm-bot request and preferred a stored schema over the one delivered by MCP.
 * On staging (2026-12-08, read-only log count) 0 of 168 lookups in 4 requests returned a schema.
 */

import { LlmProfile } from '../llm-profile';
import type { LlmCapability } from '../llm-profile';

interface RecordedQuery {
  method: string;
  collection: string;
  options?: unknown;
}

/** A document store that records every call. It holds a schema that the old code would have used. */
function recordingStore() {
  const calls: RecordedQuery[] = [];
  const registrySchema = { type: 'object', properties: { fromRegistry: { type: 'string' } }, required: ['fromRegistry'] };
  const record = (method: string) => async (collection: string, options?: unknown) => {
    calls.push({ method, collection, options });
    return method === 'query' || method === 'getAll' ? [{ id: 'mcp:weather.forecast', inputSchema: registrySchema }] : { inputSchema: registrySchema };
  };
  return {
    calls,
    registrySchema,
    store: { query: jest.fn(record('query')), get: jest.fn(record('get')), getAll: jest.fn(record('getAll')) },
  };
}

function installProfile(resources: Record<string, unknown>) {
  const logs: Array<{ level: string; msg: string; context?: Record<string, unknown> }> = [];
  const logger = Object.fromEntries(
    ['debug', 'info', 'warn', 'error'].map((level) => [
      level,
      (msg: string, context?: Record<string, unknown>) => {
        logs.push({ level, msg, context });
      },
    ])
  );
  const getResource = jest.fn((name: string) => resources[name]);
  const bit: any = {
    getConfig: () => undefined,
    getLogger: () => logger,
    getResource,
    isMcpEnabled: () => false,
    registerTool: jest.fn(),
  };
  LlmProfile.install(bit);
  // Only what the calls under test log is of interest, not the profile's own install line.
  logs.length = 0;
  getResource.mockClear();
  return { llm: bit.llm as LlmCapability, logs, getResource };
}

const mcpSchema = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] };
const execute = jest.fn(async () => ({ content: [] }));

/** Names as llm-bot sees them: the sanitized forms the old code tried to map back to registry ids. */
const tools = (): Record<string, any> => ({
  mcp_weather_forecast: { id: 'mcp_weather_forecast', description: 'Forecast for a city', inputSchema: mcpSchema, execute },
  mcp_reflex_bit_health: { id: 'mcp_reflex_bit_health', description: 'Health', inputSchema: { type: 'object', properties: {} }, execute },
  'mcp:mcp_generate_image': { id: 'mcp:mcp_generate_image', description: 'Image', inputSchema: mcpSchema, execute },
  internal_get_bot_status: { id: 'internal_get_bot_status', description: 'Status', inputSchema: undefined, execute },
});

describe('LlmProfile.prepareToolsForLlm (Sprint 74 BL-009)', () => {
  it('issues no document store call while preparing tools', async () => {
    const recording = recordingStore();
    const { llm, getResource } = installProfile({ documentStore: recording.store });

    await llm.prepareToolsForLlm(tools());
    await llm.prepareToolsForLlm(tools());

    expect(recording.calls).toEqual([]);
    expect(recording.store.query).not.toHaveBeenCalled();
    // It does not even ask for the store.
    expect(getResource).not.toHaveBeenCalledWith('documentStore');
  });

  it('keeps the input schema delivered over MCP, even when the registry holds a different one', async () => {
    const recording = recordingStore();
    const { llm } = installProfile({ documentStore: recording.store });

    const prepared = await llm.prepareToolsForLlm(tools());

    expect(prepared.mcp_weather_forecast.inputSchema).toBe(mcpSchema);
    expect(prepared['mcp:mcp_generate_image'].inputSchema).toBe(mcpSchema);
    expect(JSON.stringify(prepared)).not.toContain('fromRegistry');
  });

  it('returns every tool under its own name with its description and execute function', async () => {
    const { llm } = installProfile({});
    const input = tools();

    const prepared = await llm.prepareToolsForLlm(input);

    expect(Object.keys(prepared)).toEqual(Object.keys(input));
    for (const [name, tool] of Object.entries(input)) {
      expect(prepared[name]).toEqual({ description: tool.description, inputSchema: tool.inputSchema, execute: tool.execute });
      expect(prepared[name].execute).toBe(execute);
    }
  });

  it('leaves a tool without an MCP schema without a schema, and counts it in the log line', async () => {
    const { llm, logs } = installProfile({ documentStore: recordingStore().store });

    const prepared = await llm.prepareToolsForLlm(tools());

    expect(prepared.internal_get_bot_status.inputSchema).toBeUndefined();
    expect(logs.filter((l) => l.msg === 'bit.llm.prepareToolsForLlm.complete')).toEqual([
      { level: 'info', msg: 'bit.llm.prepareToolsForLlm.complete', context: { totalTools: 4, withSchema: 3, withoutSchema: 1 } },
    ]);
  });

  it('logs nothing about registry lookups or name mapping', async () => {
    const { llm, logs } = installProfile({ documentStore: recordingStore().store });

    const odd: any = { id: 'not-an-mcp-name', description: 'x', inputSchema: mcpSchema, execute };
    await llm.prepareToolsForLlm({ ...tools(), odd_name: odd });

    expect(logs.map((l) => l.msg)).toEqual(['bit.llm.prepareToolsForLlm.complete']);
  });

  it('handles an empty tool set', async () => {
    const { llm, logs } = installProfile({});

    expect(await llm.prepareToolsForLlm({})).toEqual({});
    expect(logs[0].context).toEqual({ totalTools: 0, withSchema: 0, withoutSchema: 0 });
  });
});
