import { DEFAULT_CALL_TIMEOUT_MS, OrchestratorClient, OrchestratorError } from '../orchestrator-client';
import { jsonToolResult, StubMcpServer } from './support/stub-mcp-server';

const TOKEN = 'test-mcp-token-value';

/** Awaits a call that must fail with an OrchestratorError and returns it. */
async function failure(call: Promise<unknown>): Promise<OrchestratorError> {
  try {
    await call;
  } catch (err) {
    if (err instanceof OrchestratorError) return err;
    throw err;
  }
  throw new Error('expected the call to fail');
}

describe('OrchestratorClient.callTool', () => {
  const stub = new StubMcpServer();
  const make = (over: Partial<{ baseUrl: string; mcpToken: string; timeoutMs: number }> = {}) =>
    new OrchestratorClient({ baseUrl: `${stub.url}/mcp`, mcpToken: TOKEN, timeoutMs: 5000, ...over });

  beforeAll(() => stub.start());
  afterAll(() => stub.stop());
  beforeEach(() => {
    stub.reset();
    stub.handlers = {};
  });

  it('bounds a call at 10 s unless configured otherwise', () => {
    expect(DEFAULT_CALL_TIMEOUT_MS).toBe(10_000);
    expect(new OrchestratorClient({ baseUrl: stub.url, mcpToken: TOKEN }).timeoutMs).toBe(10_000);
    expect(make({ timeoutMs: 1234 }).timeoutMs).toBe(1234);
  });

  it('calls an own tool by bare name on root and parses the JSON text result', async () => {
    stub.handlers.call = () => jsonToolResult({ tools: [{ id: 'a' }], total: 1 });
    const out = await make().callTool('tool.list', { source: 'mcp' }, { uid: 'twitch:1' });
    expect(out).toEqual({ tools: [{ id: 'a' }], total: 1 });

    const calls = stub.rpcCalls('tools/call');
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/mcp');
    expect(calls[0].rpc?.params).toMatchObject({ name: 'tool.list', arguments: { source: 'mcp' } });
  });

  it('sends the bearer token, the caller as admin-ui:<uid> and a correlation id', async () => {
    stub.handlers.call = () => jsonToolResult({});
    await make().callTool('tool.get', { id: 'x' }, { uid: 'twitch:91960688', correlationId: 'corr-1' });
    const h = stub.rpcCalls('tools/call')[0].headers;
    expect(h.authorization).toBe(`Bearer ${TOKEN}`);
    expect(h['x-user-id']).toBe('admin-ui:twitch:91960688');
    expect(h['x-correlation-id']).toBe('corr-1');
  });

  it('generates a correlation id when none is given', async () => {
    stub.handlers.call = () => jsonToolResult({});
    await make().callTool('tool.get', {}, { uid: 'u' });
    expect(stub.rpcCalls('tools/call')[0].headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('omits Authorization when no token is configured', async () => {
    stub.handlers.call = () => jsonToolResult({});
    await make({ mcpToken: '' }).callTool('tool.get', {}, { uid: 'u' });
    expect(stub.rpcCalls('tools/call')[0].headers.authorization).toBeUndefined();
  });

  it('reports a tool error as tool_error without leaking the tool text', async () => {
    stub.handlers.call = () => ({ result: { isError: true, content: [{ type: 'text', text: 'secret detail' }] } });
    const err = await failure(make().callTool('tool.get', {}, { uid: 'u' }));
    expect(err).toBeInstanceOf(OrchestratorError);
    expect(err.code).toBe('tool_error');
    expect(err.message).not.toContain('secret detail');
  });

  it('reports a non-JSON result as protocol', async () => {
    stub.handlers.call = () => ({ result: { content: [{ type: 'text', text: 'not json' }] } });
    const err = await failure(make().callTool('tool.get', {}, { uid: 'u' }));
    expect(err.code).toBe('protocol');
  });

  it('maps 401 to unauthorized and other statuses to http, with the status', async () => {
    stub.handlers.initialize = () => ({ status: 401, body: 'no' });
    const a = await failure(make().callTool('tool.get', {}, { uid: 'u' }));
    expect(a.code).toBe('unauthorized');

    stub.handlers.initialize = () => ({ status: 500, body: 'boom' });
    const b = await failure(make().callTool('tool.get', {}, { uid: 'u' }));
    expect(b.code).toBe('http');
    expect(b.status).toBe(500);
  });

  it('times out on a stalled endpoint within the configured timeout', async () => {
    stub.handlers.call = () => ({ stall: true });
    const started = Date.now();
    const err = await failure(make({ timeoutMs: 300 }).callTool('tool.get', {}, { uid: 'u' }));
    expect(err.code).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('does not retry a timeout or an HTTP error', async () => {
    stub.handlers.call = () => ({ stall: true });
    await make({ timeoutMs: 300 }).callTool('tool.get', {}, { uid: 'u' }).catch(() => undefined);
    expect(stub.rpcCalls('tools/call')).toHaveLength(1);

    stub.reset();
    stub.handlers = { initialize: () => ({ status: 503 }) };
    await make().callTool('tool.get', {}, { uid: 'u' }).catch(() => undefined);
    expect(stub.rpcCalls('initialize')).toHaveLength(1);
  });

  it('retries once on a connection error and succeeds when the retry is answered', async () => {
    stub.handlers.call = () => jsonToolResult({ ok: true });
    stub.dropNext = 1; // the first initialize is cut off
    await expect(make().callTool('tool.get', {}, { uid: 'u' })).resolves.toEqual({ ok: true });
    expect(stub.rpcCalls('initialize')).toHaveLength(2);
  });

  it('retries only once: two connection errors in a row give unreachable, with no host or token in the message', async () => {
    stub.dropNext = 10;
    const err = await failure(make().callTool('tool.get', {}, { uid: 'u' }));
    expect(err.code).toBe('unreachable');
    expect(err.message).not.toContain('127.0.0.1');
    expect(err.message).not.toContain(TOKEN);
    expect(stub.rpcCalls('initialize')).toHaveLength(2);
  });

  it('reports unreachable when nothing listens on the port', async () => {
    const gone = new StubMcpServer();
    await gone.start();
    const url = gone.url;
    await gone.stop();
    const err = await failure(make({ baseUrl: `${url}/mcp`, timeoutMs: 2000 }).callTool('tool.get', {}, { uid: 'u' }));
    expect(err.code).toBe('unreachable');
    expect(err.message).not.toContain('127.0.0.1');
  });

  it('accepts the base URL with or without /mcp', async () => {
    stub.handlers.call = () => jsonToolResult({ ok: true });
    for (const baseUrl of [stub.url, `${stub.url}/`, `${stub.url}/mcp`]) {
      stub.reset();
      await expect(make({ baseUrl }).callTool('x', {}, { uid: 'u' })).resolves.toEqual({ ok: true });
      expect(stub.rpcCalls('tools/call')[0].path).toBe('/mcp');
    }
  });
});
