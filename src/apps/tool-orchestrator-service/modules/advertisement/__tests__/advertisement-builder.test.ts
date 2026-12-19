import type { ToolRegistryDocument } from '../../types';
import {
  advertisedName,
  isValidAdvertisedName,
  MAX_TOOL_NAME_LENGTH,
  planAdvertisements,
  ROOT_GROUP_ORDER,
  selectForScope,
  summariseRootCap,
  toolGroup,
  toolNameHash,
  type ToolGroup,
} from '../advertisement-builder';

const tool = (id: string, canonicalName: string | undefined, namespaces?: string[], origin = 'svc'): ToolRegistryDocument =>
  ({ id, canonicalName, namespaces, status: 'active', source: 'mcp', sourceMetadata: { mcpServer: { name: origin } } }) as unknown as ToolRegistryDocument;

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

// Sprint 381 (TA 5.1): the name never depends on namespaces.
describe('advertisedName', () => {
  const row = (over: Partial<ToolRegistryDocument> & { id: string; canonicalName?: string }): ToolRegistryDocument =>
    ({ status: 'active', source: 'mcp', sourceMetadata: { mcpServer: { name: 'utility' } }, ...over }) as unknown as ToolRegistryDocument;

  it('qualifies bit.* with the origin service, whatever its namespaces', () => {
    expect(advertisedName(row({ id: 't', canonicalName: 'bit.health', namespaces: ['fleet/utility'] }))).toEqual({ name: 'utility.bit.health', derivation: 'qualified' });
    expect(advertisedName(row({ id: 't', canonicalName: 'bit.health', namespaces: ['a', 'b'] }))).toEqual({ name: 'utility.bit.health', derivation: 'qualified' });
    expect(
      advertisedName(row({ id: 't', canonicalName: 'bit.info', source: 'internal', sourceMetadata: { bit: { name: 'tool-orchestrator' } } })),
    ).toEqual({ name: 'tool-orchestrator.bit.info', derivation: 'qualified' });
    expect(advertisedName(row({ id: 't', canonicalName: 'bit.info', sourceMetadata: { mcpServer: { name: 'Tavily Web Search' } } }))).toEqual({
      name: 'tavily-web-search.bit.info',
      derivation: 'qualified',
    });
  });

  it('uses the canonical name for a functional tool, with any namespaces', () => {
    expect(advertisedName(row({ id: 't', canonicalName: 'bid.create' }))).toEqual({ name: 'bid.create', derivation: 'canonical' });
    expect(advertisedName(row({ id: 't', canonicalName: 'state.get', namespaces: ['data/state', 'chat/memory'] }))).toEqual({
      name: 'state.get',
      derivation: 'canonical',
    });
  });

  it('uses the registry advertisedName override when set', () => {
    expect(advertisedName(row({ id: 't', canonicalName: 'tavily-search', advertisedName: 'web.search' }))).toEqual({ name: 'web.search', derivation: 'override' });
  });

  it('omits a tool without a canonical name', () => {
    expect(advertisedName(row({ id: 't', canonicalName: undefined, namespaces: ['x'] }))).toEqual({ omitted: 'missing-canonical-name' });
    expect(advertisedName(row({ id: 't', canonicalName: '' }))).toEqual({ omitted: 'missing-canonical-name' });
  });

  it('keeps a name of exactly 128 characters and cuts a longer one to 120 plus "_" and the hash of the ID', () => {
    expect(advertisedName(row({ id: 't', canonicalName: 'c'.repeat(128) }))).toEqual({ name: 'c'.repeat(128), derivation: 'canonical' });
    expect(advertisedName(row({ id: 'long-bare', canonicalName: 'e'.repeat(130) }))).toEqual({ name: `${'e'.repeat(120)}_1cgodf`, derivation: 'truncated' });
    const q = advertisedName(row({ id: 'long-truncated', canonicalName: `bit.${'d'.repeat(125)}` })) as { name: string; derivation: string };
    expect(q).toEqual({ name: `utility.bit.${'d'.repeat(108)}_gi3kq5`, derivation: 'truncated' });
  });

  it('never exceeds 128 characters', () => {
    for (const len of [1, 60, 120, 126, 127, 128, 129, 140, 500]) {
      for (const canonicalName of ['k'.repeat(len), `bit.${'k'.repeat(len)}`]) {
        const r = advertisedName(row({ id: `id-${len}`, canonicalName }));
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

  // Changed in BL-027 (TA 5.3, decision H11): was admin, platform, then domain tools, with admin and platform never dropped.
  it('root: admin tools, then domain tools, then platform tools; the first cap of them are selected', () => {
    const r = selectForScope(t, { kind: 'root', cap: 7 });
    expect(r.selected.map((x) => x.id)).toEqual(['a1', 'a2', 'a3', 'd1', 'd2', 'd3', 'p1']);
    expect(r.overCap.map((x) => x.id)).toEqual(['p2']);
  });

  it('root: the cap cuts through the order, so a platform tool goes before a domain tool and an admin tool before both', () => {
    const r = selectForScope(t, { kind: 'root', cap: 2 });
    expect(r.selected.map((x) => x.id)).toEqual(['a1', 'a2']);
    expect(r.overCap.map((x) => x.id)).toEqual(['a3', 'd1', 'd2', 'd3', 'p1', 'p2']);
  });

  it('root: the cap is exact at its edges (all fit, one short, zero)', () => {
    expect(selectForScope(t, { kind: 'root', cap: 8 })).toEqual({ selected: expect.any(Array), overCap: [] });
    expect(selectForScope(t, { kind: 'root', cap: 8 }).selected).toHaveLength(8);
    expect(selectForScope(t, { kind: 'root', cap: 7 }).overCap).toHaveLength(1);
    expect(selectForScope(t, { kind: 'root', cap: 0 }).selected).toEqual([]);
    expect(selectForScope(t, { kind: 'root', cap: 0 }).overCap).toHaveLength(8);
  });

  it('root: an unusable cap selects none (NaN, as parseInt of a bad MCP_MAX_TOOLS_LIST gives; or negative)', () => {
    for (const cap of [Number.NaN, -1, -50]) {
      const r = selectForScope(t, { kind: 'root', cap });
      expect(r.selected).toEqual([]);
      expect(r.overCap).toHaveLength(8);
    }
  });

  it('root: a fractional cap is cut down and an infinite one selects every tool', () => {
    expect(selectForScope(t, { kind: 'root', cap: 3.9 }).selected.map((x) => x.id)).toEqual(['a1', 'a2', 'a3']);
    expect(selectForScope(t, { kind: 'root', cap: Number.POSITIVE_INFINITY }).overCap).toEqual([]);
  });

  it('root: inside a group the order is ascending by id, whatever order the registry cache has', () => {
    const shuffled = [tool('d-b', 'x.b'), tool('d-c', 'x.c'), tool('d-a', 'x.a'), tool('p-b', 'bit.b'), tool('p-a', 'bit.a'), tool('a-b', 'tool.b'), tool('a-a', 'model.a')];
    const r = selectForScope(shuffled, { kind: 'root', cap: 100 });
    expect(r.selected.map((x) => x.id)).toEqual(['a-a', 'a-b', 'd-a', 'd-b', 'd-c', 'p-a', 'p-b']);
    const reversed = selectForScope([...shuffled].reverse(), { kind: 'root', cap: 100 });
    expect(reversed.selected.map((x) => x.id)).toEqual(r.selected.map((x) => x.id));
  });

  it('root: ids are compared as plain code units (upper case before lower case, "10" before "9"), not by locale', () => {
    const r = selectForScope([tool('mcp:b', 'x.1'), tool('mcp:B', 'x.2'), tool('mcp:a', 'x.3'), tool('mcp:10', 'x.4'), tool('mcp:9', 'x.5')], { kind: 'root', cap: 10 });
    expect(r.selected.map((x) => x.id)).toEqual(['mcp:10', 'mcp:9', 'mcp:B', 'mcp:a', 'mcp:b']);
  });

  it('root: does not change the list it is given', () => {
    const input = [tool('d2', 'x.2'), tool('a1', 'tool.a'), tool('d1', 'x.1')];
    const before = input.map((x) => x.id);
    selectForScope(input, { kind: 'root', cap: 2 });
    expect(input.map((x) => x.id)).toEqual(before);
  });

  it('root: a registry shaped like staging (204 platform, 55 domain, cap 200) advertises every domain tool and leaves 59 platform tools over the cap', () => {
    const platform = Array.from({ length: 204 }, (_, i) => tool(`internal:bit/${String(i).padStart(3, '0')}`, `bit.tool${i}`, ['platform']));
    const domain = Array.from({ length: 55 }, (_, i) => tool(`mcp:domain-${String(i).padStart(2, '0')}`, `work.${i}`, ['domain']));
    const r = selectForScope([...platform, ...domain], { kind: 'root', cap: 200 });
    expect(r.selected).toHaveLength(200);
    expect(r.selected.filter((x) => toolGroup(x) === 'domain')).toHaveLength(55);
    expect(r.selected.filter((x) => toolGroup(x) === 'platform')).toHaveLength(145);
    expect(r.overCap).toHaveLength(59);
    expect(r.overCap.every((x) => toolGroup(x) === 'platform')).toBe(true);
    // The platform tools that stay are the first 145 by id, so which ones stay does not depend on cache order.
    expect(r.selected.filter((x) => toolGroup(x) === 'platform').map((x) => x.id)).toEqual(platform.slice(0, 145).map((x) => x.id));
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
  it('a tool has the same name on root and on every namespace endpoint (capability and view)', () => {
    const t = tool('mcp:state.get', 'state.get', ['data/state', 'chat/memory'], 'state-engine');
    const b = tool('mcp:state-engine/bit.info', 'bit.info', ['fleet/state-engine'], 'state-engine');
    const names = (scope: Parameters<typeof planAdvertisements>[0]['scope']) =>
      planAdvertisements({ scope, registryTools: [t, b], ownTools: [] }).advertised.map((a) => a.name);
    expect(names({ kind: 'root', cap: 10 })).toEqual(['state.get', 'state-engine.bit.info']);
    expect(names({ kind: 'namespace', paths: ['data/state'] })).toEqual(['state.get', 'state-engine.bit.info']);
    expect(names({ kind: 'namespace', paths: ['chat/memory'] })).toEqual(['state.get', 'state-engine.bit.info']);
  });

  it('own tools are qualified with ownService when given', () => {
    const plan = planAdvertisements({ scope: { kind: 'root', cap: 10 }, registryTools: [], ownTools: [{ name: 'bit.info' }], ownService: 'tool-gateway' });
    expect(plan.advertised.map((x) => x.name)).toEqual(['tool-gateway.bit.info']);
  });

  it('registers registry tools in selection order, then own tools (bit.* qualified with tool-orchestrator)', () => {
    const plan = planAdvertisements({
      scope: { kind: 'root', cap: 200 },
      registryTools: [tool('t1', 'counter.get', ['utility']), tool('t2', 'plain')],
      ownTools: [{ name: 'tool.list', toolId: 'internal:tool-orchestrator/tool.list' }, { name: 'bit.info' }],
    });
    expect(plan.advertised).toEqual([
      { name: 'counter.get', toolId: 't1', derivation: 'canonical', origin: 'registry' },
      { name: 'plain', toolId: 't2', derivation: 'canonical', origin: 'registry' },
      { name: 'tool.list', toolId: 'internal:tool-orchestrator/tool.list', derivation: 'bare', origin: 'own' },
      { name: 'tool-orchestrator.bit.info', derivation: 'qualified', origin: 'own' },
    ]);
    expect(plan.omitted).toEqual([]);
  });

  it('reports the tools that do not fit under the cap as over-cap, in selection order', () => {
    const plan = planAdvertisements({
      scope: { kind: 'root', cap: 3 },
      registryTools: [tool('d1', 'dom.1', ['x']), tool('p1', 'bit.p1', ['p']), tool('d2', 'dom.2', ['x']), tool('d3', 'dom.3', ['x']), tool('a1', 'tool.a')],
      ownTools: [],
    });
    expect(plan.advertised.map((a) => a.toolId)).toEqual(['a1', 'd1', 'd2']);
    expect(plan.omitted).toEqual([
      { toolId: 'd3', reason: 'over-cap' },
      { toolId: 'p1', reason: 'over-cap' },
    ]);
  });

  it('a tool that is over the cap is not also checked for its name', () => {
    const plan = planAdvertisements({
      scope: { kind: 'root', cap: 1 },
      registryTools: [tool('a-ok', 'ok.tool', ['n']), tool('b-bad', 'bad name', ['n']), tool('c-nocanon', undefined, ['n'])],
      ownTools: [],
    });
    expect(plan.advertised.map((a) => a.toolId)).toEqual(['a-ok']);
    expect(plan.omitted).toEqual([
      { toolId: 'b-bad', reason: 'over-cap' },
      { toolId: 'c-nocanon', reason: 'over-cap' },
    ]);
  });

  it('reports duplicate-name, missing-canonical-name and invalid-name for tools that were selected', () => {
    const plan = planAdvertisements({
      scope: { kind: 'namespace', paths: ['n'] },
      registryTools: [tool('a', 'same', ['n']), tool('b', 'same', ['n']), tool('c', undefined, ['n']), tool('d', 'bad name', ['n']), tool('e', 'fine', ['n'])],
      ownTools: [{ name: 'ignored.on.namespace.scope' }],
    });
    expect(plan.advertised.map((x) => x.name)).toEqual(['same', 'fine']);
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
      registryTools: [tool('reg-bit-info', 'bit.info', undefined, 'tool-orchestrator'), tool('tool-orchestrator.bit.health', 'x.health', ['plat'])],
      ownTools: [{ name: 'bit.info' }, { name: 'bit.health' }, { name: 'bit.drain' }],
    });
    // The domain tool comes before the platform tool now (BL-027).
    expect(plan.advertised.map((x) => x.name)).toEqual(['x.health', 'tool-orchestrator.bit.info', 'tool-orchestrator.bit.drain']);
    expect(plan.advertised.map((x) => x.origin)).toEqual(['registry', 'registry', 'own']);
  });

  it('own tools with a row: one that is skipped is reported as omitted (duplicate-name); one without a row is not', () => {
    const plan = planAdvertisements({
      scope: { kind: 'root', cap: 10 },
      registryTools: [tool('reg-bit-info', 'bit.info', undefined, 'tool-orchestrator')],
      ownTools: [
        { name: 'bit.info', toolId: 'internal:tool-orchestrator/bit.info' }, // a registry tool took the name
        { name: 'bit.drain' },                                              // advertised
        { name: 'a:b', toolId: 'internal:tool-orchestrator/a:b' },          // first of two that sanitise to a_b
        { name: 'a/b', toolId: 'internal:tool-orchestrator/a/b' },          // second: duplicate
        { name: 'bit.info' },                                               // skipped, but has no row: nothing to report
      ],
    });
    expect(plan.advertised.map((x) => x.name)).toEqual(['tool-orchestrator.bit.info', 'tool-orchestrator.bit.drain', 'a_b']);
    expect(plan.omitted).toEqual([
      { toolId: 'internal:tool-orchestrator/bit.info', reason: 'duplicate-name' },
      { toolId: 'internal:tool-orchestrator/a/b', reason: 'duplicate-name' },
    ]);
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

describe('toolGroup', () => {
  it.each<[string | undefined, ToolGroup]>([
    ['tool.list', 'admin'], ['tool.', 'admin'], ['model.list', 'admin'], ['composition.run', 'admin'],
    ['bit', 'platform'], ['bit.info', 'platform'], ['bit.config.get', 'platform'],
    ['bitter', 'domain'], ['bits.info', 'domain'], ['tools.list', 'domain'], ['tool', 'domain'], ['model', 'domain'],
    ['counter.get', 'domain'], ['', 'domain'], [undefined, 'domain'],
  ])('puts %p in the %s group', (canonicalName, group) => {
    expect(toolGroup({ canonicalName } as { canonicalName: string })).toBe(group);
  });

  it('orders the groups admin, domain, platform', () => {
    expect([...ROOT_GROUP_ORDER]).toEqual(['admin', 'domain', 'platform']);
  });
});

describe('summariseRootCap', () => {
  const tools = [tool('a1', 'tool.a'), tool('a2', 'model.b'), tool('d1', 'x.1'), tool('d2', 'x.2'), tool('d3', 'x.3'), tool('p1', 'bit.p1'), tool('p2', 'bit.p2'), tool('p3', 'bit')];

  it('reports servable, advertised, omitted and the omitted tools per group', () => {
    const plan = planAdvertisements({ scope: { kind: 'root', cap: 4 }, registryTools: tools, ownTools: [{ name: 'bit.info' }] });
    expect(summariseRootCap(tools, plan, 4)).toEqual({
      servable: 8,
      advertised: 4,
      omitted: 4,
      omittedByGroup: { admin: 0, domain: 1, platform: 3 },
      cap: 4,
    });
  });

  it('counts an admin tool that the cap cuts, and does not count own tools as advertised', () => {
    const plan = planAdvertisements({ scope: { kind: 'root', cap: 1 }, registryTools: tools, ownTools: [{ name: 'bit.info' }, { name: 'bit.drain' }] });
    expect(summariseRootCap(tools, plan, 1)).toMatchObject({ advertised: 1, omitted: 7, omittedByGroup: { admin: 1, domain: 3, platform: 3 } });
  });

  it('is null when the cap left nothing out', () => {
    const plan = planAdvertisements({ scope: { kind: 'root', cap: 8 }, registryTools: tools, ownTools: [] });
    expect(summariseRootCap(tools, plan, 8)).toBeNull();
  });

  it('counts only the cap: a duplicate or an invalid name is not "omitted by the cap"', () => {
    const odd = [tool('x1', 'same', ['n']), tool('x2', 'same', ['n']), tool('x3', 'bad name', ['n'])];
    const plan = planAdvertisements({ scope: { kind: 'root', cap: 10 }, registryTools: odd, ownTools: [] });
    expect(plan.omitted).toHaveLength(2);
    expect(summariseRootCap(odd, plan, 10)).toBeNull();
  });

  it('keeps the cap it was given, also when it is not a number', () => {
    const plan = planAdvertisements({ scope: { kind: 'root', cap: Number.NaN }, registryTools: tools, ownTools: [] });
    const summary = summariseRootCap(tools, plan, Number.NaN);
    expect(summary).toMatchObject({ servable: 8, advertised: 0, omitted: 8 });
    expect(Number.isNaN(summary?.cap)).toBe(true);
  });
});
