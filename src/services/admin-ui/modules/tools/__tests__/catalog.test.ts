import type { CatalogRecord, EndpointObservation } from '../../../../../types/tool-workbench';
import { catalogResponseSchema } from '../../../../../types/tool-workbench';
import { buildFacets, inNamespace, namespaceCounts, normalizeNamespaceFilter, queryCatalog } from '../catalog';
import type { RegistrySnapshot } from '../registry-snapshot';
import { createApiHarness, type ApiHarness } from './support/api-harness';

const row = (id: string, over: Partial<CatalogRecord> = {}): CatalogRecord => ({
  id, canonicalName: id.replace(/^[a-z]+:/, ''), source: 'mcp', status: 'active', namespaces: [], ...over,
});

const ROWS: CatalogRecord[] = [
  row('mcp:get_state', { description: 'Reads the current state', namespaces: ['domain/story'] }),
  row('mcp:Generate_Image', { canonicalName: 'Generate_Image', namespaces: ['domain/creative'] }),
  row('internal:tool-orchestrator/tool.list', { canonicalName: 'tool.list', source: 'internal', namespaces: ['platform/admin'] }),
  row('composition:daily-report', { canonicalName: 'daily_report', source: 'composition', status: 'deprecated', namespaces: ['domain'] }),
  row('mcp:other_thing', { namespaces: ['domainx'] }),
  row('mcp:no_namespace'),
];

const defaults = { limit: 100, offset: 0 };
const ids = (records: CatalogRecord[]) => records.map((r) => r.id);

describe('catalog logic', () => {
  describe('queryCatalog', () => {
    it('q matches the registry ID and the canonical name, without regard to case, and nothing else', () => {
      expect(ids(queryCatalog(ROWS, { ...defaults, q: 'GET_STATE' }).records)).toEqual(['mcp:get_state']);
      expect(ids(queryCatalog(ROWS, { ...defaults, q: 'generate_image' }).records)).toEqual(['mcp:Generate_Image']);
      expect(ids(queryCatalog(ROWS, { ...defaults, q: 'tool.list' }).records)).toEqual(['internal:tool-orchestrator/tool.list']);
      expect(ids(queryCatalog(ROWS, { ...defaults, q: 'daily_report' }).records)).toEqual(['composition:daily-report']);
      // the description is not searched
      expect(queryCatalog(ROWS, { ...defaults, q: 'current state' })).toEqual({ records: [], total: 0 });
      // an advertised-looking name is not a registry key
      expect(queryCatalog(ROWS, { ...defaults, q: 'domain/story.get_state' }).total).toBe(0);
    });

    it('ns matches the namespace and its sub-namespaces by whole segment', () => {
      expect(ids(queryCatalog(ROWS, { ...defaults, ns: 'domain' }).records)).toEqual(['composition:daily-report', 'mcp:Generate_Image', 'mcp:get_state']);
      expect(ids(queryCatalog(ROWS, { ...defaults, ns: 'domain/creative' }).records)).toEqual(['mcp:Generate_Image']);
      expect(ids(queryCatalog(ROWS, { ...defaults, ns: 'domainx' }).records)).toEqual(['mcp:other_thing']);
      expect(queryCatalog(ROWS, { ...defaults, ns: 'dom' }).total).toBe(0); // a string prefix is not a segment prefix
      expect(inNamespace(row('x', { namespaces: ['a', 'domain/creative'] }), 'domain')).toBe(true);
    });

    it('source and status filter, and filters combine', () => {
      expect(ids(queryCatalog(ROWS, { ...defaults, source: 'composition' }).records)).toEqual(['composition:daily-report']);
      expect(queryCatalog(ROWS, { ...defaults, status: 'deprecated' }).total).toBe(1);
      expect(queryCatalog(ROWS, { ...defaults, source: 'mcp', status: 'deprecated' })).toEqual({ records: [], total: 0 });
      expect(ids(queryCatalog(ROWS, { ...defaults, q: 'e', ns: 'domain', source: 'mcp' }).records)).toEqual(['mcp:Generate_Image', 'mcp:get_state']);
    });

    it('orders by ID, pages with limit and offset, and total counts every match', () => {
      const many = Array.from({ length: 25 }, (_, i) => row(`mcp:t${String(i).padStart(2, '0')}`));
      const page = queryCatalog([...many].reverse(), { limit: 10, offset: 10 });
      expect(ids(page.records)).toEqual(many.slice(10, 20).map((r) => r.id));
      expect(page.total).toBe(25);
      expect(queryCatalog(many, { limit: 10, offset: 20 }).records).toHaveLength(5);
      expect(queryCatalog(many, { limit: 10, offset: 99 })).toEqual({ records: [], total: 25 });
    });
  });

  it('buildFacets counts namespaces, sources and statuses over the whole snapshot', () => {
    const f = buildFacets([...ROWS, row('mcp:multi', { namespaces: ['domain/story', 'domain/story', 'utility'] })]);
    expect(f.namespaces).toEqual([
      { value: 'domain', count: 1 },
      { value: 'domain/creative', count: 1 },
      { value: 'domain/story', count: 2 }, // a repeated namespace on one row counts once
      { value: 'domainx', count: 1 },
      { value: 'platform/admin', count: 1 },
      { value: 'utility', count: 1 },
    ]);
    expect(f.sources).toEqual([{ value: 'composition', count: 1 }, { value: 'internal', count: 1 }, { value: 'mcp', count: 5 }]);
    expect(f.statuses).toEqual([{ value: 'active', count: 6 }, { value: 'deprecated', count: 1 }]);
  });

  it('namespaceCounts lists ancestors and counts a row once per path', () => {
    expect(namespaceCounts([row('a', { namespaces: ['x/y', 'x/z'] }), row('b', { namespaces: ['x'] })])).toEqual([
      { path: 'x', toolCount: 2 },
      { path: 'x/y', toolCount: 1 },
      { path: 'x/z', toolCount: 1 },
    ]);
    expect(namespaceCounts([])).toEqual([]);
  });

  it('normalizeNamespaceFilter lowercases, trims slashes and refuses anything that is not a path', () => {
    expect(normalizeNamespaceFilter(' /Domain/Creative/ ')).toBe('domain/creative');
    for (const bad of ['', '/', 'a//b', 'has space', 'a*', 'a b/c', '../x']) expect(normalizeNamespaceFilter(bad)).toBeNull();
  });
});

describe('GET /api/v1/tools/catalog', () => {
  let harness: ApiHarness | undefined;
  const available = (rows: CatalogRecord[]): RegistrySnapshot => ({
    available: true, snapshotAt: '2026-12-12T01:00:00.000Z', rows, ids: new Set(rows.map((r) => r.id)),
  });
  const observation = (endpoint: string, names: Array<[string, string | undefined]>, over: Partial<EndpointObservation> = {}): EndpointObservation => ({
    endpoint, path: endpoint === 'root' ? '/mcp' : `/mcp/${endpoint.slice(3)}`,
    startedAt: '2026-12-12T01:00:00.000Z', capturedAt: `2026-12-12T01:00:0${endpoint.length % 10}.000Z`, durationMs: 5,
    state: 'complete', pages: 1, count: names.length, fromCache: false,
    advertisements: names.map(([name, toolId]) => ({
      endpoint, name,
      identity: toolId
        ? { kind: 'endpoint-asserted' as const, toolId, derivation: 'namespaced' as const, registryRecord: 'found' as const }
        : { kind: 'unresolved' as const, reason: 'no-assertion' as const },
    })),
    ...over,
  });

  const make = async (snapshot: RegistrySnapshot, observations: Record<string, EndpointObservation> = {}) => {
    const get = jest.fn(async () => snapshot);
    const observeMany = jest.fn(async (endpoints: Array<{ kind: string; path?: string }>) =>
      endpoints.map((e) => observations[e.kind === 'root' ? 'root' : `ns:${e.path}`]).filter(Boolean));
    harness = await createApiHarness({
      overrides: {
        registry: { get } as never,
        observer: { observeMany } as never,
        // Inline configurations only: no llm-bot in these tests.
      },
    });
    return { get, observeMany, harness };
  };
  afterEach(async () => { await harness?.close(); harness = undefined; });

  it('AC-1: a fragment of an ID or canonical name lists the matching records with the fields the catalog shows', async () => {
    const { harness } = await make(available(ROWS));
    const res = await harness.get('/api/v1/tools/catalog?q=GET_ST');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = catalogResponseSchema.parse(res.body);
    expect(body.records).toEqual([ROWS[0]]);
    expect(body.records[0]).toMatchObject({ id: 'mcp:get_state', canonicalName: 'get_state', source: 'mcp', status: 'active', namespaces: ['domain/story'] });
    expect(body.total).toBe(1);
    expect(body.registry).toEqual({ snapshotAt: '2026-12-12T01:00:00.000Z' });
    expect(body.observedNames).toBeUndefined();
    expect('observedNames' in res.body).toBe(false);
  });

  it('ns, source and status filter; ns is normalised and matches sub-namespaces', async () => {
    const { harness } = await make(available(ROWS));
    const ns = catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?ns=/Domain/')).body);
    expect(ns.records.map((r) => r.id)).toEqual(['composition:daily-report', 'mcp:Generate_Image', 'mcp:get_state']);
    expect(catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?source=composition')).body).total).toBe(1);
    expect(catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?status=deprecated')).body).total).toBe(1);
    expect((await harness.get('/api/v1/tools/catalog?source=bogus')).status).toBe(400);
    const bad = await harness.get('/api/v1/tools/catalog?ns=a%20b');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'invalid_request', details: [{ path: 'ns' }] });
  });

  it('limit defaults to 100 and is capped at 500; offset pages; facets and total describe the snapshot and the match', async () => {
    const many = Array.from({ length: 620 }, (_, i) => row(`mcp:t${String(i).padStart(3, '0')}`, { namespaces: [i % 2 ? 'odd' : 'even'] }));
    const { harness } = await make(available(many));
    const first = catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog')).body);
    expect(first.records).toHaveLength(100);
    expect(first.total).toBe(620);
    expect(first.facets.namespaces).toEqual([{ value: 'even', count: 310 }, { value: 'odd', count: 310 }]);
    expect(first.facets.sources).toEqual([{ value: 'mcp', count: 620 }]);
    expect(first.facets.statuses).toEqual([{ value: 'active', count: 620 }]);

    expect(catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?limit=100000')).body).records).toHaveLength(500);
    expect(catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?limit=7')).body).records).toHaveLength(7);
    const paged = catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?limit=5&offset=100')).body);
    expect(paged.records.map((r) => r.id)).toEqual(many.slice(100, 105).map((r) => r.id));
    for (const bad of ['limit=0', 'limit=-1', 'limit=abc', 'limit=1.5', 'offset=-1', 'offset=x']) {
      expect([bad, (await harness.get(`/api/v1/tools/catalog?${bad}`)).status]).toEqual([bad, 400]);
    }
    // facets describe the registry, not the filter; total describes the filter
    const filtered = catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?ns=odd')).body);
    expect(filtered.total).toBe(310);
    expect(filtered.facets.namespaces).toHaveLength(2);
  });

  it('AC-3: no match is 200 with no records; an unreadable registry is 503 catalog_unavailable (distinguishable)', async () => {
    const none = await make(available(ROWS));
    const noMatch = await none.harness.get('/api/v1/tools/catalog?q=zzz-no-such-tool');
    expect(noMatch.status).toBe(200);
    expect(catalogResponseSchema.parse(noMatch.body)).toMatchObject({ records: [], total: 0 });
    await harness?.close();

    const down = await make({ available: false, error: { code: 'unreachable', message: 'The endpoint could not be reached' } });
    const res = await down.harness.get('/api/v1/tools/catalog?q=anything');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: { code: 'catalog_unavailable', message: expect.any(String), details: { code: 'unreachable' } } });
    expect(JSON.stringify(res.body)).not.toContain('127.0.0.1');
  });

  describe('AC-2: observedNames', () => {
    const observations = {
      root: observation('root', [['tool.list', 'internal:tool-orchestrator/tool.list'], ['domain.creative.generate_image', 'mcp:Generate_Image'], ['Unasserted_Image', undefined]]),
      'ns:utility': observation('ns:utility', [['utility.generate_image', 'mcp:Generate_Image'], ['utility.other', 'mcp:other_thing']]),
    };

    it('is returned only when a or b is given and q is set, with name, endpoint, capture time and identity', async () => {
      const { harness, observeMany, get } = await make(available(ROWS), observations);

      const withBoth = await harness.get('/api/v1/tools/catalog?q=IMAGE&a=root&b=ns:utility');
      expect(withBoth.status).toBe(200);
      const body = catalogResponseSchema.parse(withBoth.body);
      expect(body.observedNames).toEqual([
        { name: 'Unasserted_Image', endpoint: 'root', capturedAt: observations.root.capturedAt, identity: { kind: 'unresolved', reason: 'no-assertion' } },
        { name: 'domain.creative.generate_image', endpoint: 'root', capturedAt: observations.root.capturedAt,
          identity: { kind: 'endpoint-asserted', toolId: 'mcp:Generate_Image', derivation: 'namespaced', registryRecord: 'found' } },
        { name: 'utility.generate_image', endpoint: 'ns:utility', capturedAt: observations['ns:utility'].capturedAt,
          identity: { kind: 'endpoint-asserted', toolId: 'mcp:Generate_Image', derivation: 'namespaced', registryRecord: 'found' } },
      ]);
      // the observer got the registry IDs of this snapshot, to resolve registryRecord
      expect(observeMany).toHaveBeenCalledWith(expect.any(Array), { registryIds: new Set(ROWS.map((r) => r.id)), refresh: false });
      expect(get).toHaveBeenCalledTimes(1);

      observeMany.mockClear();
      for (const url of ['/api/v1/tools/catalog?q=image', '/api/v1/tools/catalog?a=root', '/api/v1/tools/catalog?a=root&b=ns:utility&q=', '/api/v1/tools/catalog']) {
        const res = await harness.get(url);
        expect([url, 'observedNames' in res.body]).toEqual([url, false]);
      }
      expect(observeMany).not.toHaveBeenCalled();
    });

    it('a alone with q is enough (b alone too); the same endpoint on both sides is observed once', async () => {
      const { harness, observeMany } = await make(available(ROWS), observations);
      const aOnly = catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?q=list&a=root')).body);
      expect(aOnly.observedNames?.map((n) => n.name)).toEqual(['tool.list']);
      expect(observeMany.mock.calls[0][0]).toEqual([{ kind: 'root' }]);

      observeMany.mockClear();
      const bOnly = catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?q=other&b=ns:utility')).body);
      expect(bOnly.observedNames?.map((n) => n.name)).toEqual(['utility.other']);
      expect(observeMany.mock.calls[0][0]).toEqual([{ kind: 'namespace', path: 'utility' }]);

      observeMany.mockClear();
      const same = catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?q=tool&a=root&b=root')).body);
      expect(observeMany).toHaveBeenCalledTimes(1);
      expect(observeMany.mock.calls[0][0]).toEqual([{ kind: 'root' }]);
      expect(same.observedNames?.map((n) => n.name)).toEqual(['tool.list']);
    });

    it('a failed endpoint contributes nothing; the other endpoints still answer; refresh is passed on', async () => {
      const { harness, observeMany } = await make(available(ROWS), {
        root: observation('root', [], { state: 'failed', count: 0, pages: 0, error: { code: 'timeout', message: 'x' } }),
        'ns:utility': observations['ns:utility'],
      });
      const body = catalogResponseSchema.parse((await harness.get('/api/v1/tools/catalog?q=generate&a=root&b=ns:utility&refresh=1')).body);
      expect(body.observedNames?.map((n) => `${n.endpoint}|${n.name}`)).toEqual(['ns:utility|utility.generate_image']);
      expect(observeMany).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ refresh: true }));
    });

    it('with an unreadable registry the answer is 503, not names without identity', async () => {
      const { harness, observeMany } = await make({ available: false, error: { code: 'timeout', message: 'x' } }, observations);
      expect((await harness.get('/api/v1/tools/catalog?q=image&a=root')).status).toBe(503);
      expect(observeMany).not.toHaveBeenCalled();
    });
  });

  it('a configuration reference that does not parse is 400 naming the parameter, before any upstream read', async () => {
    const { harness, get, observeMany } = await make(available(ROWS));
    for (const [url, field] of [
      ['/api/v1/tools/catalog?q=x&a=ns:,,', 'a'],
      ['/api/v1/tools/catalog?q=x&a=root&b=bogus', 'b'],
      ['/api/v1/tools/catalog?q=x&a=consumer:other', 'a'],
      ['/api/v1/tools/catalog?q=x&a=http://evil.example/mcp', 'a'],
    ] as const) {
      const res = await harness.get(url);
      expect([url, res.status, res.body.error.code]).toEqual([url, 400, 'invalid_request']);
      expect(JSON.stringify(res.body.error.details)).toContain(`"path":"${field}"`);
    }
    expect(get).not.toHaveBeenCalled();
    expect(observeMany).not.toHaveBeenCalled();
  });

  it('env other than the server environment is 409 environment_mismatch with details.environment, before any read', async () => {
    const { harness, get } = await make(available(ROWS));
    const res = await harness.get('/api/v1/tools/catalog?env=local&q=x');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: { code: 'environment_mismatch', message: expect.any(String), details: { environment: 'staging' } } });
    expect(get).not.toHaveBeenCalled();
    expect((await harness.get('/api/v1/tools/catalog?env=staging')).status).toBe(200);
  });

  it('passes the caller and refresh to the registry read', async () => {
    const { harness, get } = await make(available(ROWS));
    await harness.get('/api/v1/tools/catalog');
    await harness.get('/api/v1/tools/catalog?refresh=1');
    expect(get).toHaveBeenNthCalledWith(1, { uid: 'twitch:91960688' }, false);
    expect(get).toHaveBeenNthCalledWith(2, { uid: 'twitch:91960688' }, true);
  });

  it('a response that would break its own schema is a 500 internal_error, not the caller\'s 400', async () => {
    const { harness } = await make(available([{ ...ROWS[0], source: undefined as never }]));
    const res = await harness.get('/api/v1/tools/catalog');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('internal_error');
  });
});
