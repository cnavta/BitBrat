import * as http from 'http';
import type { AddressInfo } from 'net';
import { parseNamespaceList } from '../../../../../common/mcp/namespace-endpoints';
import { configurationsResponseSchema, resolvedConfigurationSchema } from '../../../../../types/tool-workbench';
import { ConfigurationRefError, ConfigurationResolver } from '../configurations';
import type { RegistrySnapshot } from '../registry-snapshot';
import { createApiHarness, INSPECTOR, type ApiHarness } from './support/api-harness';

/** A stand-in for llm-bot's `GET /_debug/mcp`. */
class StubLlmBot {
  hits = 0;
  reply: (res: http.ServerResponse) => void = (res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ servers: {} }));
  url = '';
  private server = http.createServer((req, res) => {
    this.hits++;
    if (req.url !== '/_debug/mcp') return void res.writeHead(404).end();
    this.reply(res);
  });
  serve(servers: unknown): void {
    this.reply = (res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ servers, tools: {}, registry: { totalTools: 0 } }));
  }
  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> {
    this.server.closeAllConnections?.();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

const connected = { status: 'connected' };

describe('ConfigurationResolver', () => {
  const llm = new StubLlmBot();
  const resolver = (over: Partial<ConstructorParameters<typeof ConfigurationResolver>[0]> = {}) =>
    new ConfigurationResolver({ llmBotUrl: llm.url, now: () => Date.parse('2026-12-12T01:00:00Z'), ...over });

  beforeAll(() => llm.start());
  afterAll(() => llm.stop());
  beforeEach(() => {
    llm.hits = 0;
    llm.serve({});
  });

  describe('inline configurations', () => {
    it('root is the root endpoint', async () => {
      const c = await resolver().resolve({ kind: 'root' });
      expect(c).toEqual({
        ref: 'root', label: 'Root', source: 'inline', endpoints: ['root'],
        resolvedAt: '2026-12-12T01:00:00.000Z', notes: { rejected: [], collapsed: [], duplicates: [] },
      });
    });

    it('an ns: list is normalised by parseNamespaceList and its notes are returned', async () => {
      const c = await resolver().resolveRef('ns:Utility, /domain/creative/ ,domain,, bad name ,utility,domain/creative/deep,DOMAIN/Creative');
      expect(c.ref).toBe('ns:utility,domain');
      expect(c.label).toBe('Namespaces: utility, domain');
      expect(c.source).toBe('inline');
      expect(c.endpoints).toEqual(['ns:utility', 'ns:domain']);
      expect(c.notes.rejected.map((r) => r.entry)).toEqual(['bad name']);
      expect(c.notes.rejected[0].reason).toEqual(expect.any(String));
      expect(c.notes.duplicates).toEqual(['utility', 'domain/creative']);
      // Ancestor collapsing: a listed ancestor serves its descendants (the first listed ancestor is reported).
      expect(c.notes.collapsed).toEqual([
        { namespace: 'domain/creative', coveredBy: 'domain' },
        { namespace: 'domain/creative/deep', coveredBy: 'domain/creative' },
      ]);
      // The notes are exactly those of the function llm-bot itself applies to its own list.
      const { rejected, collapsed, duplicates } = parseNamespaceList('Utility, /domain/creative/ ,domain,, bad name ,utility,domain/creative/deep,DOMAIN/Creative');
      expect(c.notes).toEqual({ rejected, collapsed, duplicates });
      expect(llm.hits).toBe(0); // inline configurations never touch llm-bot
      expect(() => resolvedConfigurationSchema.parse(c)).not.toThrow();
    });

    it('a list with no valid entry, an unknown consumer and other text are refused', async () => {
      for (const raw of ['ns:', 'ns:,,', 'ns:bad name,Also Bad!', 'consumer:other', 'tool-orchestrator', 'http://evil.example/mcp', '']) {
        await expect(resolver().resolveRef(raw)).rejects.toBeInstanceOf(ConfigurationRefError);
      }
    });
  });

  describe('consumer:llm-bot', () => {
    it('maps tool-orchestrator to root and tool-orchestrator:<ns> to ns:<ns>, and ignores other servers', async () => {
      llm.serve({
        'tool-orchestrator': connected,
        'tool-orchestrator:utility': { status: 'connected', tools: ['a'] },
        'tool-orchestrator:domain/creative': { status: 'error' },
        'tool-gateway': connected,
        'image-gen-mcp': connected,
        'my-tool-orchestrator:x': connected,
      });
      const c = await resolver().resolveRef('consumer:llm-bot');
      expect(c.source).toBe('consumer');
      expect(c.label).toBe('llm-bot as deployed');
      expect(c.endpoints).toEqual(['root', 'ns:utility', 'ns:domain/creative']);
      expect(c.consumer).toEqual({
        id: 'llm-bot',
        connections: [
          { serverName: 'tool-orchestrator', endpoint: 'root', status: 'connected' },
          { serverName: 'tool-orchestrator:utility', endpoint: 'ns:utility', status: 'connected' },
          { serverName: 'tool-orchestrator:domain/creative', endpoint: 'ns:domain/creative', status: 'error' },
        ],
      });
      expect(c.unavailable).toBeUndefined();
      expect(() => resolvedConfigurationSchema.parse(c)).not.toThrow();
    });

    it('zero matching servers is a valid result with no endpoints', async () => {
      llm.serve({ 'tool-gateway': connected, 'other-mcp': connected });
      const c = await resolver().resolve({ kind: 'consumer', id: 'llm-bot' });
      expect(c.endpoints).toEqual([]);
      expect(c.label).toBe('llm-bot as deployed (no tool-orchestrator connection)');
      expect(c.consumer).toEqual({ id: 'llm-bot', connections: [] });
      expect(c.unavailable).toBeUndefined();

      llm.serve({});
      expect((await resolver().resolve({ kind: 'consumer', id: 'llm-bot' })).endpoints).toEqual([]);
    });

    it('a connection with no status is reported as unknown; a server name with an invalid namespace is noted, not mapped', async () => {
      llm.serve({ 'tool-orchestrator:ok': {}, 'tool-orchestrator:Bad Name': connected, 'tool-orchestrator:': connected, 'tool-orchestrator:a//b': connected });
      const c = await resolver().resolve({ kind: 'consumer', id: 'llm-bot' });
      expect(c.endpoints).toEqual(['ns:ok']);
      expect(c.consumer?.connections).toEqual([{ serverName: 'tool-orchestrator:ok', endpoint: 'ns:ok', status: 'unknown' }]);
      expect(c.notes.rejected.map((r) => r.entry)).toEqual(['tool-orchestrator:Bad Name', 'tool-orchestrator:', 'tool-orchestrator:a//b']);
    });

    it('is unavailable (consumer_unreachable) when llm-bot cannot be reached, without the host in the message', async () => {
      const gone = new StubLlmBot();
      await gone.start();
      const url = gone.url;
      await gone.stop();
      const c = await resolver({ llmBotUrl: url }).resolve({ kind: 'consumer', id: 'llm-bot' });
      expect(c.unavailable).toEqual({ code: 'consumer_unreachable', message: expect.any(String) });
      expect(c.unavailable?.message).not.toContain('127.0.0.1');
      expect(c.endpoints).toEqual([]);
      expect(c.consumer).toBeUndefined();
      expect(() => resolvedConfigurationSchema.parse(c)).not.toThrow();
    });

    it('is unavailable on an HTTP error and on a stall past the timeout', async () => {
      llm.reply = (res) => res.writeHead(503).end('busy');
      expect((await resolver().resolve({ kind: 'consumer', id: 'llm-bot' })).unavailable).toMatchObject({ code: 'consumer_unreachable' });

      llm.reply = () => undefined; // never answers
      const started = Date.now();
      const c = await resolver({ timeoutMs: 200 }).resolve({ kind: 'consumer', id: 'llm-bot' });
      expect(c.unavailable).toMatchObject({ code: 'consumer_unreachable' });
      expect(Date.now() - started).toBeLessThan(3000);
    });

    it('is unavailable (consumer_response_invalid) for a body that is not the expected shape', async () => {
      const bodies = ['not json', '[]', '{}', '{"servers":null}', '{"servers":[]}', '{"servers":"x"}', 'null'];
      for (const body of bodies) {
        llm.reply = (res) => res.writeHead(200, { 'content-type': 'application/json' }).end(body);
        const c = await resolver().resolve({ kind: 'consumer', id: 'llm-bot' });
        expect([body, c.unavailable?.code]).toEqual([body, 'consumer_response_invalid']);
      }
      llm.reply = (res) => res.writeHead(200).end(JSON.stringify({ servers: { x: { pad: 'y'.repeat(1_100_000) } } }));
      expect((await resolver().resolve({ kind: 'consumer', id: 'llm-bot' })).unavailable).toMatchObject({ code: 'consumer_response_invalid' });
    });

    it('reads only llm-bot /_debug/mcp, whatever the configured URL ends with', async () => {
      llm.serve({ 'tool-orchestrator': connected });
      expect((await resolver({ llmBotUrl: `${llm.url}/` }).resolve({ kind: 'consumer', id: 'llm-bot' })).endpoints).toEqual(['root']);
    });
  });
});

describe('GET /api/v1/tools/configurations', () => {
  const llm = new StubLlmBot();
  let harness: ApiHarness | undefined;
  const snapshot = (rows: Array<{ id: string; namespaces: string[] }>): RegistrySnapshot => ({
    available: true,
    snapshotAt: '2026-12-12T01:00:00.000Z',
    rows: rows.map((r) => ({ id: r.id, canonicalName: r.id, source: 'mcp', status: 'active', namespaces: r.namespaces })),
    ids: new Set(rows.map((r) => r.id)),
  });
  const make = async (registry: RegistrySnapshot, extra: { principal?: typeof INSPECTOR | null; env?: Record<string, string> } = {}) => {
    const get = jest.fn(async () => registry);
    harness = await createApiHarness({
      overrides: { registry: { get } as never, configurations: new ConfigurationResolver({ llmBotUrl: llm.url }) },
      ...extra,
    });
    return { get, harness };
  };

  beforeAll(() => llm.start());
  afterAll(() => llm.stop());
  beforeEach(() => llm.serve({ 'tool-orchestrator': connected, 'tool-orchestrator:utility': connected }));
  afterEach(async () => { await harness?.close(); harness = undefined; });

  it('returns the two presets and the namespaces with tool counts', async () => {
    const { harness } = await make(snapshot([
      { id: 'a', namespaces: ['utility'] },
      { id: 'b', namespaces: ['domain/creative'] },
      { id: 'c', namespaces: ['domain/creative', 'domain/story'] },
      { id: 'd', namespaces: ['platform/admin', 'platform/admin/sub'] },
      { id: 'e', namespaces: [] },
    ]));
    const res = await harness.get('/api/v1/tools/configurations');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = configurationsResponseSchema.parse(res.body);
    expect(body.presets.map((p) => p.ref)).toEqual(['root', 'consumer:llm-bot']);
    expect(body.presets[0].endpoints).toEqual(['root']);
    expect(body.presets[1].endpoints).toEqual(['root', 'ns:utility']);
    // Every namespace and each ancestor; a row counts once per path even when two of its namespaces share it.
    expect(body.namespaces).toEqual([
      { path: 'domain', toolCount: 2 },
      { path: 'domain/creative', toolCount: 2 },
      { path: 'domain/story', toolCount: 1 },
      { path: 'platform', toolCount: 1 },
      { path: 'platform/admin', toolCount: 1 },
      { path: 'platform/admin/sub', toolCount: 1 },
      { path: 'utility', toolCount: 1 },
    ]);
    expect(body.registry).toEqual({ available: true, snapshotAt: '2026-12-12T01:00:00.000Z' });
  });

  it('does not offer a stored namespace that cannot be written as a reference', async () => {
    const { harness } = await make(snapshot([{ id: 'a', namespaces: ['Domain/Creative', '/lead', 'ok', 'two//slashes', 'has space'] }]));
    const body = configurationsResponseSchema.parse((await harness.get('/api/v1/tools/configurations')).body);
    expect(body.namespaces).toEqual([{ path: 'ok', toolCount: 1 }]);
  });

  it('an unreachable llm-bot gives 200 with that preset unavailable; the other preset is unaffected', async () => {
    const gone = new StubLlmBot();
    await gone.start();
    const url = gone.url;
    await gone.stop();
    harness = await createApiHarness({
      overrides: { registry: { get: async () => snapshot([]) } as never, configurations: new ConfigurationResolver({ llmBotUrl: url }) },
    });
    const res = await harness.get('/api/v1/tools/configurations');
    expect(res.status).toBe(200);
    const body = configurationsResponseSchema.parse(res.body);
    expect(body.presets[0]).toMatchObject({ ref: 'root', endpoints: ['root'] });
    expect(body.presets[0].unavailable).toBeUndefined();
    expect(body.presets[1]).toMatchObject({ ref: 'consumer:llm-bot', endpoints: [], unavailable: { code: 'consumer_unreachable' } });
    expect(JSON.stringify(res.body)).not.toContain('127.0.0.1');
  });

  it('an unreadable registry gives 200 with no namespaces and registry.available false; the presets are still returned', async () => {
    const { harness } = await make({ available: false, error: { code: 'unreachable', message: 'x' } });
    const res = await harness.get('/api/v1/tools/configurations');
    expect(res.status).toBe(200);
    const body = configurationsResponseSchema.parse(res.body);
    expect(body.namespaces).toEqual([]);
    expect(body.registry).toEqual({ available: false });
    expect(body.presets).toHaveLength(2);
  });

  it('passes the caller to the registry read, and refresh=1 bypasses the cache', async () => {
    const { get, harness } = await make(snapshot([]));
    await harness.get('/api/v1/tools/configurations');
    await harness.get('/api/v1/tools/configurations?refresh=1');
    expect(get).toHaveBeenNthCalledWith(1, { uid: INSPECTOR.uid }, false);
    expect(get).toHaveBeenNthCalledWith(2, { uid: INSPECTOR.uid }, true);
  });

  it('env must equal the server environment: 409 environment_mismatch with details.environment', async () => {
    const { get, harness } = await make(snapshot([]));
    const bad = await harness.get('/api/v1/tools/configurations?env=prod');
    expect(bad.status).toBe(409);
    expect(bad.body).toEqual({ error: { code: 'environment_mismatch', message: expect.any(String), details: { environment: 'staging' } } });
    expect(get).not.toHaveBeenCalled();
    expect((await harness.get('/api/v1/tools/configurations?env=staging')).status).toBe(200);
    expect((await harness.get('/api/v1/tools/configurations?env=')).status).toBe(400);
  });

  it('is behind the permission gate', async () => {
    const { get, harness } = await make(snapshot([]), { principal: null });
    const res = await harness.get('/api/v1/tools/configurations');
    expect(res.status).toBe(401);
    expect(get).not.toHaveBeenCalled();
  });
});
