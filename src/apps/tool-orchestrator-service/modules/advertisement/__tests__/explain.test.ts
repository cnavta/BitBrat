import type { ToolRegistryDocument } from '../../types';
import { explainAdvertisement, type ExplainDeps } from '../explain';
import { isServableTool } from '../../lifecycle/tool-status-policy';

const row = (id: string, canonicalName: string | undefined, namespaces: string[], extra: Record<string, unknown> = {}): ToolRegistryDocument =>
  ({ id, canonicalName, namespaces, status: 'active', source: 'mcp', ...extra }) as unknown as ToolRegistryDocument;

const NOW = new Date('2026-12-11T12:00:00.000Z');

function deps(rows: ToolRegistryDocument[], over: Partial<ExplainDeps> = {}): ExplainDeps {
  const underPrefix = (ns: string, p: string) => ns === p || ns.startsWith(`${p}/`);
  return {
    getTool: async (id) => rows.find((r) => r.id === id) ?? null,
    isServable: isServableTool,
    rootRows: () => rows,
    queryNamespacePrefix: async (paths) => rows.filter((r) => (r.namespaces ?? []).some((ns) => paths.some((p) => underPrefix(ns, p)))),
    rootCap: 200,
    now: () => NOW,
    ...over,
  };
}

const explain = async (toolId: string, endpoint: string, d: ExplainDeps) => {
  const r = await explainAdvertisement({ toolId, endpoint }, d);
  if (!r.ok) throw new Error(`expected an explanation, got error: ${r.error}`);
  return r.explanation;
};

describe('explain: outcomes', () => {
  it('advertised: returns the name and derivation (namespaced)', async () => {
    const d = deps([row('t1', 'counter.get', ['utility'])]);
    expect(await explain('t1', 'root', d)).toEqual({
      toolId: 't1', endpoint: 'root', outcome: 'advertised', advertisedName: 'utility.counter.get', derivation: 'namespaced', evaluatedAt: NOW.toISOString(),
    });
    expect(await explain('t1', 'ns:utility', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'utility.counter.get', derivation: 'namespaced' });
  });

  it('advertised: abbreviated and truncated names carry their derivation', async () => {
    const long = row('long-abbreviated', 'c'.repeat(100), ['alpha-namespace-segment-one/beta-two', 'gamma-namespace-segment-three/delta-four']);
    const truncated = row('long-truncated', 'd'.repeat(125), ['alpha', 'beta']);
    const d = deps([long, truncated]);
    expect(await explain('long-abbreviated', 'root', d)).toMatchObject({ derivation: 'abbreviated', advertisedName: `a.g.${'c'.repeat(100)}` });
    expect(await explain('long-truncated', 'ns:alpha', d)).toMatchObject({ derivation: 'truncated', advertisedName: `a.b.${'d'.repeat(116)}_gi3kq5` });
  });

  it('not-found: the registry has no such row', async () => {
    expect(await explain('missing', 'root', deps([row('t1', 'x', [])]))).toEqual({
      toolId: 'missing', endpoint: 'root', outcome: 'omitted', reason: 'not-found', evaluatedAt: NOW.toISOString(),
    });
  });

  it('not-found: root serves from its cache, and a row the cache does not hold is not served', async () => {
    const r = row('t1', 'x', ['n']);
    expect(await explain('t1', 'root', deps([r], { rootRows: () => [] }))).toMatchObject({ outcome: 'omitted', reason: 'not-found' });
  });

  it('status-not-servable: disabled, deprecated for another reason, with the status as detail', async () => {
    const d = deps([
      row('off', 'a', ['n'], { status: 'disabled' }),
      row('old', 'b', ['n'], { status: 'deprecated', lifecycle: { deprecatedBy: 'self-import-cleanup' } }),
    ]);
    expect(await explain('off', 'root', d)).toMatchObject({ outcome: 'omitted', reason: 'status-not-servable', detail: { status: 'disabled' } });
    expect(await explain('old', 'ns:n', d)).toMatchObject({ outcome: 'omitted', reason: 'status-not-servable', detail: { status: 'deprecated' } });
  });

  it('is advertised when deprecated because its Bit stopped, or degraded (still servable)', async () => {
    const d = deps([
      row('stopped', 'a', ['n'], { status: 'deprecated', lifecycle: { deprecatedBy: 'bit.stopped' } }),
      row('slow', 'b', ['n'], { status: 'degraded' }),
    ]);
    expect(await explain('stopped', 'ns:n', d)).toMatchObject({ outcome: 'advertised' });
    expect(await explain('slow', 'root', d)).toMatchObject({ outcome: 'advertised' });
  });

  it('not-in-namespace: decided by the registry\'s namespace query, with the row\'s namespaces as detail', async () => {
    const d = deps([row('t1', 'x', ['utility']), row('t2', 'y', ['domain'])]);
    expect(await explain('t1', 'ns:domain', d)).toEqual({
      toolId: 't1', endpoint: 'ns:domain', outcome: 'omitted', reason: 'not-in-namespace', detail: { namespaces: ['utility'] }, evaluatedAt: NOW.toISOString(),
    });
  });

  it('not-in-namespace is the query\'s answer, not a second prefix test of the row', async () => {
    const r = row('t1', 'x', ['utility']);
    // The row's namespaces look like a match, but the registry query does not return it: omitted.
    expect(await explain('t1', 'ns:utility', deps([r], { queryNamespacePrefix: async () => [] }))).toMatchObject({ reason: 'not-in-namespace' });
    // The row's namespaces look like no match, but the registry query returns it: advertised.
    expect(await explain('t1', 'ns:other', deps([r], { queryNamespacePrefix: async () => [r] }))).toMatchObject({ outcome: 'advertised' });
  });

  // Sprint 75 (BL-027, TA 5.3): root orders admin, domain, platform, so the cap now cuts platform tools first.
  it('over-cap: a platform tool is left out before a domain tool, and is still advertised on its own namespace endpoint', async () => {
    const rows = [row('p1', 'bit.health', ['bit-x']), row('d1', 'one', ['n']), row('a1', 'tool.admin', [])];
    const d = deps(rows, { rootCap: 2 });
    expect(await explain('p1', 'root', d)).toEqual({
      toolId: 'p1', endpoint: 'root', outcome: 'omitted', reason: 'over-cap', detail: { cap: 2, servable: 3 }, evaluatedAt: NOW.toISOString(),
    });
    expect(await explain('d1', 'root', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'n.one' });
    expect(await explain('a1', 'root', d)).toMatchObject({ outcome: 'advertised' });
    expect(await explain('p1', 'ns:bit-x', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'bit-x.bit.health' });
  });

  it('over-cap: a domain tool beyond MCP_MAX_TOOLS_LIST on root, with cap and servable as detail', async () => {
    const rows = [row('d1', 'one', ['n']), row('d2', 'two', ['n']), row('a1', 'tool.admin', [])];
    const d = deps(rows, { rootCap: 2 });
    expect(await explain('d2', 'root', d)).toEqual({
      toolId: 'd2', endpoint: 'root', outcome: 'omitted', reason: 'over-cap', detail: { cap: 2, servable: 3 }, evaluatedAt: NOW.toISOString(),
    });
    expect(await explain('d1', 'root', d)).toMatchObject({ outcome: 'advertised' });
    expect(await explain('a1', 'root', d)).toMatchObject({ outcome: 'advertised' });
    // The same tool is not capped on its namespace endpoint.
    expect(await explain('d2', 'ns:n', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'n.two' });
  });

  it('duplicate-name: the second tool with the same advertised name', async () => {
    const d = deps([row('dup-a', 'same.name', ['dup']), row('dup-b', 'same.name', ['dup'])]);
    expect(await explain('dup-a', 'ns:dup', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'dup.same.name' });
    expect(await explain('dup-b', 'ns:dup', d)).toMatchObject({ outcome: 'omitted', reason: 'duplicate-name' });
    expect(await explain('dup-b', 'root', d)).toMatchObject({ outcome: 'omitted', reason: 'duplicate-name' });
  });

  it('missing-canonical-name: a row without a canonical name', async () => {
    const d = deps([row('nameless', undefined, ['n'])]);
    expect(await explain('nameless', 'ns:n', d)).toMatchObject({ outcome: 'omitted', reason: 'missing-canonical-name' });
    expect(await explain('nameless', 'root', d)).toMatchObject({ outcome: 'omitted', reason: 'missing-canonical-name' });
  });

  it('invalid-name: a name with a character outside A-Za-z0-9_.-/', async () => {
    const d = deps([row('bad', 'bad name', ['n'])]);
    expect(await explain('bad', 'ns:n', d)).toMatchObject({ outcome: 'omitted', reason: 'invalid-name' });
  });
});

describe('explain: input handling', () => {
  const d = deps([row('t1', 'x', ['n'])]);

  it.each(['', 'ns:', 'ns:Upper', 'ns:a//b', 'http://evil.example/mcp', 'consumer:llm-bot', 'root ', 'nsa'])(
    'an invalid endpoint reference (%p) is an error, not an explanation',
    async (endpoint) => {
      const r = await explainAdvertisement({ toolId: 't1', endpoint }, d);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/Invalid endpoint reference/);
    },
  );

  it('an empty toolId is an error', async () => {
    expect((await explainAdvertisement({ toolId: '', endpoint: 'root' }, d)).ok).toBe(false);
  });

  it('writes nothing: only the read dependencies are called', async () => {
    const calls: string[] = [];
    const spy: ExplainDeps = {
      ...d,
      getTool: async (id) => { calls.push('getTool'); return d.getTool(id); },
      queryNamespacePrefix: async (p) => { calls.push('queryNamespacePrefix'); return d.queryNamespacePrefix(p); },
    };
    await explainAdvertisement({ toolId: 't1', endpoint: 'ns:n' }, spy);
    expect(calls).toEqual(['getTool', 'queryNamespacePrefix']);
  });
});
