import { explanationResponseSchema } from '../../../../../types/tool-workbench';
import type { ToolsServices } from '../services';
import { createApiHarness, type ApiHarness } from './support/api-harness';
import { jsonToolResult, StubMcpServer, type StubReply, type StubRequest } from './support/stub-mcp-server';

const ADVERTISED = {
  toolId: 'mcp:alpha', endpoint: 'ns:utility', outcome: 'advertised', advertisedName: 'utility.alpha', derivation: 'namespaced',
  evaluatedAt: '2026-12-12T03:00:00.000Z',
};
const OMITTED = {
  toolId: 'mcp:beta', endpoint: 'root', outcome: 'omitted', reason: 'over-cap', detail: { cap: 200, servable: 288 },
  evaluatedAt: '2026-12-12T03:00:00.000Z',
};
const argsOf = (req: StubRequest) => (req.rpc?.params as { arguments?: Record<string, unknown> } | undefined)?.arguments ?? {};

describe('GET /api/v1/tools/explanation', () => {
  const mcp = new StubMcpServer();
  let harness: ApiHarness | undefined;
  let answer: (req: StubRequest) => StubReply;
  const explainCalls = () => mcp.rpcCalls('tools/call');

  const open = async (extra: Parameters<typeof createApiHarness>[0] = {}) => {
    harness = await createApiHarness({ env: { TOOL_ORCHESTRATOR_URL: `${mcp.url}/mcp` }, ...extra });
  };
  const get = (query: string) => (harness as ApiHarness).get(`/api/v1/tools/explanation?${query}`);

  beforeAll(() => mcp.start());
  afterAll(() => mcp.stop());
  beforeEach(() => {
    mcp.reset();
    mcp.handlers = {}; // reset() keeps handlers: an `initialize` failure set by one case must not reach the next
    answer = () => jsonToolResult(ADVERTISED);
    mcp.handlers.call = (req) => answer(req);
  });
  afterEach(async () => { await harness?.close(); harness = undefined; });

  it('returns the output of tool.advertisement.explain unchanged, for an advertised and an omitted tool', async () => {
    await open();
    for (const payload of [ADVERTISED, OMITTED]) {
      answer = () => jsonToolResult(payload);
      const res = await get(`tool=${encodeURIComponent(payload.toolId)}&endpoint=${payload.endpoint}`);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual(payload);
      expect(explanationResponseSchema.parse(res.body)).toMatchObject({ outcome: payload.outcome });
    }
  });

  it('does not strip or add fields: what the orchestrator sends is what the browser gets', async () => {
    answer = () => jsonToolResult({ ...OMITTED, aFutureField: { nested: [1, 2] } });
    await open();
    const res = await get('tool=mcp:beta&endpoint=root');
    expect(res.body).toEqual({ ...OMITTED, aFutureField: { nested: [1, 2] } });
  });

  it('asks the orchestrator for exactly this tool and endpoint, as the caller', async () => {
    await open();
    await get(`tool=${encodeURIComponent('internal:tool-orchestrator/tool.list')}&endpoint=ns:domain/creative`);
    expect(explainCalls()).toHaveLength(1);
    expect((explainCalls()[0].rpc?.params as { name: string }).name).toBe('tool.advertisement.explain');
    expect(argsOf(explainCalls()[0])).toEqual({ toolId: 'internal:tool-orchestrator/tool.list', endpoint: 'ns:domain/creative' });
    expect(explainCalls()[0].headers['x-user-id']).toBe('admin-ui:twitch:91960688');
    expect(explainCalls()[0].headers.authorization).toMatch(/^Bearer /);
  });

  it('passes the tool ID on exactly as given: case, spaces and separators are not touched', async () => {
    await open();
    const toolId = ' mcp:My-Server/Tool_One ';
    await get(`tool=${encodeURIComponent(toolId)}&endpoint=root`);
    expect(argsOf(explainCalls()[0]).toolId).toBe(toolId);
  });

  describe('when the read does not work the answer is unknown, with no reason', () => {
    const unknownFor = async (label: string) => {
      const res = await get('tool=mcp:alpha&endpoint=root');
      expect([label, res.status]).toEqual([label, 200]);
      const body = explanationResponseSchema.parse(res.body);
      expect(body).toEqual({ outcome: 'unknown', message: expect.stringContaining('could not be read') });
      // nothing that looks like an established cause
      for (const key of ['reason', 'advertisedName', 'derivation', 'detail', 'toolId', 'endpoint', 'evaluatedAt']) expect(key in res.body).toBe(false);
      return res;
    };

    it.each([
      ['an HTTP error', () => { mcp.handlers.initialize = () => ({ status: 500, body: 'secret upstream detail' }); }, false],
      ['a rejected credential', () => { mcp.handlers.initialize = () => ({ status: 401 }); }, false],
      ['a tool error', () => { answer = () => ({ result: { isError: true, content: [{ type: 'text', text: 'ToolRegistry not initialized: secret upstream detail' }] } }); }, true],
      ['a method-not-found answer (an older orchestrator without the tool)', () => { answer = () => ({ error: { code: -32601, message: 'Method not found' } }); }, true],
      ['a reply that is not JSON', () => { answer = () => ({ result: { content: [{ type: 'text', text: 'not json' }] } }); }, true],
      ['a reply that is not an explanation', () => { answer = () => jsonToolResult({ outcome: 'advertised' }); }, true],
      ['a reply with an outcome it does not know', () => { answer = () => jsonToolResult({ ...ADVERTISED, outcome: 'maybe' }); }, true],
      ['a reply that is not an object', () => { answer = () => jsonToolResult(['x']); }, true],
      ['a cut connection', () => { mcp.dropNext = 10; }, false],
    ])('%s', async (label, arrange, reachesTool) => {
      arrange();
      await open();
      const res = await unknownFor(label);
      // a case about the reply must really have got a reply: it is not allowed to fail earlier for another reason
      expect(explainCalls().length > 0).toBe(reachesTool);
      expect(JSON.stringify(res.body)).not.toContain('secret upstream detail');
      expect(JSON.stringify(res.body)).not.toContain('127.0.0.1');
      expect(JSON.stringify(res.body)).not.toContain('Bearer');
    });

    it('an error that is not an OrchestratorError gets the generic text, never its own', async () => {
      const failing = { callTool: async () => { throw new Error('secret upstream detail at http://10.0.0.7:3000'); } } as unknown as ToolsServices['client'];
      await open({ overrides: { client: failing } });
      const res = await unknownFor('plain error');
      expect(res.body.message).toBe('The explanation could not be read: tool-orchestrator could not be asked');
      expect(JSON.stringify(res.body)).not.toContain('10.0.0.7');
      expect((harness as ApiHarness).logs.find(([, event]) => event === 'admin_ui.explanation_unavailable')).toEqual(['warn', 'admin_ui.explanation_unavailable', { code: 'unexpected' }]);
      expect(JSON.stringify((harness as ApiHarness).logs)).not.toContain('10.0.0.7');
    });

    it('logs the failure code, not the upstream wording', async () => {
      mcp.handlers.initialize = () => ({ status: 500, body: 'secret upstream detail' });
      await open();
      await unknownFor('logged');
      const entry = (harness as ApiHarness).logs.find(([, event]) => event === 'admin_ui.explanation_unavailable');
      expect(entry).toEqual(['warn', 'admin_ui.explanation_unavailable', { code: 'http' }]);
      expect(JSON.stringify((harness as ApiHarness).logs)).not.toContain('secret upstream detail');
    });
  });

  describe('request validation', () => {
    it.each([
      ['no tool', 'endpoint=root', 'tool'],
      ['an empty tool', 'tool=&endpoint=root', 'tool'],
      ['a tool ID that is too long', `tool=${'x'.repeat(501)}&endpoint=root`, 'tool'],
      ['no endpoint', 'tool=mcp:alpha', 'endpoint'],
      ['an empty endpoint', 'tool=mcp:alpha&endpoint=', 'endpoint'],
      ['an endpoint that is not a reference', 'tool=mcp:alpha&endpoint=utility', 'endpoint'],
      ['an endpoint path that is not normalised', 'tool=mcp:alpha&endpoint=ns:Utility', 'endpoint'],
      ['an endpoint with a double slash', `tool=mcp:alpha&endpoint=${encodeURIComponent('ns:a//b')}`, 'endpoint'],
      ['a URL as the endpoint', `tool=mcp:alpha&endpoint=${encodeURIComponent('http://evil.example/mcp')}`, 'endpoint'],
      ['a list as the endpoint', `tool=mcp:alpha&endpoint=${encodeURIComponent('ns:a,ns:b')}`, 'endpoint'],
      ['a repeated tool parameter', 'tool=a&tool=b&endpoint=root', 'tool'],
    ])('%s is 400 invalid_request naming the parameter, with no upstream call', async (_name, query, field) => {
      await open();
      const res = await get(query);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
      expect(JSON.stringify(res.body.error.details)).toContain(`"path":"${field}"`);
      expect(mcp.requests).toHaveLength(0);
    });

    it('env other than the server environment is 409 with details.environment, before any read', async () => {
      await open();
      const res = await get('tool=mcp:alpha&endpoint=root&env=prod');
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ code: 'environment_mismatch', details: { environment: 'staging' } });
      expect(mcp.requests).toHaveLength(0);
    });

    it('is behind the permission gate', async () => {
      await open({ principal: null });
      expect((await get('tool=mcp:alpha&endpoint=root')).status).toBe(401);
      expect(mcp.requests).toHaveLength(0);
    });
  });
});
