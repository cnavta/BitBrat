/**
 * McpClientManager support for external MCP servers (Sprint 72, BL-006), over real HTTP against the
 * BL-005 fixture with the real MCP SDK client (Sprint 71 LEARN-002).
 */
import * as http from 'http';
import type { AddressInfo } from 'net';
import { McpClientManager, McpConnectError, createNoRedirectFetch, classifyConnectError } from '../client-manager';
import type { McpServerConfig } from '../types';
import { startFixtureServer, type FixtureServer } from '../../../../tools/fixtures/external-mcp-server/server';

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), trace: jest.fn() };
const bit: any = { getLogger: () => logger, getConfig: jest.fn() };

function makeManager() {
  const registry = {
    registerTool: jest.fn(async () => undefined),
    unregisterTool: jest.fn(),
    registerResource: jest.fn(),
    unregisterResource: jest.fn(),
    registerPrompt: jest.fn(),
    unregisterPrompt: jest.fn(),
  };
  const manager = new McpClientManager(bit, registry as any);
  const guard = jest.fn(async (_url: string) => ({ ok: true as const }));
  manager.setExternalConnectGuard(guard);
  return { manager, registry, guard };
}

const external = (url: string, over: Partial<McpServerConfig> = {}): McpServerConfig => ({
  name: 'ext-fixture', kind: 'external', transport: 'sse', url, status: 'active', ...over,
});

const pendingTimers = (m: McpClientManager) => (m as any).reconnectTimers.size as number;

/** A server that accepts connections and never answers. */
async function hangingServer() {
  const sockets = new Set<import('net').Socket>();
  const server = http.createServer(() => { /* never respond */ });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((r) => { sockets.forEach((s) => s.destroy()); server.close(() => r()); }),
  };
}

/** A server that answers every JSON-RPC request with an empty result (initialize then fails validation). */
async function badProtocolServer() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let id: unknown = null;
      try { id = JSON.parse(body).id; } catch { /* ignore */ }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { nonsense: true } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/mcp`, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

describe('McpClientManager.connectAndDiscover (BL-006, D8)', () => {
  let fixture: FixtureServer | undefined;
  afterEach(async () => { await fixture?.close(); fixture = undefined; });

  it('lists every tool leniently, including one whose schema the SDK would reject, and keeps no state', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined, invalidTool: true });
    const { manager, guard } = makeManager();
    const tools = await manager.connectAndDiscover(external(fixture.url), 5000);
    expect(tools.map((t) => t.name)).toEqual(['echo', 'add', 'fail', 'invalid_schema']);
    expect(tools[3].inputSchema).toMatchObject({ type: 'array' });
    expect(guard).toHaveBeenCalledWith(fixture.url);
    expect(manager.getClient('ext-fixture')).toBeUndefined();
    expect(manager.getServerConfigs()).toEqual([]);
    expect(pendingTimers(manager)).toBe(0);
    await manager.shutdown();
  });

  it('sends the resolved bearer reference (never stored resolved)', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined, token: 'fixture-secret' });
    process.env.EXTERNAL_MCP_TEST_TOKEN = 'fixture-secret';
    try {
      const { manager } = makeManager();
      const config = external(fixture.url, { env: { Authorization: 'Bearer ${EXTERNAL_MCP_TEST_TOKEN}' } });
      await expect(manager.connectAndDiscover(config, 5000)).resolves.toHaveLength(3);
      expect(config.env).toEqual({ Authorization: 'Bearer ${EXTERNAL_MCP_TEST_TOKEN}' });
      await expect(manager.connectAndDiscover(external(fixture.url), 5000)).rejects.toMatchObject({ kind: 'connection' });
    } finally {
      delete process.env.EXTERNAL_MCP_TEST_TOKEN;
    }
  });

  it('classifies a refused connection and leaves no reconnect timer', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined });
    const url = fixture.url;
    await fixture.close();
    fixture = undefined;
    const { manager } = makeManager();
    const err = await manager.connectAndDiscover(external(url), 5000).catch((e) => e);
    expect(err).toBeInstanceOf(McpConnectError);
    expect(err.kind).toBe('connection');
    expect(pendingTimers(manager)).toBe(0);
    expect(manager.getServerConfigs()).toEqual([]);
  });

  it('is bounded by the timeout', async () => {
    const hang = await hangingServer();
    try {
      const { manager } = makeManager();
      const started = Date.now();
      const err = await manager.connectAndDiscover(external(hang.url), 300).catch((e) => e);
      expect(err).toMatchObject({ kind: 'timeout' });
      expect(Date.now() - started).toBeLessThan(3000);
      expect(pendingTimers(manager)).toBe(0);
    } finally {
      await hang.close();
    }
  });

  it('classifies a protocol failure', async () => {
    const bad = await badProtocolServer();
    try {
      const { manager } = makeManager();
      await expect(manager.connectAndDiscover(external(bad.url), 5000)).rejects.toMatchObject({ kind: 'protocol' });
    } finally {
      await bad.close();
    }
  });

  it('runs the D3 guard first: a denied target is never contacted', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined });
    const { manager, guard } = makeManager();
    guard.mockResolvedValueOnce({ ok: false, code: 'URL_NOT_ALLOWED', message: 'host is not in EXTERNAL_MCP_ALLOWED_HOSTS' } as any);
    await expect(manager.connectAndDiscover(external(fixture.url), 5000)).rejects.toMatchObject({
      kind: 'url-not-allowed', code: 'URL_NOT_ALLOWED', message: 'host is not in EXTERNAL_MCP_ALLOWED_HOSTS',
    });
    expect(fixture.requestCount()).toBe(0);
  });

  it('fails closed when no guard is installed', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined });
    const manager = new McpClientManager(bit, { registerTool: jest.fn() } as any);
    await expect(manager.connectAndDiscover(external(fixture.url), 5000)).rejects.toMatchObject({ kind: 'url-not-allowed' });
    expect(fixture.requestCount()).toBe(0);
  });

  it('refuses redirects from an external server (fixture redirect mode)', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined, redirectTo: 'http://169.254.169.254/latest/meta-data' });
    const { manager } = makeManager();
    const err = await manager.connectAndDiscover(external(fixture.url), 5000).catch((e) => e);
    expect(err).toMatchObject({ kind: 'url-not-allowed' });
    expect(err.message).toMatch(/redirect refused/);
  });

  it('rejects stdio and url-less configs', async () => {
    const { manager } = makeManager();
    await expect(manager.connectAndDiscover({ name: 'x', transport: 'stdio', command: 'sh' }, 1000)).rejects.toMatchObject({ kind: 'protocol' });
    await expect(manager.connectAndDiscover({ name: 'x', transport: 'sse' }, 1000)).rejects.toMatchObject({ kind: 'protocol' });
  });
});

describe('McpClientManager.connectServer for kind external (BL-006, D3, D5)', () => {
  let fixture: FixtureServer | undefined;
  afterEach(async () => { await fixture?.close(); fixture = undefined; });

  it('connects through the guard, discovers only filtered tools, tags them external, skips resources and prompts', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined, invalidTool: true });
    const { manager, registry, guard } = makeManager();
    const lastImport = { correlationId: 'req-1', at: '2026-12-04T15:00:00.000Z', requestedBy: { principal: 'u1', connectionUserId: 'brat-cli:x' } };
    await manager.connectServer(external(fixture.url, { toolFilter: ['echo', 'add'], requiredRoles: ['admin'], lastImport }));
    expect(guard).toHaveBeenCalledTimes(1);
    expect(manager.getClient('ext-fixture')).toBeDefined();
    expect(registry.registerTool).toHaveBeenCalledTimes(2);
    const tools = registry.registerTool.mock.calls.map((c: any[]) => c[0]);
    expect(tools.map((t: any) => t.external)).toEqual([
      { remoteName: 'echo', lastImport }, { remoteName: 'add', lastImport },
    ]);
    expect(tools.every((t: any) => t.originServer === 'ext-fixture' && JSON.stringify(t.requiredRoles) === '["admin"]')).toBe(true);
    expect(registry.registerResource).not.toHaveBeenCalled();
    expect(registry.registerPrompt).not.toHaveBeenCalled();
    await manager.shutdown();
  });

  it('runs the guard before every connect; a later denial (e.g. DNS changed) stops the connection without retries', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined });
    const { manager, guard } = makeManager();
    await manager.connectServer(external(fixture.url));
    expect(manager.getClient('ext-fixture')).toBeDefined();
    const requestsAfterFirst = fixture.requestCount();

    guard.mockResolvedValueOnce({ ok: false, code: 'URL_NOT_ALLOWED', message: 'resolves to 127.0.0.1' } as any);
    await manager.connectServer(external(fixture.url, { toolFilter: ['echo'] })); // changed config forces a reconnect
    expect(guard).toHaveBeenCalledTimes(2);
    expect(manager.getClient('ext-fixture')).toBeUndefined();
    expect(manager.getServerConfigs()).toEqual([]);
    expect(pendingTimers(manager)).toBe(0);
    expect(fixture.requestCount()).toBe(requestsAfterFirst); // the denied target was not contacted again
    expect(logger.error).toHaveBeenCalledWith('mcp.client_manager.external_target_denied', expect.objectContaining({ name: 'ext-fixture', code: 'URL_NOT_ALLOWED' }));
    await manager.shutdown();
  });

  it('refuses a redirecting external server without scheduling reconnects', async () => {
    fixture = await startFixtureServer({ port: 0, log: () => undefined, redirectTo: 'http://169.254.169.254/' });
    const { manager } = makeManager();
    await manager.connectServer(external(fixture.url));
    expect(manager.getClient('ext-fixture')).toBeUndefined();
    expect(manager.getServerConfigs()).toEqual([]);
    expect(pendingTimers(manager)).toBe(0);
    await manager.shutdown();
  });

  it('leaves Bit connection signatures unchanged (kind and toolFilter absent)', () => {
    const { manager } = makeManager();
    const sig = (c: McpServerConfig) => (manager as any).connectionSignature(c);
    const bitConfig: McpServerConfig = { name: 'utility', transport: 'sse', url: 'http://utility.bitbrat.local:3000/mcp' };
    expect(sig(bitConfig)).toBe(sig({ ...bitConfig, kind: undefined, toolFilter: undefined }));
    expect(sig({ ...bitConfig, kind: 'external' })).not.toBe(sig(bitConfig));
    expect(sig({ ...bitConfig, kind: 'external', toolFilter: ['a'] })).not.toBe(sig({ ...bitConfig, kind: 'external' }));
  });
});

describe('createNoRedirectFetch and classifyConnectError', () => {
  it('passes non-redirect responses through and refuses 3xx', async () => {
    const base = jest.fn(async (_url: any, init: any) => new Response('ok', { status: init.redirect === 'manual' ? 200 : 500 }));
    await expect(createNoRedirectFetch(base as any)('http://x', {})).resolves.toHaveProperty('status', 200);
    const redirecting = jest.fn(async () => new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/' } }));
    await expect(createNoRedirectFetch(redirecting as any)('http://x', {})).rejects.toMatchObject({ kind: 'url-not-allowed' });
  });

  it.each([
    [new McpConnectError('url-not-allowed', 'x', 'URL_NOT_ALLOWED'), 'url-not-allowed'],
    [Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), 'connection'],
    [new Error('Request timed out'), 'timeout'],
    [new Error('Streamable HTTP error: Error POSTing to endpoint (HTTP 401): Unauthorized'), 'connection'],
    [new Error('Invalid result for initialize'), 'protocol'],
  ])('classifies %s', (err, kind) => {
    expect(classifyConnectError(err).kind).toBe(kind);
  });
});
