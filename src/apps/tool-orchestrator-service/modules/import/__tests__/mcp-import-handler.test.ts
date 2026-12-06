/**
 * External MCP import handler (Sprint 72, BL-007): processing order, outcomes, failure guarantees,
 * dedupe, serialization, audit logs, restart reconnect. Real fixture + McpClientManager + ToolRegistry.
 */
import * as http from 'http';
import type { AddressInfo } from 'net';
import {
  isMcpImportCompletedEvent,
  isMcpImportFailedEvent,
  isMcpImportCompletedPayloadV1,
  MCP_IMPORT_ERROR_CODES,
  type McpImportErrorCode,
} from '../../../../../types/events';
import { McpClientManager } from '../../../../../common/mcp/client-manager';
import { createHarness, importRequest, toLoopback, FIXTURE_HOST, NOW, SECRET_VALUE, type Harness } from '../__fixtures__/import-harness';

const validImport = (h: Harness, over: Record<string, unknown> = {}) => ({
  action: 'import' as const,
  serverName: 'ext-fixture',
  transport: 'streamable-http' as const,
  url: h.url,
  auth: { type: 'bearer' as const, secretRef: 'EXTERNAL_MCP_FIXTURE_TOKEN' },
  options: { toolFilter: ['echo', 'add'], requiredRoles: ['admin'] },
  client: { source: 'brat-cli' as const, version: '0.53.0' },
  ...over,
});

describe('McpImportHandler: happy path (new server)', () => {
  let h: Harness;
  beforeEach(async () => { h = await createHarness({ fixture: { token: SECRET_VALUE } }); });
  afterEach(async () => { await h.close(); });

  it('imports the filtered tools, stores the record, publishes events, and replies with a completed event', async () => {
    const request = importRequest(validImport(h));
    const outcome = await h.handler.handle(request);
    expect(outcome.status).toBe('completed');

    // Rows (D5)
    const rows = await h.rows();
    expect(rows.map((r) => r.id).sort()).toEqual(['mcp:ext-fixture/add', 'mcp:ext-fixture/echo']);
    expect(rows.find((r) => r.id === 'mcp:ext-fixture/echo')).toMatchObject({
      canonicalName: 'ext-fixture.echo', namespaces: ['external'], status: 'active',
      rbac: { userRoles: { required: ['admin'] } },
      sourceMetadata: {
        mcpServer: { name: 'ext-fixture' },
        external: {
          remoteName: 'echo', importedVia: 'internal.mcp.import.requested.v1', correlationId: 'corr-import-1',
          requestedBy: { principal: 'importer', connectionUserId: 'brat-cli:import', clientSource: 'brat-cli' },
        },
      },
    });

    // Record (auth by reference only)
    expect(h.records.get('ext-fixture')).toMatchObject({
      name: 'ext-fixture', kind: 'external', transport: 'sse', url: h.url, status: 'active',
      toolFilter: ['echo', 'add'], requestedToolFilter: ['echo', 'add'], requiredRoles: ['admin'],
      env: { Authorization: 'Bearer ${EXTERNAL_MCP_FIXTURE_TOKEN}' },
      discoverySource: 'internal.mcp.import.requested.v1', correlationId: 'corr-import-1',
      lastImport: { correlationId: 'corr-import-1', outcome: 'completed', requestedBy: { principal: 'importer' } },
    });
    expect(JSON.stringify([...h.records.values()])).not.toContain(SECRET_VALUE);

    // Tool events: one registered per new row, trigger import, the request's correlationId
    expect(h.toolEvents.publishRegistered).toHaveBeenCalledTimes(2);
    expect(h.toolEvents.publishRegistered).toHaveBeenCalledWith(expect.objectContaining({ id: 'mcp:ext-fixture/echo' }), { trigger: 'import', correlationId: 'corr-import-1' });

    // Live connection + served tool reload
    expect(h.manager.getClient('ext-fixture')).toBeDefined();
    expect(h.deps.reloadTools).toHaveBeenCalled();

    // Outcome event: one reply and one notification, same envelope as the request
    expect(h.replies).toHaveLength(1);
    const reply = h.replies[0];
    expect(isMcpImportCompletedEvent(reply)).toBe(true);
    expect(reply).toMatchObject({
      correlationId: request.correlationId, traceId: 'trace-1', type: 'mcp.import.completed.v1',
      ingress: request.ingress, identity: request.identity, egress: request.egress, routing: request.routing,
    });
    expect(reply.annotations).toEqual([expect.objectContaining({ kind: 'mcp.import.result', source: 'tool-orchestrator', label: 'completed', id: expect.any(String), createdAt: NOW.toISOString() })]);
    expect(reply.payload).toEqual({
      action: 'import',
      serverName: 'ext-fixture',
      tools: [
        { name: 'echo', exposedName: 'external.ext-fixture.echo', status: 'registered' },
        { name: 'add', exposedName: 'external.ext-fixture.add', status: 'registered' },
        { name: 'fail', status: 'skipped', reason: 'FILTERED: not in toolFilter' },
      ],
      summary: { registered: 2, updated: 0, skipped: 1, removed: 0 },
      requestedBy: { principal: 'importer', connectionUserId: 'brat-cli:import', clientSource: 'brat-cli' },
    });
    expect(reply.payload).not.toHaveProperty('text');
    expect(h.notifications).toEqual([{ topic: 'internal.mcp.import.completed.v1', event: JSON.parse(JSON.stringify(reply)) }]);
  });

  it('audit logs carry correlationId, serverName and requestedBy, and never the secret value', async () => {
    await h.handler.handle(importRequest(validImport(h)));
    const received = h.logs.find((l) => l.msg === 'mcp_import.received');
    const completed = h.logs.find((l) => l.msg === 'mcp_import.completed');
    for (const entry of [received, completed]) {
      expect(entry?.ctx).toMatchObject({ correlationId: 'corr-import-1', serverName: 'ext-fixture', requestedBy: { principal: 'importer' } });
    }
    expect(JSON.stringify(h.logs)).not.toContain(SECRET_VALUE);
  });

  it('a notification failure does not stop the reply (fail-open)', async () => {
    await h.close();
    h = await createHarness({ fixture: { token: SECRET_VALUE }, deps: { publishNotification: async () => { throw new Error('bus down'); } } });
    await h.handler.handle(importRequest(validImport(h)));
    expect(h.replies).toHaveLength(1);
    expect(h.logs.some((l) => l.msg === 'mcp_import.notification_failed')).toBe(true);
  });

  it('the registry watcher replaying the stored record keeps the live connection (no restart)', async () => {
    // Found in the Sprint 72 staging E2E: the live connect lacked the record's status, so the watcher's
    // connectServer for the new record saw a different signature and restarted the connection.
    await h.handler.handle(importRequest(validImport(h)));
    const client = h.manager.getClient('ext-fixture');
    expect(client).toBeDefined();
    await h.manager.connectServer(toLoopback(h.records.get('ext-fixture') as any, h.fixture.port));
    expect(h.manager.getClient('ext-fixture') === client).toBe(true);
    expect(h.logs.filter((l) => l.msg === 'mcp.client_manager.restarting')).toEqual([]);
  });

  it('after a simulated restart, the record reconnects with the same filter and creates no duplicates', async () => {
    await h.handler.handle(importRequest(validImport(h)));
    const before = (await h.rows()).length;
    // A fresh client manager + the real registry adapter path is covered in BL-006; here the persisted
    // record itself is replayed as the watcher would (same toolFilter, kind external).
    const restarted = new McpClientManager({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) } as any, { registerTool: jest.fn(async () => undefined), unregisterTool: jest.fn() } as any);
    restarted.setExternalConnectGuard(async () => ({ ok: true }));
    const record = h.records.get('ext-fixture')!;
    try {
      await restarted.connectServer(toLoopback(record as any, h.fixture.port));
      expect(restarted.getClient('ext-fixture')).toBeDefined();
    } finally {
      await restarted.shutdown();
    }
    const after = await h.rows();
    expect(after.length).toBe(before);
    expect(after.filter((r) => r.sourceMetadata?.mcpServer?.name === 'tool-orchestrator')).toEqual([]);
  });
});

describe('McpImportHandler: every failure code, nothing left behind', () => {
  let h: Harness;
  afterEach(async () => { await h?.close(); });

  const expectFailed = (code: McpImportErrorCode) => {
    expect(h.replies).toHaveLength(1);
    expect(isMcpImportFailedEvent(h.replies[0])).toBe(true);
    expect(h.replies[0].payload?.error.code).toBe(code);
    expect(h.notifications).toEqual([{ topic: 'internal.mcp.import.failed.v1', event: expect.anything() }]);
  };
  const expectNothingWritten = async () => {
    expect(await h.rows()).toEqual([]);
    expect(h.records.size).toBe(0);
    expect(h.manager.getClient('ext-fixture')).toBeUndefined();
    expect(h.pendingTimers()).toBe(0);
    expect(h.toolEvents.publishRegistered).not.toHaveBeenCalled();
  };

  it.each([
    ['INVALID_REQUEST (literal env)', (x: Harness) => importRequest(validImport(x, { env: { A: 'b' } }))],
    ['UNSUPPORTED_TRANSPORT (stdio)', (x: Harness) => importRequest(validImport(x, { transport: 'stdio' }))],
    ['URL_NOT_ALLOWED (host not allowlisted)', (x: Harness) => importRequest(validImport(x, { url: 'https://evil.example.net/mcp' }))],
    ['URL_NOT_ALLOWED (a Bit host)', (x: Harness) => importRequest(validImport(x, { url: 'http://llm-bot:3000/mcp' }))],
    ['SECRET_NOT_FOUND', (x: Harness) => importRequest(validImport(x, { auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_MISSING' } }))],
    ['CONNECTION_FAILED (allowlisted host does not resolve)', (x: Harness) => importRequest(validImport(x, { url: 'http://unreachable.test/mcp' }))],
    ['NO_TOOLS_MATCHED', (x: Harness) => importRequest(validImport(x, { options: { toolFilter: ['nope'] } }))],
  ])('%s', async (label, build) => {
    h = await createHarness({ fixture: { token: SECRET_VALUE } });
    await h.handler.handle(build(h));
    expectFailed(label.split(' ')[0] as McpImportErrorCode);
    await expectNothingWritten();
  });

  it('NAME_CONFLICT for a name held by a Bit record (record unchanged)', async () => {
    const bitRecord = { name: 'llm-bot', transport: 'sse', url: 'http://llm-bot.bitbrat.local:3000/mcp', discoverySource: 'internal.bit.started.v1' };
    h = await createHarness({ fixture: { token: SECRET_VALUE }, records: { 'llm-bot': { ...bitRecord } } });
    await h.handler.handle(importRequest(validImport(h, { serverName: 'llm-bot' })));
    expectFailed('NAME_CONFLICT');
    expect(h.records.get('llm-bot')).toEqual(bitRecord);
    expect(await h.rows()).toEqual([]);
  });

  it('CONNECTION_FAILED when the server refuses the token (401)', async () => {
    h = await createHarness({ fixture: { token: 'a-different-token' } });
    await h.handler.handle(importRequest(validImport(h)));
    expectFailed('CONNECTION_FAILED');
    await expectNothingWritten();
  });

  it('URL_NOT_ALLOWED when the server redirects (never followed)', async () => {
    h = await createHarness({ fixture: { redirectTo: 'http://169.254.169.254/latest' } });
    await h.handler.handle(importRequest(validImport(h, { auth: undefined })));
    expectFailed('URL_NOT_ALLOWED');
    expect(h.replies[0].payload?.error.message).toMatch(/redirect refused/);
    await expectNothingWritten();
  });

  it('TIMEOUT for a server that never answers', async () => {
    const sockets = new Set<import('net').Socket>();
    const hang = http.createServer(() => undefined);
    hang.on('connection', (s) => { sockets.add(s); });
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', () => r()));
    const port = (hang.address() as AddressInfo).port;
    h = await createHarness({
      allowedHosts: `${FIXTURE_HOST}:${port}`,
      deps: { timeoutMs: 300 },
    });
    // Point the transport at the hanging server instead of the fixture.
    h.deps.connectAndDiscover = (config, t) => h.manager.connectAndDiscover({ ...config, url: `http://127.0.0.1:${port}/mcp` }, t);
    try {
      await h.handler.handle(importRequest(validImport(h, { url: `http://${FIXTURE_HOST}:${port}/mcp`, auth: undefined })));
      expectFailed('TIMEOUT');
      await expectNothingWritten();
    } finally {
      sockets.forEach((s) => s.destroy());
      await new Promise<void>((r) => hang.close(() => r()));
    }
  });

  it('TOO_MANY_TOOLS above MCP_IMPORT_MAX_TOOLS', async () => {
    h = await createHarness({ fixture: { extraTools: 5 }, deps: { maxTools: 4 } });
    await h.handler.handle(importRequest(validImport(h, { auth: undefined, options: {} })));
    expectFailed('TOO_MANY_TOOLS');
    await expectNothingWritten();
  });

  it('INTERNAL_ERROR when storing the record fails: new rows are rolled back', async () => {
    h = await createHarness({ fixture: { token: SECRET_VALUE }, deps: { putServerRecord: async () => { throw new Error('db down'); } } });
    await h.handler.handle(importRequest(validImport(h)));
    expectFailed('INTERNAL_ERROR');
    expect(await h.rows()).toEqual([]);
    expect(h.manager.getClient('ext-fixture')).toBeUndefined();
    expect(h.toolEvents.publishRegistered).not.toHaveBeenCalled();
    expect(h.logs.some((l) => l.msg === 'mcp_import.rolled_back')).toBe(true);
  });

  describe('EXPIRED and FORBIDDEN write nothing and never connect', () => {
    it.each([
      ['EXPIRED (older than the max age)', { ingressAt: new Date(NOW.getTime() - 300_001).toISOString() }],
      ['EXPIRED (unparseable ingressAt)', { ingressAt: 'yesterday' }],
      ['FORBIDDEN (token lacks mcp:import)', { principal: { uid: 'u', authenticated: true, permissions: ['event:inject'], injected: false } }],
      ['FORBIDDEN (anonymous)', { principal: { uid: 'anonymous', authenticated: false, permissions: ['mcp:import'], injected: false } }],
      ['FORBIDDEN (event.inject.v2)', { principal: { uid: 'u', authenticated: true, permissions: ['mcp:import', 'event:inject'], injected: true } }],
      ['FORBIDDEN (no principal)', { noPrincipal: true }],
    ])('%s', async (label, over) => {
      h = await createHarness({ fixture: { token: SECRET_VALUE } });
      await h.handler.handle(importRequest(validImport(h), over as any));
      expectFailed(label.split(' ')[0] as McpImportErrorCode);
      expect(h.fixture.requestCount()).toBe(0);
      await expectNothingWritten();
    });
  });

  it('every D1 code except the removal codes is reachable on the import path (removal: BL-008)', () => {
    const covered = new Set(['INVALID_REQUEST', 'FORBIDDEN', 'EXPIRED', 'UNSUPPORTED_TRANSPORT', 'URL_NOT_ALLOWED', 'NAME_CONFLICT',
      'SECRET_NOT_FOUND', 'CONNECTION_FAILED', 'TIMEOUT', 'NO_TOOLS_MATCHED', 'TOO_MANY_TOOLS', 'INTERNAL_ERROR']);
    expect(MCP_IMPORT_ERROR_CODES.filter((c) => !covered.has(c))).toEqual(['NOT_FOUND', 'NOT_EXTERNAL']);
  });

  it('ignores a delivery without a valid envelope (nothing to answer)', async () => {
    h = await createHarness();
    await expect(h.handler.handle({ type: 'mcp.import.requested.v1', payload: {} })).resolves.toEqual({ status: 'ignored', reason: 'invalid envelope' });
    expect(h.replies).toEqual([]);
  });
});

describe('McpImportHandler: dedupe and per-server serialization', () => {
  let h: Harness;
  afterEach(async () => { await h.close(); });

  it('a redelivery of the same correlationId is not imported twice', async () => {
    h = await createHarness({ fixture: { token: SECRET_VALUE } });
    const request = importRequest(validImport(h));
    await h.handler.handle(request);
    await expect(h.handler.handle(JSON.parse(JSON.stringify(request)))).resolves.toEqual({ status: 'ignored', reason: 'duplicate correlationId' });
    expect(h.replies).toHaveLength(1);
    expect(h.toolEvents.publishRegistered).toHaveBeenCalledTimes(2);
  });

  it.each([['first, second'], ['second, first']])('serializes requests for the same server (order: %s)', async (order) => {
    h = await createHarness({ fixture: { token: SECRET_VALUE } });
    let inFlight = 0;
    let maxInFlight = 0;
    const real = h.deps.connectAndDiscover;
    h.deps.connectAndDiscover = async (config, t) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((r) => setTimeout(r, 20));
        return await real(config, t);
      } finally {
        inFlight--;
      }
    };
    const a = importRequest(validImport(h, { options: { toolFilter: ['echo'], requiredRoles: [] } }), { correlationId: 'corr-a' });
    const b = importRequest(validImport(h, { options: { toolFilter: ['echo', 'add'], requiredRoles: ['admin'] } }), { correlationId: 'corr-b' });
    const pair = order === 'first, second' ? [a, b] : [b, a];
    const outcomes = await Promise.all(pair.map((r) => h.handler.handle(r)));
    expect(maxInFlight).toBe(1);
    expect(outcomes.map((o) => o.status)).toEqual(['completed', 'completed']);
    // The second one saw the first one's committed state.
    const second = outcomes[1];
    expect(second.status === 'completed' && isMcpImportCompletedPayloadV1(second.payload)).toBe(true);
    const ids = (await h.rows()).map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length); // no duplicate rows
    expect(h.records.get('ext-fixture')?.lastImport?.correlationId).toBe(pair[1].correlationId);
  });
});
