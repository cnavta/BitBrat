import {
  endpointRequestPath,
  formatConfigRef,
  formatEndpointRef,
  formatSelectionRef,
  inlineConfigEndpoints,
  parseConfigRef,
  parseEndpointRef,
  parseSelectionRef,
} from '../references';

describe('endpoint references', () => {
  it.each(['root', 'ns:utility', 'ns:domain/creative', 'ns:platform/admin/config', 'ns:a-1/b-2'])('round-trips %s', (raw) => {
    const parsed = parseEndpointRef(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(formatEndpointRef(parsed.value)).toBe(raw);
  });

  it('maps to request paths', () => {
    expect(endpointRequestPath({ kind: 'root' })).toBe('/mcp');
    expect(endpointRequestPath({ kind: 'namespace', path: 'domain/creative' })).toBe('/mcp/domain/creative');
  });

  it.each([
    '',
    'http://evil.example/mcp',
    'https://staging.bitbrat.lan:3030',
    '//host/mcp',
    'ns:',
    'ns:/',
    'ns:Utility',
    'ns:a//b',
    'ns:a/b/',
    'ns:/a',
    'ns:a b',
    'ns:a?x=1',
    'ns:../etc',
    'ns:a,b',
    'namespace:utility',
    'ROOT',
  ])('rejects %p', (raw) => {
    expect(parseEndpointRef(raw).ok).toBe(false);
  });

  it('rejects over-long paths', () => {
    expect(parseEndpointRef(`ns:${'a'.repeat(201)}`).ok).toBe(false);
  });
});

describe('configuration references', () => {
  it('parses root and the consumer', () => {
    expect(parseConfigRef('root')).toEqual({ ok: true, value: { kind: 'root' } });
    expect(parseConfigRef('consumer:llm-bot')).toEqual({ ok: true, value: { kind: 'consumer', id: 'llm-bot' } });
  });

  it('normalises a namespace list like llm-bot does and reports the notes', () => {
    const r = parseConfigRef('ns:Utility, domain/creative,utility,domain,/image-gen-mcp/,Bad Name');
    expect(r.ok).toBe(true);
    if (!r.ok || r.value.kind !== 'namespaces') throw new Error('expected namespaces');
    expect(r.value.parsed.namespaces).toEqual(['utility', 'domain', 'image-gen-mcp']);
    expect(r.value.parsed.duplicates).toEqual(['utility']);
    expect(r.value.parsed.collapsed).toEqual([{ namespace: 'domain/creative', coveredBy: 'domain' }]);
    expect(r.value.parsed.rejected.map((x) => x.entry)).toEqual(['Bad Name']);
    expect(formatConfigRef(r.value)).toBe('ns:utility,domain,image-gen-mcp');
    expect(inlineConfigEndpoints(r.value)).toEqual(['ns:utility', 'ns:domain', 'ns:image-gen-mcp']);
  });

  it('round-trips a normalised value', () => {
    for (const raw of ['root', 'consumer:llm-bot', 'ns:utility', 'ns:domain,utility']) {
      const parsed = parseConfigRef(raw);
      if (!parsed.ok) throw new Error(parsed.error);
      expect(formatConfigRef(parsed.value)).toBe(raw);
    }
  });

  it('gives root the single endpoint "root"', () => {
    expect(inlineConfigEndpoints({ kind: 'root' })).toEqual(['root']);
  });

  it.each(['', 'ns:', 'ns:,,', 'ns:http://x', 'ns:Bad Name', 'consumer:other', 'consumer:', 'http://x/mcp', 'platform', 'ns:/'])('rejects %p', (raw) => {
    expect(parseConfigRef(raw).ok).toBe(false);
  });
});

describe('selection references', () => {
  it('round-trips tool and advertisement selections', () => {
    for (const raw of [
      'tool:mcp:get_state',
      'tool:mcp:utility/bit.info',
      'tool:internal:tool-orchestrator/tool.list',
      'adv:root|tool.list',
      'adv:ns:domain|domain/creative.generate_image',
    ]) {
      const parsed = parseSelectionRef(raw);
      if (!parsed.ok) throw new Error(`${raw}: ${parsed.error}`);
      expect(formatSelectionRef(parsed.value)).toBe(raw);
    }
  });

  it('splits an advertisement selection on the first bar only', () => {
    const r = parseSelectionRef('adv:root|a|b');
    expect(r).toEqual({ ok: true, value: { kind: 'adv', endpoint: { kind: 'root' }, name: 'a|b' } });
  });

  it('keeps a registry ID that contains colons and slashes intact', () => {
    expect(parseSelectionRef('tool:mcp:image-gen-mcp/generate_image')).toEqual({
      ok: true,
      value: { kind: 'tool', toolId: 'mcp:image-gen-mcp/generate_image' },
    });
  });

  it.each(['', 'tool:', 'tool:   ', 'adv:', 'adv:root', 'adv:root|', 'adv:http://x|name', 'adv:ns:Bad|name', 'other:x', 'mcp:get_state'])('rejects %p', (raw) => {
    expect(parseSelectionRef(raw).ok).toBe(false);
  });
});
