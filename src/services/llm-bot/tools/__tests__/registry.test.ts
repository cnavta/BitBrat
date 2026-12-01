import { ToolRegistry, MAX_LLM_TOOL_NAME_LENGTH } from '../registry';
import { BitBratTool } from '../../../../types/tools';

// Name pattern and length the OpenAI API enforces for tools[n].name.
const PROVIDER_TOOL_NAME = /^[a-zA-Z0-9_-]{1,128}$/;

// Real staging id (2026-12-01): tool-orchestrator exposed a 125-character name, McpBridge added
// `mcp:`, and the 129-character result made OpenAI reject every llm-bot request.
const STAGING_LONG_ID =
  'mcp:domain.domain/streaming.platforms/obs.video/production.domain/data.domain/analytics.event-stream-analyzer.bit.config.describe';

function tool(id: string): BitBratTool {
  return { id, source: 'mcp', inputSchema: undefined, execute: async () => ({ id }) };
}

function registryWith(...ids: string[]): ToolRegistry {
  const registry = new ToolRegistry();
  for (const id of ids) registry.registerTool(tool(id));
  return registry;
}

describe('ToolRegistry LLM tool names', () => {
  it('keeps short names as the sanitized id', () => {
    const names = Object.keys(registryWith('mcp:reflex/bit.health', 'internal:get_bot_status').getTools());
    expect(names.sort()).toEqual(['internal_get_bot_status', 'mcp_reflex_bit_health']);
  });

  it('leaves a name of exactly the maximum length unchanged', () => {
    const id = 'mcp:' + 'a'.repeat(MAX_LLM_TOOL_NAME_LENGTH - 4);
    const [name] = Object.keys(registryWith(id).getTools());
    expect(name).toBe('mcp_' + 'a'.repeat(MAX_LLM_TOOL_NAME_LENGTH - 4));
    expect(name).toHaveLength(MAX_LLM_TOOL_NAME_LENGTH);
  });

  it('shortens the staging name that broke llm-bot to a valid provider name', () => {
    expect(STAGING_LONG_ID.length).toBe(129);
    const [name] = Object.keys(registryWith(STAGING_LONG_ID).getTools());
    expect(name.length).toBeLessThanOrEqual(MAX_LLM_TOOL_NAME_LENGTH);
    expect(name).toMatch(PROVIDER_TOOL_NAME);
    expect(name.startsWith('mcp_domain_domain_streaming_platforms_obs')).toBe(true);
    expect(name).toMatch(/_[0-9a-f]{8}$/);
  });

  it('gives the same shortened name on every call and in every registry', () => {
    const a = Object.keys(registryWith(STAGING_LONG_ID).getTools())[0];
    const b = Object.keys(registryWith(STAGING_LONG_ID).getTools())[0];
    expect(a).toBe(b);
  });

  it('keeps ids that differ only after the cut point distinct', () => {
    const base = 'mcp:' + 'x'.repeat(200);
    const tools = registryWith(`${base}.one`, `${base}.two`).getTools();
    const names = Object.keys(tools);
    expect(names).toHaveLength(2);
    expect(names[0]).not.toBe(names[1]);
    for (const name of names) expect(name).toMatch(PROVIDER_TOOL_NAME);
  });

  it('maps a shortened name back to its tool and keeps its execute function', async () => {
    const registry = registryWith(STAGING_LONG_ID, 'mcp:reflex/bit.health');
    const tools = registry.getTools();
    const name = Object.keys(tools).find((n) => n.startsWith('mcp_domain'))!;
    expect(registry.getToolBySanitizedName(name)?.id).toBe(STAGING_LONG_ID);
    await expect(tools[name].execute!({}, { userRoles: [] } as any)).resolves.toEqual({ id: STAGING_LONG_ID });
  });

  it('produces only valid provider names for every tool llm-bot saw on staging', () => {
    // The 9 over-length names in trace 66f16f5e-... plus typical short ones.
    const ids = [
      STAGING_LONG_ID,
      'mcp:d.d.p.v.d.d.t.domain.domain/streaming.platforms/obs.video/production.domain/data.domain/analytics.event_stream_analyzer._3ekxxr',
      'mcp:t.domain.domain/streaming.platforms/obs.video/production.domain/creative.domain/storytelling.creative/writing.get_current_scene',
      'mcp:tool-orchestrator/tool.list',
      'internal:list_available_tools',
    ];
    const names = Object.keys(registryWith(...ids).getTools());
    expect(names).toHaveLength(ids.length);
    for (const name of names) expect(name).toMatch(PROVIDER_TOOL_NAME);
  });
});
