import type { Advertisement, EndpointObservation, ResolvedConfiguration } from '../../../types/tool-workbench';
import { compareObservations, type CompareInput, type CompareSideInput, type RegistrySummaryRow } from '../compare';

const config = (endpoints: string[], extra: Partial<ResolvedConfiguration> = {}): ResolvedConfiguration => ({
  ref: endpoints.join(','),
  label: 'x',
  source: 'inline',
  endpoints,
  resolvedAt: '2026-12-11T00:00:00Z',
  notes: { rejected: [], collapsed: [], duplicates: [] },
  ...extra,
});

const asserted = (endpoint: string, name: string, toolId: string): Advertisement => ({
  endpoint,
  name,
  identity: { kind: 'endpoint-asserted', toolId, derivation: 'namespaced', registryRecord: 'found' },
});
const unresolved = (endpoint: string, name: string, reason: 'no-assertion' | 'malformed-assertion' = 'no-assertion'): Advertisement => ({
  endpoint,
  name,
  identity: { kind: 'unresolved', reason },
});

const observation = (
  endpoint: string,
  advertisements: Advertisement[],
  state: EndpointObservation['state'] = 'complete',
): EndpointObservation => ({
  endpoint,
  path: endpoint === 'root' ? '/mcp' : `/mcp/${endpoint.slice(3)}`,
  startedAt: '2026-12-11T00:00:00Z',
  capturedAt: '2026-12-11T00:00:01Z',
  durationMs: 10,
  state,
  pages: state === 'failed' ? 0 : 1,
  count: advertisements.length,
  fromCache: false,
  ...(state === 'failed' ? { error: { code: 'unreachable' as const, message: 'down' } } : {}),
  advertisements,
});

const side = (endpoints: string[], observations: EndpointObservation[], extra: Partial<ResolvedConfiguration> = {}): CompareSideInput => ({
  configuration: config(endpoints, extra),
  observations,
});

const rec = (id: string, canonicalName: string): RegistrySummaryRow => ({ id, canonicalName, source: 'mcp', status: 'active', namespaces: ['utility'] });

const input = (a: CompareSideInput, b: CompareSideInput, rows: RegistrySummaryRow[] = [], available = true): CompareInput => ({
  environment: 'staging',
  generatedAt: '2026-12-11T00:00:02Z',
  a,
  b,
  registry: { available, snapshotAt: '2026-12-11T00:00:00Z', rows },
});

describe('compareObservations', () => {
  const rows = [rec('mcp:u/x', 'x'), rec('mcp:u/y', 'y'), rec('mcp:u/z', 'z')];

  it('rule 1/5: groups by asserted identity and reports same, spelling, only-a, only-b', () => {
    const a = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x'), asserted('root', 'utility.y', 'mcp:u/y'), asserted('root', 'utility.z', 'mcp:u/z')])]);
    const b = side(['ns:utility'], [observation('ns:utility', [asserted('ns:utility', 'utility.x', 'mcp:u/x'), asserted('ns:utility', 'u.y', 'mcp:u/y')])]);
    const result = compareObservations(input(a, b, rows));
    const byId = Object.fromEntries(result.rows.map((r) => [r.key, r.difference]));
    expect(byId).toEqual({ 'tool:mcp:u/x': 'same', 'tool:mcp:u/y': 'spelling', 'tool:mcp:u/z': 'only-a' });
    expect(result.summary).toEqual({ same: 1, spelling: 1, onlyA: 1, onlyB: 0, indeterminate: 0, unresolved: 0 });
  });

  it('reports only-b', () => {
    const a = side(['root'], [observation('root', [])]);
    const b = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x')])]);
    expect(compareObservations(input(a, b, rows)).rows[0].difference).toBe('only-b');
  });

  it('rule 2: never merges unresolved names with a registry row or with another spelling', () => {
    const a = side(['root'], [observation('root', [unresolved('root', 'tool.list'), asserted('root', 'utility.x', 'mcp:u/x')])]);
    const b = side(['root'], [observation('root', [unresolved('root', 'tool_list'), asserted('root', 'x', 'mcp:u/x')])]);
    const result = compareObservations(input(a, b, rows));
    expect(result.rows.map((r) => r.key).sort()).toEqual(['name:tool.list', 'name:tool_list', 'tool:mcp:u/x']);
    expect(result.rows.find((r) => r.key === 'name:tool.list')?.difference).toBe('only-a');
    expect(result.rows.find((r) => r.key === 'name:tool_list')?.difference).toBe('only-b');
    expect(result.summary.unresolved).toBe(2);
    expect(result.rows.find((r) => r.key === 'name:tool.list')?.identity).toEqual({ kind: 'unresolved', name: 'tool.list' });
  });

  it('rule 2: the same exact unresolved name on several endpoints is one row', () => {
    const a = side(['root', 'ns:utility'], [observation('root', [unresolved('root', 'tool.list')]), observation('ns:utility', [unresolved('ns:utility', 'tool.list', 'malformed-assertion')])]);
    const b = side(['root'], [observation('root', [unresolved('root', 'tool.list')])]);
    const result = compareObservations(input(a, b));
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].a.advertisements).toEqual([{ endpoint: 'ns:utility', name: 'tool.list' }, { endpoint: 'root', name: 'tool.list' }]);
    expect(result.rows[0].difference).toBe('same');
  });

  it('rule 3: one registry ID advertised by several endpoints of a side lists every endpoint and name', () => {
    const a = side(['root', 'ns:utility'], [
      observation('root', [asserted('root', 'utility.x', 'mcp:u/x')]),
      observation('ns:utility', [asserted('ns:utility', 'utility.x', 'mcp:u/x')]),
    ]);
    const b = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x')])]);
    const result = compareObservations(input(a, b, rows));
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].a.advertisements).toEqual([{ endpoint: 'ns:utility', name: 'utility.x' }, { endpoint: 'root', name: 'utility.x' }]);
    expect(result.rows[0].difference).toBe('same');
  });

  it('rule 3: two different names for one ID on one side compared with one on the other is a spelling difference', () => {
    const a = side(['root', 'ns:utility'], [observation('root', [asserted('root', 'x', 'mcp:u/x')]), observation('ns:utility', [asserted('ns:utility', 'utility.x', 'mcp:u/x')])]);
    const b = side(['root'], [observation('root', [asserted('root', 'x', 'mcp:u/x')])]);
    expect(compareObservations(input(a, b, rows)).rows[0].difference).toBe('spelling');
  });

  it('rule 4: a partial observation still shows what it captured as advertised, and the rest is unknown', () => {
    const a = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x')], 'partial')]);
    const b = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x'), asserted('root', 'utility.y', 'mcp:u/y')])]);
    const result = compareObservations(input(a, b, rows));
    const x = result.rows.find((r) => r.key === 'tool:mcp:u/x');
    const y = result.rows.find((r) => r.key === 'tool:mcp:u/y');
    expect(x?.a.state).toBe('advertised');
    expect(x?.difference).toBe('same');
    expect(y?.a.state).toBe('unknown');
    expect(y?.difference).toBe('indeterminate');
  });

  it('rule 4: a failed endpoint makes absence unknown, never absent, while the other endpoint stays complete', () => {
    const a = side(['root', 'ns:utility'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x')]), observation('ns:utility', [], 'failed')]);
    const b = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x'), asserted('root', 'utility.y', 'mcp:u/y')])]);
    const result = compareObservations(input(a, b, rows));
    const y = result.rows.find((r) => r.key === 'tool:mcp:u/y');
    expect(y?.a.state).toBe('unknown');
    expect(y?.difference).toBe('indeterminate');
    expect(result.sides.a.observations.map((o) => o.state)).toEqual(['complete', 'failed']);
  });

  it('rule 4: an endpoint of the configuration that was never observed also makes absence unknown', () => {
    const a = side(['root', 'ns:utility'], [observation('root', [])]);
    const b = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x')])]);
    expect(compareObservations(input(a, b, rows)).rows[0].a.state).toBe('unknown');
  });

  it('rule 4: a side whose configuration is unavailable is unknown for every row', () => {
    const a = side([], [], { unavailable: { code: 'consumer_unreachable', message: 'no answer' } });
    const b = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x')])]);
    const result = compareObservations(input(a, b, rows));
    expect(result.rows[0].a.state).toBe('unknown');
    expect(result.rows[0].difference).toBe('indeterminate');
  });

  it('rule 4: a side with zero endpoints is absent for every row', () => {
    const a = side([], []);
    const b = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x')])]);
    const result = compareObservations(input(a, b, rows));
    expect(result.rows[0].a.state).toBe('absent');
    expect(result.rows[0].difference).toBe('only-b');
  });

  it('a complete empty side against an advertised side gives absent, and two empty sides give no rows', () => {
    expect(compareObservations(input(side(['root'], [observation('root', [])]), side(['root'], [observation('root', [])]))).rows).toEqual([]);
  });

  it('rule 6: the comparison carries no cause', () => {
    const a = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x')])]);
    const b = side(['root'], [observation('root', [])]);
    const text = JSON.stringify(compareObservations(input(a, b, rows)));
    expect(text).not.toMatch(/cause|reason|because|over-cap|not-in-namespace/);
  });

  it('rule 7: sorts rows by canonical name, else advertised name, then key', () => {
    const regRows = [rec('mcp:u/b', 'beta'), rec('mcp:u/a', 'alpha')];
    const a = side(['root'], [observation('root', [asserted('root', 'zzz', 'mcp:u/b'), asserted('root', 'yyy', 'mcp:u/a'), unresolved('root', 'aaa'), asserted('root', 'ccc', 'mcp:gone')])]);
    const b = side(['root'], [observation('root', [])]);
    expect(compareObservations(input(a, b, regRows)).rows.map((r) => r.key)).toEqual(['name:aaa', 'tool:mcp:u/a', 'tool:mcp:u/b', 'tool:mcp:gone']);
  });

  it('gives identical rows and keys for the same observations given in a different order', () => {
    const adsA = [asserted('root', 'utility.x', 'mcp:u/x'), asserted('root', 'utility.y', 'mcp:u/y'), unresolved('root', 'tool.list')];
    const adsB = [asserted('root', 'utility.y', 'mcp:u/y'), asserted('root', 'utility.x', 'mcp:u/x')];
    const one = compareObservations(input(side(['root'], [observation('root', adsA)]), side(['root'], [observation('root', adsB)]), rows));
    const two = compareObservations(input(side(['root'], [observation('root', [...adsA].reverse())]), side(['root'], [observation('root', [...adsB].reverse())]), [...rows].reverse()));
    expect(two.rows).toEqual(one.rows);
    expect(two.summary).toEqual(one.summary);
  });

  it('shows the registry record of an asserted ID, or says it is missing', () => {
    const a = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x'), asserted('root', 'gone.y', 'mcp:gone/y')])]);
    const b = side(['root'], [observation('root', [])]);
    const result = compareObservations(input(a, b, rows));
    const found = result.rows.find((r) => r.key === 'tool:mcp:u/x')?.identity;
    const missing = result.rows.find((r) => r.key === 'tool:mcp:gone/y')?.identity;
    expect(found).toEqual({ kind: 'registry', toolId: 'mcp:u/x', registryRecord: 'found', canonicalName: 'x', source: 'mcp', status: 'active', namespaces: ['utility'] });
    expect(missing).toEqual({ kind: 'registry', toolId: 'mcp:gone/y', registryRecord: 'missing' });
  });

  it('marks every record missing when the registry snapshot is unavailable', () => {
    const a = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x')])]);
    const result = compareObservations(input(a, a, rows, false));
    expect(result.registry.available).toBe(false);
    expect(result.rows[0].identity).toMatchObject({ kind: 'registry', registryRecord: 'missing' });
  });

  it('keeps observation metadata but not the advertisement lists, and the summary counts equal the rows', () => {
    const a = side(['root'], [observation('root', [asserted('root', 'utility.x', 'mcp:u/x'), unresolved('root', 'q')])]);
    const b = side(['root'], [observation('root', [asserted('root', 'u.x', 'mcp:u/x')])]);
    const result = compareObservations(input(a, b, rows));
    expect(result.sides.a.observations[0]).not.toHaveProperty('advertisements');
    expect(result.sides.a.observations[0]).toMatchObject({ endpoint: 'root', state: 'complete', count: 2 });
    const s = result.summary;
    expect(s.same + s.spelling + s.onlyA + s.onlyB + s.indeterminate).toBe(result.rows.length);
    expect(s.unresolved).toBe(result.rows.filter((r) => r.identity.kind === 'unresolved').length);
  });
});
