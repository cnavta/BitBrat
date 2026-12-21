import type { ToolRegistryDocument } from '../../types';
import { explainAdvertisement, type ExplainDeps } from '../explain';
import { isServableTool } from '../../lifecycle/tool-status-policy';

const row = (id: string, canonicalName: string | undefined, namespaces: string[], extra: Record<string, unknown> = {}): ToolRegistryDocument =>
  ({ id, canonicalName, namespaces, status: 'active', source: 'mcp', sourceMetadata: { mcpServer: { name: 'svc' } }, ...extra }) as unknown as ToolRegistryDocument;

const NOW = new Date('2026-12-11T12:00:00.000Z');

function deps(rows: ToolRegistryDocument[], over: Partial<ExplainDeps> = {}): ExplainDeps {
  const underPrefix = (ns: string, p: string) => ns === p || ns.startsWith(`${p}/`);
  return {
    getTool: async (id) => rows.find((r) => r.id === id) ?? null,
    isServable: isServableTool,
    rootRows: () => rows,
    ownToolNames: () => [],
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
  it('advertised: returns the name and derivation (canonical), the same on root and on every namespace', async () => {
    const d = deps([row('t1', 'counter.get', ['chat/counters', 'chat/extra'])]);
    expect(await explain('t1', 'root', d)).toEqual({
      toolId: 't1', endpoint: 'root', outcome: 'advertised', advertisedName: 'counter.get', derivation: 'canonical', evaluatedAt: NOW.toISOString(),
    });
    expect(await explain('t1', 'ns:chat/counters', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'counter.get', derivation: 'canonical' });
    expect(await explain('t1', 'ns:chat/extra', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'counter.get', derivation: 'canonical' });
  });

  it('advertised: qualified, override and truncated names carry their derivation', async () => {
    const bit = row('mcp:svc/bit.info', 'bit.info', ['fleet/svc']);
    const ext = row('mcp:tavily-search', 'tavily-search', ['research/web'], { advertisedName: 'web.search' });
    const truncated = row('long-bare', 'e'.repeat(130), ['alpha']);
    const d = deps([bit, ext, truncated]);
    expect(await explain('mcp:svc/bit.info', 'ns:fleet/svc', d)).toMatchObject({ derivation: 'qualified', advertisedName: 'svc.bit.info' });
    expect(await explain('mcp:tavily-search', 'root', d)).toMatchObject({ derivation: 'override', advertisedName: 'web.search' });
    expect(await explain('long-bare', 'ns:alpha', d)).toMatchObject({ derivation: 'truncated', advertisedName: `${'e'.repeat(120)}_1cgodf` });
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
    expect(await explain('d1', 'root', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'one' });
    expect(await explain('a1', 'root', d)).toMatchObject({ outcome: 'advertised' });
    expect(await explain('p1', 'ns:bit-x', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'svc.bit.health' });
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
    expect(await explain('d2', 'ns:n', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'two' });
  });

  it('duplicate-name: the second tool with the same advertised name', async () => {
    const d = deps([row('dup-a', 'same.name', ['dup']), row('dup-b', 'same.name', ['dup'])]);
    expect(await explain('dup-a', 'ns:dup', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'same.name' });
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

// Sprint 75 (BL-029): rows of the service's own tools. Root serves those bare, a namespace endpoint serves them as any row.
describe('explain: own-tool rows (BL-029)', () => {
  const ownRow = (name: string, extra: Record<string, unknown> = {}): ToolRegistryDocument =>
    ({
      id: `internal:tool-orchestrator/${name}`, canonicalName: name, namespaces: ['tool-orchestrator'], status: 'active', source: 'internal',
      sourceMetadata: { bit: { name: 'tool-orchestrator', version: '1.0.0' } }, ...extra,
    }) as unknown as ToolRegistryDocument;
  const OWN = ['tool.list', 'bit.info'];

  it('root: an own-tool row is advertised under its bare name, derivation bare', async () => {
    const d = deps([ownRow('tool.list'), ownRow('bit.info'), row('t1', 'counter.get', ['utility'])], { ownToolNames: () => OWN });
    expect(await explain('internal:tool-orchestrator/tool.list', 'root', d)).toEqual({
      toolId: 'internal:tool-orchestrator/tool.list', endpoint: 'root', outcome: 'advertised', advertisedName: 'tool.list', derivation: 'bare', evaluatedAt: NOW.toISOString(),
    });
  });

  it('namespace endpoint: a bit.* own-tool row is advertised as tool-orchestrator.<name>, qualified', async () => {
    const d = deps([ownRow('tool.list'), ownRow('bit.info')], { ownToolNames: () => OWN });
    expect(await explain('internal:tool-orchestrator/bit.info', 'ns:tool-orchestrator', d)).toMatchObject({
      outcome: 'advertised', advertisedName: 'tool-orchestrator.bit.info', derivation: 'qualified',
    });
  });

  it('root: an own-tool row does not count toward the cap and is not planned as a registry tool', async () => {
    // cap 1: one registry tool fits; the own tools are outside the cap
    const d = deps([ownRow('tool.list'), row('a', 'x', ['n']), row('b', 'y', ['n'])], { ownToolNames: () => ['tool.list'], rootCap: 1 });
    expect(await explain('internal:tool-orchestrator/tool.list', 'root', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'tool.list' });
    expect(await explain('a', 'root', d)).toMatchObject({ outcome: 'advertised' });
    expect(await explain('b', 'root', d)).toMatchObject({ outcome: 'omitted', reason: 'over-cap', detail: { cap: 1, servable: 2 } });
  });

  it('root: a registry tool that took the bare name wins, and the own-tool row is duplicate-name', async () => {
    const d = deps([ownRow('tool.list'), row('mcp:other', 'tool.list', [])], { ownToolNames: () => ['tool.list'] });
    expect(await explain('internal:tool-orchestrator/tool.list', 'root', d)).toMatchObject({ outcome: 'omitted', reason: 'duplicate-name' });
    expect(await explain('mcp:other', 'root', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'tool.list' });
  });

  it('root: an own tool is served whatever its row\'s status says, so a disabled row is still advertised', async () => {
    const d = deps([ownRow('tool.list', { status: 'disabled' })], { ownToolNames: () => ['tool.list'] });
    expect(await explain('internal:tool-orchestrator/tool.list', 'root', d)).toMatchObject({ outcome: 'advertised', advertisedName: 'tool.list' });
  });

  it('namespace endpoint: a disabled own-tool row is status-not-servable, as any row', async () => {
    const d = deps([ownRow('tool.list', { status: 'disabled' })], { ownToolNames: () => ['tool.list'] });
    expect(await explain('internal:tool-orchestrator/tool.list', 'ns:tool-orchestrator', d)).toMatchObject({
      outcome: 'omitted', reason: 'status-not-servable', detail: { status: 'disabled' },
    });
  });

  it('root: an own-tool row the cache does not hold is not-found', async () => {
    const r = ownRow('tool.list');
    const d = deps([r], { rootRows: () => [], ownToolNames: () => ['tool.list'] });
    expect(await explain(r.id, 'root', d)).toMatchObject({ outcome: 'omitted', reason: 'not-found' });
  });
});
