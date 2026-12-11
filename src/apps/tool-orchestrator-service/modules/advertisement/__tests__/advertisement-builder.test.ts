import type { ToolRegistryDocument } from '../../types';
import {
  advertisedName,
  isValidAdvertisedName,
  MAX_TOOL_NAME_LENGTH,
  planAdvertisements,
  selectForScope,
  toolNameHash,
} from '../advertisement-builder';

const tool = (id: string, canonicalName: string | undefined, namespaces?: string[]): ToolRegistryDocument =>
  ({ id, canonicalName, namespaces, status: 'active', source: 'mcp' }) as unknown as ToolRegistryDocument;

/** The hash exactly as tool-orchestrator-service.ts has computed it since Sprint 68. */
const legacyHash = (id: string): string =>
  Math.abs(Array.from(id).reduce((acc, char) => ((acc << 5) - acc + char.charCodeAt(0)) | 0, 0)).toString(36).substring(0, 6);

describe('toolNameHash', () => {
  it.each(['mcp:a', 'long-truncated', 'long-bare', 'mcp:reflex/bit.health', 'ü-ids-with-unicode', ''])('equals the existing hash for %p', (id) => {
    expect(toolNameHash(id)).toBe(legacyHash(id));
  });
  it('matches the values pinned by the characterisation tests', () => {
    expect(toolNameHash('long-truncated')).toBe('gi3kq5');
    expect(toolNameHash('long-bare')).toBe('1cgodf');
  });
});

describe('advertisedName', () => {
  it('joins every namespace with "." before the canonical name', () => {
    expect(advertisedName(tool('t', 'bit.health', ['platform/admin', 'platform']))).toEqual({ name: 'platform/admin.platform.bit.health', derivation: 'namespaced' });
    expect(advertisedName(tool('t', 'grockle', ['domain', 'domain/creative', 'domain/image', 'creative/image', 'ai/generation']))).toEqual({
      name: 'domain.domain/creative.domain/image.creative/image.ai/generation.grockle',
      derivation: 'namespaced',
    });
  });

  it('uses the canonical name alone when there is no namespace', () => {
    expect(advertisedName(tool('t', 'plain.tool'))).toEqual({ name: 'plain.tool', derivation: 'namespaced' });
    expect(advertisedName(tool('t', 'plain.tool', []))).toEqual({ name: 'plain.tool', derivation: 'namespaced' });
  });

  it('omits a tool without a canonical name', () => {
    expect(advertisedName(tool('t', undefined, ['x']))).toEqual({ omitted: 'missing-canonical-name' });
    expect(advertisedName(tool('t', '', ['x']))).toEqual({ omitted: 'missing-canonical-name' });
  });

  it('keeps a name of exactly 128 characters, abbreviates one of 129, and truncates when abbreviating is not enough', () => {
    const exact = advertisedName(tool('t', 'c'.repeat(126), ['n']));
    expect(exact).toEqual({ name: `n.${'c'.repeat(126)}`, derivation: 'namespaced' });
    expect((exact as { name: string }).name).toHaveLength(MAX_TOOL_NAME_LENGTH);

    const over = advertisedName(tool('t', 'c'.repeat(126), ['nn'])); // 'nn.' + 126 = 129
    expect(over).toEqual({ name: `n.${'c'.repeat(126)}`, derivation: 'abbreviated' });
    expect((over as { name: string }).name).toHaveLength(MAX_TOOL_NAME_LENGTH);

    const stillOver = advertisedName(tool('t', 'c'.repeat(127), ['nn'])); // abbreviated is 'n.' + 127 = 129
    expect(stillOver).toMatchObject({ derivation: 'truncated' });
  });

  it('abbreviates each namespace to its first character when the full name is too long', () => {
    const r = advertisedName(tool('x', 'c'.repeat(100), ['alpha-namespace-segment-one/beta-two', 'gamma-namespace-segment-three/delta-four', 'epsilon-namespace-seg-five/zeta']));
    expect(r).toEqual({ name: `a.g.e.${'c'.repeat(100)}`, derivation: 'abbreviated' });
  });

  it('cuts the abbreviated name to 120 characters and appends "_" and the hash when it is still too long', () => {
    const r = advertisedName(tool('long-truncated', 'd'.repeat(125), ['alpha', 'beta'])) as { name: string; derivation: string };
    expect(r.derivation).toBe('truncated');
    expect(r.name).toBe(`a.b.${'d'.repeat(116)}_gi3kq5`);
    expect(r.name.length).toBeLessThanOrEqual(MAX_TOOL_NAME_LENGTH);
  });

  it('cuts the canonical name when there is no namespace', () => {
    const r = advertisedName(tool('long-bare', 'e'.repeat(130))) as { name: string; derivation: string };
    expect(r).toEqual({ name: `${'e'.repeat(120)}_1cgodf`, derivation: 'truncated' });
  });

  it('never exceeds 128 characters', () => {
    for (const len of [1, 60, 120, 126, 127, 128, 129, 140, 500]) {
      for (const namespaces of [undefined, ['a'], ['alpha', 'beta'], ['x/y/z', 'long-namespace-name']]) {
        const r = advertisedName(tool(`id-${len}`, 'k'.repeat(len), namespaces));
        if ('name' in r) expect(r.name.length).toBeLessThanOrEqual(MAX_TOOL_NAME_LENGTH);
      }
    }
  });
});

describe('isValidAdvertisedName', () => {
  it.each(['a', 'utility.counter.get', 'domain/creative.x', 'a-b_c.D9'])('accepts %p', (n) => expect(isValidAdvertisedName(n)).toBe(true));
  it.each(['', 'bad name', 'a:b', 'a@b', 'tab\there', 'ünï'])('rejects %p', (n) => expect(isValidAdvertisedName(n)).toBe(false));
});

describe('selectForScope', () => {
  const t = [
    tool('d1', 'dom.1', ['d']), tool('p1', 'bit.p1', ['p']), tool('a1', 'tool.a'), tool('d2', 'dom.2', ['d']),
    tool('p2', 'bit', ['p']), tool('a2', 'composition.b'), tool('d3', 'dom.3', ['d']), tool('a3', 'model.c'),
  ];

  it('root: admin tools, then platform tools, then domain tools that fit under the cap', () => {
    const r = selectForScope(t, { kind: 'root', cap: 7 });
    expect(r.selected.map((x) => x.id)).toEqual(['a1', 'a2', 'a3', 'p1', 'p2', 'd1', 'd2']);
    expect(r.overCap.map((x) => x.id)).toEqual(['d3']);
  });

  it('root: admin and platform tools are never dropped, even above the cap', () => {
    const r = selectForScope(t, { kind: 'root', cap: 2 });
    expect(r.selected.map((x) => x.id)).toEqual(['a1', 'a2', 'a3', 'p1', 'p2']);
    expect(r.overCap.map((x) => x.id)).toEqual(['d1', 'd2', 'd3']);
  });

  it('root: an unusable cap (NaN, as parseInt of a bad MCP_MAX_TOOLS_LIST gives) keeps only admin and platform tools', () => {
    const r = selectForScope(t, { kind: 'root', cap: Number.NaN });
    expect(r.selected.map((x) => x.id)).toEqual(['a1', 'a2', 'a3', 'p1', 'p2']);
    expect(r.overCap.map((x) => x.id)).toEqual(['d1', 'd2', 'd3']);
  });

  it('namespace: every tool, in the given order, no cap', () => {
    const r = selectForScope(t, { kind: 'namespace', paths: ['d'] });
    expect(r.selected.map((x) => x.id)).toEqual(t.map((x) => x.id));
    expect(r.overCap).toEqual([]);
  });

  it('treats a tool without a canonical name as a domain tool', () => {
    const r = selectForScope([tool('n', undefined, ['x']), tool('a', 'tool.a')], { kind: 'root', cap: 10 });
    expect(r.selected.map((x) => x.id)).toEqual(['a', 'n']);
  });
});

describe('planAdvertisements', () => {
  it('registers registry tools in selection order, then own tools bare', () => {
    const plan = planAdvertisements({
      scope: { kind: 'root', cap: 200 },
      registryTools: [tool('t1', 'counter.get', ['utility']), tool('t2', 'plain')],
      ownTools: [{ name: 'tool.list', toolId: 'internal:tool-orchestrator/tool.list' }, { name: 'bit.info' }],
    });
    expect(plan.advertised).toEqual([
      { name: 'utility.counter.get', toolId: 't1', derivation: 'namespaced', origin: 'registry' },
      { name: 'plain', toolId: 't2', derivation: 'namespaced', origin: 'registry' },
      { name: 'tool.list', toolId: 'internal:tool-orchestrator/tool.list', derivation: 'bare', origin: 'own' },
      { name: 'bit.info', derivation: 'bare', origin: 'own' },
    ]);
    expect(plan.omitted).toEqual([]);
  });

  it('reports the domain tools that do not fit under the cap as over-cap, in selection order', () => {
    const plan = planAdvertisements({
      scope: { kind: 'root', cap: 3 },
      registryTools: [tool('d1', 'dom.1', ['x']), tool('p1', 'bit.p1', ['p']), tool('d2', 'dom.2', ['x']), tool('d3', 'dom.3', ['x']), tool('a1', 'tool.a')],
      ownTools: [],
    });
    expect(plan.advertised.map((a) => a.toolId)).toEqual(['a1', 'p1', 'd1']);
    expect(plan.omitted).toEqual([
      { toolId: 'd2', reason: 'over-cap' },
      { toolId: 'd3', reason: 'over-cap' },
    ]);
  });

  it('a tool that is over the cap is not also checked for its name', () => {
    const plan = planAdvertisements({
      scope: { kind: 'root', cap: 1 },
      registryTools: [tool('ok', 'ok.tool', ['n']), tool('bad', 'bad name', ['n']), tool('nocanon', undefined, ['n'])],
      ownTools: [],
    });
    expect(plan.advertised.map((a) => a.toolId)).toEqual(['ok']);
    expect(plan.omitted).toEqual([
      { toolId: 'bad', reason: 'over-cap' },
      { toolId: 'nocanon', reason: 'over-cap' },
    ]);
  });

  it('reports duplicate-name, missing-canonical-name and invalid-name for tools that were selected', () => {
    const plan = planAdvertisements({
      scope: { kind: 'namespace', paths: ['n'] },
      registryTools: [tool('a', 'same', ['n']), tool('b', 'same', ['n']), tool('c', undefined, ['n']), tool('d', 'bad name', ['n']), tool('e', 'fine', ['n'])],
      ownTools: [{ name: 'ignored.on.namespace.scope' }],
    });
    expect(plan.advertised.map((x) => x.name)).toEqual(['n.same', 'n.fine']);
    expect(plan.omitted).toEqual([
      { toolId: 'b', reason: 'duplicate-name' },
      { toolId: 'c', reason: 'missing-canonical-name' },
      { toolId: 'd', reason: 'invalid-name' },
    ]);
  });

  it('first of two tools with one name wins, in selection order', () => {
    const plan = planAdvertisements({ scope: { kind: 'namespace', paths: ['dup'] }, registryTools: [tool('dup-a', 'same.name', ['dup']), tool('dup-b', 'same.name', ['dup'])], ownTools: [] });
    expect(plan.advertised.map((x) => x.toolId)).toEqual(['dup-a']);
  });

  it('own tools: characters outside A-Za-z0-9_.- become "_"', () => {
    const plan = planAdvertisements({ scope: { kind: 'root', cap: 10 }, registryTools: [], ownTools: [{ name: 'weird/name:x y' }] });
    expect(plan.advertised.map((x) => x.name)).toEqual(['weird_name_x_y']);
  });

  it('own tools: skipped when a registry tool took the name, or when its ID is the name', () => {
    const plan = planAdvertisements({
      scope: { kind: 'root', cap: 10 },
      registryTools: [tool('reg-bit-info', 'bit.info'), tool('bit.health', 'x.health', ['plat'])],
      ownTools: [{ name: 'bit.info' }, { name: 'bit.health' }, { name: 'bit.drain' }],
    });
    expect(plan.advertised.map((x) => x.name)).toEqual(['bit.info', 'plat.x.health', 'bit.drain']);
    expect(plan.advertised.map((x) => x.origin)).toEqual(['registry', 'registry', 'own']);
  });

  it('own tools: two own tools that sanitise to one name give one', () => {
    const plan = planAdvertisements({ scope: { kind: 'root', cap: 10 }, registryTools: [], ownTools: [{ name: 'a:b' }, { name: 'a/b' }] });
    expect(plan.advertised.map((x) => x.name)).toEqual(['a_b']);
  });

  it('is deterministic for the same input', () => {
    const input = { scope: { kind: 'root', cap: 3 } as const, registryTools: [tool('t1', 'a', ['n']), tool('t2', 'b', ['n']), tool('t3', 'bit.c', ['p']), tool('t4', 'd', ['n'])], ownTools: [{ name: 'bit.info' }] };
    expect(planAdvertisements(input)).toEqual(planAdvertisements(input));
  });
});
