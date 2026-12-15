import { Client } from '@modelcontextprotocol/client';
import { REGISTRY_META_KEY } from '../../../../../common/mcp/registry-meta';
import { parseEndpointRef, type EndpointRef } from '../../../../../common/tool-discovery/references';
import { endpointObservationSchema } from '../../../../../types/tool-workbench';
import { OrchestratorClient, type ListedTool } from '../orchestrator-client';
import { EndpointObserver, type ObserverOptions } from '../observer';
import { StubMcpServer, type StubReply, type StubRequest } from './support/stub-mcp-server';

const TOKEN = 'observer-test-token-value';
const ROOT: EndpointRef = { kind: 'root' };
const ns = (path: string): EndpointRef => {
  const parsed = parseEndpointRef(`ns:${path}`);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
};

const tool = (name: string, meta?: unknown): ListedTool & { inputSchema: object } => ({
  name,
  description: `about ${name}`,
  inputSchema: { type: 'object' },
  ...(meta !== undefined && { _meta: meta }),
});
const asserted = (toolId: string, derivation = 'namespaced') => ({ [REGISTRY_META_KEY]: { toolId, derivation } });

/** Serves `pages` in order: the cursor of page i is `p<i+1>`. */
const paged = (pages: ListedTool[][]) => (req: StubRequest): StubReply => {
  const cursor = (req.rpc?.params as { cursor?: string } | undefined)?.cursor;
  const index = cursor === undefined ? 0 : Number(cursor.slice(1));
  return { result: { tools: pages[index], ...(index + 1 < pages.length && { nextCursor: `p${index + 1}` }) } };
};

describe('EndpointObserver', () => {
  const stub = new StubMcpServer();
  const knownIds = new Set(['mcp:alpha', 'mcp:beta']);
  const registry = { registryIds: knownIds as ReadonlySet<string> | null };

  const make = (over: Partial<ObserverOptions> & { timeoutMs?: number } = {}) => {
    const { timeoutMs = 5000, ...rest } = over;
    const transport = new OrchestratorClient({ baseUrl: `${stub.url}/mcp`, mcpToken: TOKEN, timeoutMs });
    return new EndpointObserver({ transport, ttlMs: 15000, ...rest });
  };

  beforeAll(() => stub.start());
  afterAll(() => stub.stop());
  beforeEach(() => {
    stub.reset();
    stub.handlers = {};
  });
  afterEach(() => jest.restoreAllMocks());

  describe('states', () => {
    it('is complete when every page was read', async () => {
      stub.handlers.list = paged([[tool('a'), tool('b')], [tool('c')], [tool('d'), tool('e')]]);
      const o = await make().observe(ROOT, registry);
      expect(o.state).toBe('complete');
      expect(o.pages).toBe(3);
      expect(o.count).toBe(5);
      expect(o.advertisements.map((a) => a.name)).toEqual(['a', 'b', 'c', 'd', 'e']);
      expect(o.error).toBeUndefined();
      expect(stub.rpcCalls('tools/list')).toHaveLength(3);
    });

    it('is partial, with the pages read so far, when a later page fails', async () => {
      stub.handlers.list = (req) => ((req.rpc?.params as { cursor?: string })?.cursor === 'p1' ? { status: 500, body: 'boom' } : paged([[tool('a'), tool('b')], [tool('c')]])(req));
      const o = await make().observe(ROOT, registry);
      expect(o.state).toBe('partial');
      expect(o.pages).toBe(1);
      expect(o.count).toBe(2);
      expect(o.advertisements.map((a) => a.name)).toEqual(['a', 'b']);
      expect(o.error).toMatchObject({ code: 'http' });
    });

    it('is failed when the first page fails', async () => {
      stub.handlers.list = () => ({ status: 500, body: 'boom' });
      const o = await make().observe(ROOT, registry);
      expect(o.state).toBe('failed');
      expect(o.pages).toBe(0);
      expect(o.count).toBe(0);
      expect(o.advertisements).toEqual([]);
      expect(o.error).toMatchObject({ code: 'http' });
    });

    it('is complete with zero advertisements when tools/list answers -32601 after initialize', async () => {
      stub.handlers.list = () => ({ error: { code: -32601, message: 'Method not found' } });
      const o = await make().observe(ROOT, registry);
      expect(o.state).toBe('complete');
      expect(o.count).toBe(0);
      expect(o.error).toBeUndefined();
      expect(stub.rpcCalls('initialize')).toHaveLength(1);
    });

    it('does not treat -32601 on initialize itself as an empty endpoint', async () => {
      stub.handlers.initialize = () => ({ error: { code: -32601, message: 'Method not found' } });
      const o = await make().observe(ROOT, registry);
      expect(o.state).toBe('failed');
      expect(o.error).toMatchObject({ code: 'protocol' });
    });

    it('is failed with timeout when the endpoint stalls', async () => {
      stub.handlers.list = () => ({ stall: true });
      const started = Date.now();
      const o = await make({ timeoutMs: 300 }).observe(ROOT, registry);
      expect(o.state).toBe('failed');
      expect(o.error).toMatchObject({ code: 'timeout' });
      expect(Date.now() - started).toBeLessThan(3000);
    });

    it('is partial with timeout when the endpoint stalls after the first page', async () => {
      stub.handlers.list = (req) => ((req.rpc?.params as { cursor?: string })?.cursor === 'p1' ? { stall: true } : paged([[tool('a')], [tool('b')]])(req));
      const o = await make({ timeoutMs: 400 }).observe(ROOT, registry);
      expect(o.state).toBe('partial');
      expect(o.pages).toBe(1);
      expect(o.advertisements.map((a) => a.name)).toEqual(['a']);
      expect(o.error).toMatchObject({ code: 'timeout' });
    });

    it('is failed with unauthorized on 401 at initialize and at tools/list', async () => {
      stub.handlers.initialize = () => ({ status: 401, body: 'no' });
      expect((await make().observe(ROOT, registry)).error).toMatchObject({ code: 'unauthorized' });

      stub.handlers = { list: () => ({ status: 403, body: 'no' }) };
      const o = await make().observe(ns('domain'), registry);
      expect(o.state).toBe('failed');
      expect(o.error).toMatchObject({ code: 'unauthorized' });
    });

    it('is failed with unreachable when the connection is cut', async () => {
      stub.dropNext = 10;
      const o = await make().observe(ROOT, registry);
      expect(o.state).toBe('failed');
      expect(o.error).toMatchObject({ code: 'unreachable' });
    });

    it('stops a cursor loop at the page cap and reports partial with a protocol error', async () => {
      stub.handlers.list = () => ({ result: { tools: [tool('same')], nextCursor: 'again' } });
      const o = await make({ maxPages: 3 }).observe(ROOT, registry);
      expect(o.state).toBe('partial');
      expect(o.pages).toBe(3);
      expect(o.error).toMatchObject({ code: 'protocol' });
      expect(stub.rpcCalls('tools/list')).toHaveLength(3);
    });

    it('never throws: an unexpected reply becomes a failed observation', async () => {
      stub.handlers.list = () => ({ result: { tools: 'not-an-array' } });
      const o = await make().observe(ROOT, registry);
      expect(o.state).toBe('failed');
      expect(o.error?.code).toBe('protocol');
    });
  });

  describe('observation fields', () => {
    it('carries timing, counts, fromCache and a path without host or credential, and matches the schema', async () => {
      stub.handlers.list = paged([[tool('a')]]);
      const root = await make().observe(ROOT, registry);
      const sub = await make().observe(ns('domain/creative'), registry);

      for (const o of [root, sub]) {
        expect(() => endpointObservationSchema.parse(o)).not.toThrow();
        expect(Date.parse(o.startedAt)).not.toBeNaN();
        expect(Date.parse(o.capturedAt)).toBeGreaterThanOrEqual(Date.parse(o.startedAt));
        expect(Number.isInteger(o.durationMs) && o.durationMs >= 0).toBe(true);
        expect(o.pages).toBe(1);
        expect(o.count).toBe(1);
        expect(o.fromCache).toBe(false);
        const text = JSON.stringify(o);
        expect(text).not.toContain('127.0.0.1');
        expect(text).not.toContain(String(new URL(stub.url).port));
        expect(text).not.toContain(TOKEN);
      }
      expect(root.endpoint).toBe('root');
      expect(root.path).toBe('/mcp');
      expect(sub.endpoint).toBe('ns:domain/creative');
      expect(sub.path).toBe('/mcp/domain/creative');
      expect(stub.rpcCalls('tools/list').map((r) => r.path)).toEqual(['/mcp', '/mcp/domain/creative']);
    });

    it('also hides host and credential in failure messages', async () => {
      stub.handlers.initialize = () => ({ status: 500, body: `echo ${TOKEN}` });
      const o = await make().observe(ROOT, registry);
      expect(o.state).toBe('failed');
      const text = JSON.stringify(o);
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain('127.0.0.1');
    });

    it('sends the bearer token on every request of a capture', async () => {
      stub.handlers.list = paged([[tool('a')], [tool('b')]]);
      await make().observe(ROOT, registry);
      const posts = stub.requests.filter((r) => r.method === 'POST' && r.rpc?.method);
      expect(posts.length).toBeGreaterThanOrEqual(3);
      for (const r of posts) expect(r.headers.authorization).toBe(`Bearer ${TOKEN}`);
    });
  });

  describe('identity evidence', () => {
    it('reads the endpoint assertion and resolves registryRecord against the request snapshot', async () => {
      stub.handlers.list = paged([[
        tool('domain.alpha', asserted('mcp:alpha', 'namespaced')),
        tool('domain.ghost', asserted('mcp:ghost', 'abbreviated')),
      ]]);
      const o = await make().observe(ROOT, registry);
      expect(o.advertisements.map((a) => a.identity)).toEqual([
        { kind: 'endpoint-asserted', toolId: 'mcp:alpha', derivation: 'namespaced', registryRecord: 'found' },
        { kind: 'endpoint-asserted', toolId: 'mcp:ghost', derivation: 'abbreviated', registryRecord: 'missing' },
      ]);
    });

    it('reports no-assertion when there is no _meta or no registry key', async () => {
      stub.handlers.list = paged([[tool('a'), tool('b', { other: 1 })]]);
      const o = await make().observe(ROOT, registry);
      expect(o.advertisements.map((a) => a.identity)).toEqual([
        { kind: 'unresolved', reason: 'no-assertion' },
        { kind: 'unresolved', reason: 'no-assertion' },
      ]);
    });

    it('reports malformed-assertion for every wrong shape', async () => {
      const bad = [
        { [REGISTRY_META_KEY]: 'mcp:alpha' },
        { [REGISTRY_META_KEY]: null },
        { [REGISTRY_META_KEY]: { toolId: 'mcp:alpha' } },
        { [REGISTRY_META_KEY]: { toolId: '', derivation: 'bare' } },
        { [REGISTRY_META_KEY]: { toolId: 7, derivation: 'bare' } },
        { [REGISTRY_META_KEY]: { toolId: 'mcp:alpha', derivation: 'invented' } },
      ];
      stub.handlers.list = paged([bad.map((m, i) => tool(`bad${i}`, m))]);
      const o = await make().observe(ROOT, registry);
      expect(o.advertisements).toHaveLength(bad.length);
      for (const a of o.advertisements) expect(a.identity).toEqual({ kind: 'unresolved', reason: 'malformed-assertion' });
    });

    it('never finds an ID by parsing a name: a name equal to a registry ID, with no assertion, stays unresolved', async () => {
      stub.handlers.list = paged([[tool('mcp:alpha'), tool('mcp.alpha'), tool('domain.mcp:beta')]]);
      const o = await make().observe(ROOT, registry);
      for (const a of o.advertisements) expect(a.identity).toEqual({ kind: 'unresolved', reason: 'no-assertion' });
    });

    it('reports registryRecord missing for every asserted ID when the snapshot is unavailable', async () => {
      stub.handlers.list = paged([[tool('a', asserted('mcp:alpha'))]]);
      const o = await make().observe(ROOT, { registryIds: null });
      expect(o.advertisements[0].identity).toEqual({ kind: 'endpoint-asserted', toolId: 'mcp:alpha', derivation: 'namespaced', registryRecord: 'missing' });
    });

    it('keeps the description exactly as returned and omits it when absent', async () => {
      stub.handlers.list = () => ({ result: { tools: [{ name: 'a', description: 'Does a', inputSchema: { type: 'object' } }, { name: 'b', inputSchema: { type: 'object' } }] } });
      const o = await make().observe(ROOT, registry);
      expect(o.advertisements[0].description).toBe('Does a');
      expect('description' in o.advertisements[1]).toBe(false);
    });
  });

  describe('cache', () => {
    it('reuses a complete observation for the TTL and then captures again', async () => {
      let clock = 1_000_000;
      const observer = make({ now: () => clock, ttlMs: 15000 });
      stub.handlers.list = paged([[tool('a')]]);

      const first = await observer.observe(ROOT, registry);
      expect(first.fromCache).toBe(false);
      clock += 14_999;
      const second = await observer.observe(ROOT, registry);
      expect(second.fromCache).toBe(true);
      expect(second.capturedAt).toBe(first.capturedAt);
      expect(second.advertisements).toEqual(first.advertisements);
      expect(stub.rpcCalls('tools/list')).toHaveLength(1);

      clock += 2;
      const third = await observer.observe(ROOT, registry);
      expect(third.fromCache).toBe(false);
      expect(stub.rpcCalls('tools/list')).toHaveLength(2);
    });

    it('caches per endpoint', async () => {
      const observer = make();
      stub.handlers.list = paged([[tool('a')]]);
      await observer.observe(ROOT, registry);
      await observer.observe(ns('domain'), registry);
      await observer.observe(ns('domain'), registry);
      expect(stub.rpcCalls('tools/list').map((r) => r.path)).toEqual(['/mcp', '/mcp/domain']);
    });

    it('does not cache a failed or a partial observation', async () => {
      const observer = make();
      stub.handlers.list = () => ({ status: 500 });
      expect((await observer.observe(ROOT, registry)).state).toBe('failed');
      expect((await observer.observe(ROOT, registry)).fromCache).toBe(false);
      expect(stub.rpcCalls('tools/list')).toHaveLength(2);

      stub.reset();
      stub.handlers.list = (req) => ((req.rpc?.params as { cursor?: string })?.cursor === 'p1' ? { status: 500 } : paged([[tool('a')], [tool('b')]])(req));
      expect((await observer.observe(ROOT, registry)).state).toBe('partial');
      expect((await observer.observe(ROOT, registry)).fromCache).toBe(false);

      stub.reset();
      stub.handlers.list = paged([[tool('a')], [tool('b')]]);
      const recovered = await observer.observe(ROOT, registry);
      expect(recovered.state).toBe('complete');
      expect((await observer.observe(ROOT, registry)).fromCache).toBe(true);
    });

    it('refresh bypasses the cache and replaces the entry', async () => {
      const observer = make();
      stub.handlers.list = paged([[tool('old')]]);
      await observer.observe(ROOT, registry);

      stub.handlers.list = paged([[tool('new')]]);
      const refreshed = await observer.observe(ROOT, { ...registry, refresh: true });
      expect(refreshed.fromCache).toBe(false);
      expect(refreshed.advertisements.map((a) => a.name)).toEqual(['new']);

      const after = await observer.observe(ROOT, registry);
      expect(after.fromCache).toBe(true);
      expect(after.advertisements.map((a) => a.name)).toEqual(['new']);
      expect(stub.rpcCalls('tools/list')).toHaveLength(2);
    });

    it('a refresh that fails drops the stale entry instead of serving it again', async () => {
      const observer = make();
      stub.handlers.list = paged([[tool('a')]]);
      await observer.observe(ROOT, registry);
      stub.handlers.list = () => ({ status: 500 });
      expect((await observer.observe(ROOT, { ...registry, refresh: true })).state).toBe('failed');
      stub.handlers.list = paged([[tool('b')]]);
      const next = await observer.observe(ROOT, registry);
      expect(next.fromCache).toBe(false);
      expect(next.advertisements.map((a) => a.name)).toEqual(['b']);
    });

    it('resolves registryRecord per request, so a cached capture never keeps an old answer', async () => {
      const observer = make();
      stub.handlers.list = paged([[tool('a', asserted('mcp:alpha'))]]);
      const withIt = await observer.observe(ROOT, { registryIds: new Set(['mcp:alpha']) });
      const without = await observer.observe(ROOT, { registryIds: new Set() });
      expect(without.fromCache).toBe(true);
      expect(withIt.advertisements[0].identity).toMatchObject({ registryRecord: 'found' });
      expect(without.advertisements[0].identity).toMatchObject({ registryRecord: 'missing' });
    });

    it('two concurrent requests for one endpoint cause one capture', async () => {
      const observer = make();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      stub.handlers.list = async () => {
        await gate;
        return { result: { tools: [tool('a')] } };
      };
      const both = Promise.all([observer.observe(ROOT, registry), observer.observe(ROOT, registry)]);
      await waitFor(() => stub.rpcCalls('tools/list').length >= 1);
      release();
      const [x, y] = await both;
      expect(stub.rpcCalls('initialize')).toHaveLength(1);
      expect(stub.rpcCalls('tools/list')).toHaveLength(1);
      expect(x.advertisements).toEqual(y.advertisements);
      expect(x.capturedAt).toBe(y.capturedAt);
    });

    it('at most 8 captures run at once; the rest wait their turn', async () => {
      const observer = make({ timeoutMs: 10_000 });
      let active = 0;
      let peak = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      stub.handlers.list = async () => {
        active++;
        peak = Math.max(peak, active);
        await gate;
        active--;
        return { result: { tools: [] } };
      };
      const endpoints = Array.from({ length: 12 }, (_, i) => ns(`ns${i}`));
      const done = observer.observeMany(endpoints, registry);

      await waitFor(() => active === 8);
      await new Promise((resolve) => setTimeout(resolve, 150)); // time for a ninth to start, were it allowed
      expect(active).toBe(8);
      expect(stub.rpcCalls('initialize')).toHaveLength(8);

      release();
      const results = await done;
      expect(peak).toBe(8);
      expect(results).toHaveLength(12);
      expect(results.every((r) => r.state === 'complete')).toBe(true);
      expect(results.map((r) => r.endpoint)).toEqual(endpoints.map((e) => `ns:${(e as { path: string }).path}`));
    });
  });

  describe('client lifecycle', () => {
    it('closes the client after every capture, whatever its outcome', async () => {
      const close = jest.spyOn(Client.prototype, 'close');
      const observer = make({ timeoutMs: 300 });

      stub.handlers.list = paged([[tool('a')]]);
      await observer.observe(ns('one'), registry); // complete
      expect(close).toHaveBeenCalledTimes(1);

      stub.handlers.list = () => ({ status: 500 });
      await observer.observe(ns('two'), registry); // failed
      expect(close).toHaveBeenCalledTimes(2);

      stub.handlers.list = () => ({ stall: true });
      await observer.observe(ns('three'), registry); // timeout
      expect(close).toHaveBeenCalledTimes(3);

      stub.handlers.list = paged([[tool('a')]]);
      await observer.observe(ns('one'), registry); // served from cache: no client at all
      expect(close).toHaveBeenCalledTimes(3);
    });
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
