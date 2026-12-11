/**
 * Sprint 75 (BL-010, technical-architecture.md section 5.2): tool-orchestrator adds `_meta['bitbrat.ai/registry']`
 * to every registry tool it advertises. llm-bot, tool-gateway and tool-orchestrator itself read tools through
 * `McpBridge.translateTool`, which must give the same result with and without that key.
 */
import { McpBridge } from '../bridge';
import { buildRegistryMeta } from '../registry-meta';

describe('McpBridge.translateTool with the registry identity in _meta (BL-010)', () => {
  const bridge = new McpBridge({} as any, 'tool-orchestrator');
  const base = {
    name: 'utility.counter.get',
    description: 'Get a counter',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
    scopes: ['counter:read'],
  };
  const plain = (t: ReturnType<McpBridge['translateTool']>) => ({
    ...t,
    execute: typeof t.execute,
    inputSchema: (t.inputSchema as any).jsonSchema,
  });

  it('gives the same BitBratTool whether or not _meta is present', () => {
    const without = bridge.translateTool(base);
    const withMeta = bridge.translateTool({ ...base, _meta: buildRegistryMeta('mcp:counter.get', 'namespaced') } as any);
    expect(plain(withMeta)).toEqual(plain(without));
    expect(withMeta.id).toBe('mcp:utility.counter.get');
  });

  it('copies no part of _meta into the translated tool', () => {
    const withMeta = bridge.translateTool({ ...base, _meta: buildRegistryMeta('mcp:counter.get', 'truncated') } as any);
    expect(JSON.stringify(plain(withMeta))).not.toContain('bitbrat.ai/registry');
    expect(JSON.stringify(plain(withMeta))).not.toContain('truncated');
  });

  it('is unaffected by a malformed _meta', () => {
    const withBad = bridge.translateTool({ ...base, _meta: { 'bitbrat.ai/registry': 42 } } as any);
    expect(plain(withBad)).toEqual(plain(bridge.translateTool(base)));
  });
});
