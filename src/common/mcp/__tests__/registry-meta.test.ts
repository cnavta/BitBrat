import { buildRegistryMeta, readRegistryMeta, REGISTRY_META_KEY } from '../registry-meta';

describe('registry meta', () => {
  it('uses the agreed key', () => {
    expect(REGISTRY_META_KEY).toBe('bitbrat.ai/registry');
  });

  it('reads what it builds', () => {
    const meta = buildRegistryMeta('mcp:utility/bit.info', 'canonical');
    expect(meta).toEqual({ 'bitbrat.ai/registry': { toolId: 'mcp:utility/bit.info', derivation: 'canonical' } });
    expect(readRegistryMeta(meta)).toEqual({ toolId: 'mcp:utility/bit.info', derivation: 'canonical' });
  });

  it('keeps other keys out of the way', () => {
    expect(readRegistryMeta({ other: 1, ...buildRegistryMeta('x', 'bare') })).toEqual({ toolId: 'x', derivation: 'bare' });
  });

  it.each([undefined, null, 'text', 42, [], {}, { other: 1 }])('is absent for %p', (meta) => {
    expect(readRegistryMeta(meta)).toBe('absent');
  });

  it.each([
    { 'bitbrat.ai/registry': null },
    { 'bitbrat.ai/registry': 'x' },
    { 'bitbrat.ai/registry': [] },
    { 'bitbrat.ai/registry': {} },
    { 'bitbrat.ai/registry': { toolId: '', derivation: 'canonical' } },
    { 'bitbrat.ai/registry': { toolId: 5, derivation: 'canonical' } },
    { 'bitbrat.ai/registry': { toolId: 'x' } },
    { 'bitbrat.ai/registry': { toolId: 'x', derivation: 'guess' } },
    { 'bitbrat.ai/registry': { toolId: 'x', derivation: 7 } },
  ])('is malformed for %p', (meta) => {
    expect(readRegistryMeta(meta)).toBe('malformed');
  });

  it.each(['qualified', 'override', 'canonical', 'truncated', 'bare'] as const)('accepts derivation %s', (d) => {
    expect(readRegistryMeta(buildRegistryMeta('x', d))).toEqual({ toolId: 'x', derivation: d });
  });
});
