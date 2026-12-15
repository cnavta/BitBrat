import { REGISTRY_META_KEY } from '../../../../../common/mcp/registry-meta';
import { comparisonSchema, type CatalogRecord, type Comparison } from '../../../../../types/tool-workbench';
import type { RegistrySnapshot } from '../registry-snapshot';
import { createApiHarness, type ApiHarness } from './support/api-harness';
import { StubLlmBot } from './support/stub-llm-bot';
import { StubMcpServer, type StubRequest } from './support/stub-mcp-server';

const REGISTRY_ROWS: CatalogRecord[] = [
  { id: 'internal:tool-orchestrator/tool.list', canonicalName: 'tool.list', source: 'internal', status: 'active', namespaces: [] },
  { id: 'mcp:alpha', canonicalName: 'alpha', description: 'The alpha tool', source: 'mcp', status: 'active', namespaces: ['utility'] },
  { id: 'mcp:beta', canonicalName: 'beta', source: 'mcp', status: 'deprecated', namespaces: ['domain'] },
];
const snapshot = (rows = REGISTRY_ROWS): RegistrySnapshot => ({
  available: true, snapshotAt: '2026-12-12T01:00:00.000Z', rows, ids: new Set(rows.map((r) => r.id)),
});

type Served = Array<[name: string, toolId?: string]>;
const listed = (served: Served) => served.map(([name, toolId]) => ({
  name, description: `about ${name}`, inputSchema: { type: 'object' },
  ...(toolId && { _meta: { [REGISTRY_META_KEY]: { toolId, derivation: 'namespaced' } } }),
}));

/** What each endpoint advertises in the default scenario. */
const ROOT: Served = [
  ['tool.list', 'internal:tool-orchestrator/tool.list'],
  ['utility.alpha', 'mcp:alpha'],
  ['domain.beta', 'mcp:beta'],
  ['alpha'], // looks like the utility spelling of alpha, but carries no assertion
  ['only_on_root'],
];
const UTILITY: Served = [['alpha', 'mcp:alpha'], ['utility_only']];

const connected = { status: 'connected' };
const row = (c: Comparison, key: string) => {
  const found = c.rows.find((r) => r.key === key);
  if (!found) throw new Error(`no row ${key}; rows: ${c.rows.map((r) => r.key).join(', ')}`);
  return found;
};

describe('GET /api/v1/tools/comparison', () => {
  const mcp = new StubMcpServer();
  const llm = new StubLlmBot();
  let harness: ApiHarness | undefined;
  let registryGet: jest.Mock;
  let servedByPath: Record<string, Served | 'fail'>;

  const listCalls = (path: string) => mcp.rpcCalls('tools/list').filter((r) => r.path === path).length;
  const open = async (registry: RegistrySnapshot = snapshot(), extra: Parameters<typeof createApiHarness>[0] = {}) => {
    registryGet = jest.fn(async () => registry);
    harness = await createApiHarness({
      env: { TOOL_ORCHESTRATOR_URL: `${mcp.url}/mcp`, LLM_BOT_URL: llm.url },
      overrides: { registry: { get: registryGet } as never },
      ...extra,
    });
    return harness;
  };
  const compare = async (query: string): Promise<Comparison> => {
    const res = await (harness as ApiHarness).get(`/api/v1/tools/comparison?${query}`);
    expect([query, res.status]).toEqual([query, 200]);
    return comparisonSchema.parse(res.body);
  };

  beforeAll(async () => { await mcp.start(); await llm.start(); });
  afterAll(async () => { await mcp.stop(); await llm.stop(); });
  beforeEach(() => {
    mcp.reset();
    servedByPath = { '/mcp': ROOT, '/mcp/utility': UTILITY };
    mcp.handlers.list = (req: StubRequest) => {
      const served = servedByPath[req.path];
      if (served === 'fail') return { status: 500, body: 'boom' };
      return { result: { tools: listed(served ?? []) } };
    };
    llm.serve({ 'tool-orchestrator': connected, 'tool-orchestrator:utility': connected });
  });
  afterEach(async () => { await harness?.close(); harness = undefined; });

  it('returns the Comparison: both resolved configurations and each observation without its advertisement list', async () => {
    await open();
    const res = await (harness as ApiHarness).get('/api/v1/tools/comparison?a=root&b=ns:utility');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const c = comparisonSchema.parse(res.body);
    expect(c.environment).toBe('staging');
    expect(Date.parse(c.generatedAt)).not.toBeNaN();
    expect(c.sides.a.configuration).toMatchObject({ ref: 'root', source: 'inline', endpoints: ['root'] });
    expect(c.sides.b.configuration).toMatchObject({ ref: 'ns:utility', endpoints: ['ns:utility'] });
    expect(c.sides.a.observations).toHaveLength(1);
    expect(c.sides.a.observations[0]).toMatchObject({ endpoint: 'root', path: '/mcp', state: 'complete', pages: 1, count: ROOT.length, fromCache: false });
    expect(c.sides.b.observations[0]).toMatchObject({ endpoint: 'ns:utility', path: '/mcp/utility', state: 'complete', count: UTILITY.length });
    for (const o of [...c.sides.a.observations, ...c.sides.b.observations]) {
      expect('advertisements' in o).toBe(false);
      expect(Date.parse(o.capturedAt)).not.toBeNaN();
    }
    expect(c.registry).toEqual({ available: true, snapshotAt: '2026-12-12T01:00:00.000Z' });
    expect(JSON.stringify(res.body)).not.toContain('127.0.0.1');
  });

  it('AC-4: rows are same, different spelling, or only on one side, and registry identities carry their record', async () => {
    await open();
    const c = await compare('a=root&b=ns:utility');
    const tool = row(c, 'tool:internal:tool-orchestrator/tool.list');
    expect(tool.difference).toBe('only-a');
    expect(tool.a).toEqual({ state: 'advertised', advertisements: [{ endpoint: 'root', name: 'tool.list' }] });
    expect(tool.b).toEqual({ state: 'absent', advertisements: [] });

    const alpha = row(c, 'tool:mcp:alpha');
    expect(alpha.difference).toBe('spelling'); // utility.alpha on root, alpha on ns:utility
    expect(alpha.identity).toEqual({ kind: 'registry', toolId: 'mcp:alpha', registryRecord: 'found', canonicalName: 'alpha', source: 'mcp', status: 'active', namespaces: ['utility'] });
    expect(row(c, 'tool:mcp:beta').difference).toBe('only-a');
    expect(row(c, 'name:utility_only').difference).toBe('only-b');

    expect(c.summary).toEqual({ same: 0, spelling: 1, onlyA: 4, onlyB: 1, indeterminate: 0, unresolved: 3 });
    expect(c.rows).toHaveLength(6);
    expect(Object.values(c.summary).slice(0, 5).reduce((x, y) => x + y, 0)).toBe(c.rows.length);
  });

  it('same: the same registry tool under the same name on both sides', async () => {
    servedByPath['/mcp/utility'] = [['utility.alpha', 'mcp:alpha']];
    await open();
    const c = await compare('a=root&b=ns:utility');
    expect(row(c, 'tool:mcp:alpha').difference).toBe('same');
  });

  it('AC-6: a name without an assertion is its own row and is never grouped with another spelling', async () => {
    await open();
    const c = await compare('a=root&b=ns:utility');
    // root advertises "alpha" with no assertion; ns:utility advertises "alpha" as mcp:alpha. Same text, different rows.
    const unasserted = row(c, 'name:alpha');
    expect(unasserted.identity).toEqual({ kind: 'unresolved', name: 'alpha' });
    expect(unasserted.a.advertisements).toEqual([{ endpoint: 'root', name: 'alpha' }]);
    expect(unasserted.b).toEqual({ state: 'absent', advertisements: [] });
    expect(unasserted.difference).toBe('only-a');
    expect(row(c, 'tool:mcp:alpha').b.advertisements).toEqual([{ endpoint: 'ns:utility', name: 'alpha' }]);
  });

  it('AC-5: a tool advertised by two endpoints of one side is one row listing both', async () => {
    await open();
    const c = await compare('a=consumer:llm-bot&b=root');
    expect(c.sides.a.configuration).toMatchObject({ endpoints: ['root', 'ns:utility'], source: 'consumer' });
    const alpha = row(c, 'tool:mcp:alpha');
    expect(alpha.a).toEqual({
      state: 'advertised',
      advertisements: [{ endpoint: 'ns:utility', name: 'alpha' }, { endpoint: 'root', name: 'utility.alpha' }],
    });
    expect(c.rows.filter((r) => r.identity.kind === 'registry' && r.identity.toolId === 'mcp:alpha')).toHaveLength(1);
  });

  it('AC-7: a failing endpoint gives 200, a failed observation, complete others, and no row absent on the failing side', async () => {
    servedByPath['/mcp'] = 'fail';
    await open();
    const c = await compare('a=root&b=ns:utility');
    expect(c.sides.a.observations[0]).toMatchObject({ endpoint: 'root', state: 'failed', pages: 0, count: 0, error: { code: 'http' } });
    expect(c.sides.b.observations[0]).toMatchObject({ endpoint: 'ns:utility', state: 'complete' });
    expect(c.rows.length).toBeGreaterThan(0);
    for (const r of c.rows) {
      expect(r.a.state).toBe('unknown');
      expect(r.difference).toBe('indeterminate');
    }
    expect(c.summary).toMatchObject({ onlyA: 0, onlyB: 0, indeterminate: c.rows.length });
  });

  it('a partial observation still shows what it read, and absence on that side stays unknown', async () => {
    mcp.handlers.list = (req) => {
      const cursor = (req.rpc?.params as { cursor?: string } | undefined)?.cursor;
      if (req.path !== '/mcp') return { result: { tools: listed(UTILITY) } };
      return cursor === undefined
        ? { result: { tools: listed([['tool.list', 'internal:tool-orchestrator/tool.list']]), nextCursor: 'p1' } }
        : { status: 500 };
    };
    await open();
    const c = await compare('a=root&b=ns:utility');
    expect(c.sides.a.observations[0]).toMatchObject({ state: 'partial', pages: 1, count: 1 });
    expect(row(c, 'tool:internal:tool-orchestrator/tool.list').a.state).toBe('advertised');
    expect(row(c, 'tool:mcp:alpha').a.state).toBe('unknown'); // not seen, but the capture was incomplete
    expect(row(c, 'tool:mcp:alpha').difference).toBe('indeterminate');
  });

  it('an endpoint in both configurations is observed once per request, also with refresh', async () => {
    await open();
    await compare('a=root&b=consumer:llm-bot'); // root on both sides
    expect(listCalls('/mcp')).toBe(1);
    expect(listCalls('/mcp/utility')).toBe(1);
    expect(mcp.rpcCalls('initialize')).toHaveLength(2);

    await compare('a=root&b=consumer:llm-bot'); // served from the observation cache
    expect(listCalls('/mcp')).toBe(1);

    await compare('a=root&b=consumer:llm-bot&refresh=1'); // refresh captures again, but still once per endpoint
    expect(listCalls('/mcp')).toBe(2);
    expect(listCalls('/mcp/utility')).toBe(2);
  });

  it('an unreadable registry gives registry.available false and rows with registryRecord missing', async () => {
    await open({ available: false, error: { code: 'timeout', message: 'x' } });
    const c = await compare('a=root&b=ns:utility');
    expect(c.registry).toEqual({ available: false });
    const alpha = row(c, 'tool:mcp:alpha');
    expect(alpha.identity).toEqual({ kind: 'registry', toolId: 'mcp:alpha', registryRecord: 'missing' });
    expect(alpha.difference).toBe('spelling'); // the comparison itself is unaffected
    for (const r of c.rows) if (r.identity.kind === 'registry') expect(r.identity.registryRecord).toBe('missing');
    expect(c.rows.length).toBeGreaterThan(0);
  });

  it('an asserted ID that is not in the registry snapshot is reported missing, with no canonical name', async () => {
    await open(snapshot(REGISTRY_ROWS.filter((r) => r.id !== 'mcp:beta')));
    const c = await compare('a=root&b=ns:utility');
    expect(row(c, 'tool:mcp:beta').identity).toEqual({ kind: 'registry', toolId: 'mcp:beta', registryRecord: 'missing' });
    expect(row(c, 'tool:mcp:alpha').identity).toMatchObject({ registryRecord: 'found' });
  });

  it('an unavailable consumer leaves its side unknown for every row, and the other side is still observed', async () => {
    await llm.stop();
    try {
      await open();
      const c = await compare('a=consumer:llm-bot&b=root');
      expect(c.sides.a.configuration.unavailable).toMatchObject({ code: 'consumer_unreachable' });
      expect(c.sides.a.observations).toEqual([]);
      expect(c.sides.b.observations[0]).toMatchObject({ endpoint: 'root', state: 'complete' });
      for (const r of c.rows) {
        expect(r.a.state).toBe('unknown');
        expect(r.difference).toBe('indeterminate');
      }
    } finally {
      await llm.start();
    }
  });

  it('a configuration with no endpoints is absent for every row', async () => {
    llm.serve({ 'tool-gateway': connected });
    await open();
    const c = await compare('a=consumer:llm-bot&b=root');
    expect(c.sides.a.configuration).toMatchObject({ endpoints: [], label: 'llm-bot as deployed (no tool-orchestrator connection)' });
    expect(c.sides.a.observations).toEqual([]);
    for (const r of c.rows) {
      expect(r.a.state).toBe('absent');
      expect(r.difference).toBe('only-b');
    }
  });

  it('an ns: list is normalised and its notes are returned on that side', async () => {
    await open();
    const c = await compare('a=root&b=ns:Utility,utility,%20bad%20name');
    expect(c.sides.b.configuration).toMatchObject({ ref: 'ns:utility', endpoints: ['ns:utility'] });
    expect(c.sides.b.configuration.notes.duplicates).toEqual(['utility']);
    expect(c.sides.b.configuration.notes.rejected.map((r) => r.entry)).toEqual(['bad name']);
  });

  it('diff=1 is accepted and does not change the response: the filter belongs to the client', async () => {
    await open();
    const plain = await compare('a=root&b=ns:utility');
    const diff = await compare('a=root&b=ns:utility&diff=1');
    expect(diff.rows).toEqual(plain.rows);
  });

  it('rows are ordered by canonical name, then key', async () => {
    await open();
    const c = await compare('a=root&b=ns:utility');
    const display = c.rows.map((r) => (r.identity.kind === 'registry' ? r.identity.canonicalName ?? r.key : r.identity.name));
    expect(display).toEqual([...display].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
  });

  describe('request validation', () => {
    it.each([
      ['no a', 'b=root', 'a'],
      ['no b', 'a=root', 'b'],
      ['an empty a', 'a=&b=root', 'a'],
      ['an unknown reference', 'a=root&b=bogus', 'b'],
      ['a list with no valid entry', 'a=ns:,,&b=root', 'a'],
      ['an unknown consumer', 'a=consumer:other&b=root', 'a'],
      ['a URL', 'a=http://evil.example/mcp&b=root', 'a'],
      ['an array value', 'a=root&a=root&b=root', 'a'],
    ])('%s is 400 invalid_request naming the parameter, with no upstream call', async (_name, query, field) => {
      await open();
      const res = await (harness as ApiHarness).get(`/api/v1/tools/comparison?${query}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
      expect(JSON.stringify(res.body.error.details)).toContain(`"path":"${field}"`);
      expect(registryGet).not.toHaveBeenCalled();
      expect(mcp.requests).toHaveLength(0);
    });

    it('env other than the server environment is 409 with details.environment, before any read', async () => {
      await open();
      const res = await (harness as ApiHarness).get('/api/v1/tools/comparison?a=root&b=root&env=prod');
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ code: 'environment_mismatch', details: { environment: 'staging' } });
      expect(mcp.requests).toHaveLength(0);
    });

    it('is behind the permission gate', async () => {
      await open(snapshot(), { principal: null });
      const res = await (harness as ApiHarness).get('/api/v1/tools/comparison?a=root&b=root');
      expect(res.status).toBe(401);
      expect(mcp.requests).toHaveLength(0);
    });
  });

  it('hands the observer the registry IDs of this request, or null when the registry is unreadable', async () => {
    // The comparison rows take registryRecord from the registry rows, so the response cannot show this handoff;
    // it matters for the advertisement-level identity the observer reports, which must use the same snapshot.
    const observeMany = jest.fn(async () => []);
    for (const [registry, expected] of [
      [snapshot(), new Set(REGISTRY_ROWS.map((r) => r.id))],
      [{ available: false, error: { code: 'timeout', message: 'x' } } as RegistrySnapshot, null],
    ] as const) {
      observeMany.mockClear();
      await harness?.close();
      registryGet = jest.fn(async () => registry);
      harness = await createApiHarness({ overrides: { registry: { get: registryGet } as never, observer: { observeMany } as never } });
      const res = await harness.get('/api/v1/tools/comparison?a=root&b=ns:utility&refresh=1');
      expect(res.status).toBe(200);
      expect(observeMany).toHaveBeenCalledTimes(1);
      expect(observeMany).toHaveBeenCalledWith([{ kind: 'root' }, { kind: 'namespace', path: 'utility' }], { registryIds: expected, refresh: true });
    }
  });

  it('passes the caller and refresh to the registry read', async () => {
    await open();
    await compare('a=root&b=root');
    await compare('a=root&b=root&refresh=1');
    expect(registryGet).toHaveBeenNthCalledWith(1, { uid: 'twitch:91960688' }, false);
    expect(registryGet).toHaveBeenNthCalledWith(2, { uid: 'twitch:91960688' }, true);
  });
});
