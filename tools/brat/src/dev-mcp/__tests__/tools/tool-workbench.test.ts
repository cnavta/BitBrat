/**
 * Dev MCP tool workbench tools (Sprint 75, BL-026; TA §9, AC-12). The HTTP calls go to a real local fixture server.
 */
import * as http from 'http';
import type { AddressInfo } from 'net';
import {
  DEFAULT_COMPARE_LIMIT,
  inquiryQuery,
  resolveAdminUiUrl,
  setWorkbenchDeps,
  shareUrlFor,
  toolWorkbenchTools,
  toolsCatalogTool,
  toolsCompareTool,
  toolsExplainTool,
  toolsInspectTool,
  trimRows,
  type WorkbenchDeps,
} from '../../tools/tool-workbench';
import { resolveApiToken, resolveImportToken } from '../../../business/mcp-import-request';
import { buildDockerPsCommand, parsePortFromDockerPs } from '../../../context/gateway-discovery';
import { RuntimeConfigSchema } from '../../../config/execution-context-schema';

const TOKEN = 'secret-token-value-123';
const AT = '2026-12-14T15:00:00.000Z';

const row = (key: string, difference: string) => ({
  key,
  identity: { kind: 'registry', toolId: key.slice(5), registryRecord: 'found' },
  a: { state: 'advertised', advertisements: [{ endpoint: 'root', name: key.slice(5) }] },
  b: { state: difference === 'only-a' ? 'absent' : 'advertised', advertisements: difference === 'only-a' ? [] : [{ endpoint: 'ns:utility', name: key.slice(5) }] },
  difference,
});
const COMPARISON = {
  environment: 'staging',
  generatedAt: AT,
  sides: { a: { configuration: { ref: 'root' }, observations: [] }, b: { configuration: { ref: 'ns:utility' }, observations: [] } },
  rows: [row('tool:one', 'same'), row('tool:two', 'only-a'), row('tool:three', 'spelling'), row('tool:four', 'same'), row('tool:five', 'only-a')],
  summary: { same: 2, spelling: 1, onlyA: 2, onlyB: 0, indeterminate: 0, unresolved: 0 },
  registry: { available: true, snapshotAt: AT },
};
const INSPECTION = { selection: 'tool:grockle', resolution: 'registry-tool', tool: { id: 'grockle' }, fields: {}, advertisements: [], observations: [], missing: [] };
const CATALOG = { records: [{ id: 'mcp:a' }], total: 1, facets: { namespaces: [], sources: [], statuses: [] }, registry: { snapshotAt: AT } };
const EXPLANATION = { toolId: 'grockle', endpoint: 'ns:utility', outcome: 'omitted', reason: 'not-in-namespace', evaluatedAt: AT };

interface Seen { path: string; query: URLSearchParams; auth: string | undefined }

let server: http.Server;
let base: string;
let seen: Seen[];
let reply: (path: string) => { status: number; body: unknown };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    seen.push({ path: url.pathname, query: url.searchParams, auth: req.headers.authorization });
    const { status, body } = reply(url.pathname);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => new Promise<void>((resolve) => server.close(() => resolve())));

const DEFAULT_REPLY = (path: string) => {
  const body = { '/api/v1/tools/catalog': CATALOG, '/api/v1/tools/comparison': COMPARISON, '/api/v1/tools/inspection': INSPECTION, '/api/v1/tools/explanation': EXPLANATION }[path];
  return body ? { status: 200, body } : { status: 404, body: { error: { code: 'not_found', message: 'No such route' } } };
};

beforeEach(() => {
  seen = [];
  reply = DEFAULT_REPLY;
  setWorkbenchDeps({ env: { ADMIN_UI_URL: base }, token: () => TOKEN });
});
afterEach(() => setWorkbenchDeps());

const call = async (tool: { handler: (a: any, c?: any) => Promise<any> }, args: Record<string, unknown>) => tool.handler({ context: 'staging', ...args }, undefined);
const json = (result: any) => JSON.parse(result.content[0].text);
const allText = (result: any) => result.content.map((c: any) => c.text).join('\n');

describe('the four tools', () => {
  it('are named as in TA §9 and registered together', () => {
    expect(toolWorkbenchTools.map((t) => t.name)).toEqual(['tools.catalog', 'tools.compare', 'tools.inspect', 'tools.explain']);
    expect(Object.keys((toolsCatalogTool.inputSchema as any).shape).sort()).toEqual(['a', 'b', 'context', 'limit', 'namespace', 'offset', 'query', 'refresh', 'source', 'status']);
    expect(Object.keys((toolsCompareTool.inputSchema as any).shape).sort()).toEqual(['a', 'b', 'context', 'differencesOnly', 'limit', 'refresh']);
    expect(Object.keys((toolsInspectTool.inputSchema as any).shape).sort()).toEqual(['a', 'b', 'context', 'refresh', 'selection']);
    expect(Object.keys((toolsExplainTool.inputSchema as any).shape).sort()).toEqual(['context', 'endpoint', 'toolId']);
  });
});

describe('tools.catalog', () => {
  it('maps query, namespace, source, status, a, b one to one, adds env and passes paging and refresh', async () => {
    const result = await call(toolsCatalogTool, { query: 'tav', namespace: 'utility', source: 'mcp', status: 'active', a: 'root', b: 'consumer:llm-bot', limit: 5, offset: 10, refresh: true });
    expect(result.isError).toBeUndefined();
    const q = seen[0]!.query;
    expect(seen[0]!.path).toBe('/api/v1/tools/catalog');
    expect(Object.fromEntries(q)).toEqual({ env: 'staging', q: 'tav', ns: 'utility', source: 'mcp', status: 'active', a: 'root', b: 'consumer:llm-bot', limit: '5', offset: '10', refresh: '1' });
    const body = json(result);
    expect(body.records).toEqual(CATALOG.records);
    expect(body.shareUrl).toBe(`${base}/tools/catalog?env=staging&q=tav&ns=utility&source=mcp&status=active&a=root&b=consumer%3Allm-bot`);
  });

  it('sends the token only as a bearer header and never shows it', async () => {
    const result = await call(toolsCatalogTool, {});
    expect(seen[0]!.auth).toBe(`Bearer ${TOKEN}`);
    expect(allText(result)).not.toContain(TOKEN);
    reply = () => ({ status: 401, body: { error: { code: 'unauthenticated', message: 'The token is not valid' } } });
    expect(allText(await call(toolsCatalogTool, {}))).not.toContain(TOKEN);
  });

  it('fails clearly without a token, and sends nothing', async () => {
    setWorkbenchDeps({ env: { ADMIN_UI_URL: base }, token: () => undefined });
    const result = await call(toolsCatalogTool, {});
    expect(result.isError).toBe(true);
    expect(allText(result)).toMatch(/no_token: No API token: set BITBRAT_API_TOKEN/);
    expect(seen).toHaveLength(0);
  });
});

describe('tools.compare', () => {
  it('AC-12: with differencesOnly false and no cut, rows, summary and sides deep-equal the API answer', async () => {
    const body = json(await call(toolsCompareTool, { a: 'root', b: 'ns:utility', differencesOnly: false }));
    const { shareUrl, totalRows, returnedRows, truncated, ...rest } = body;
    expect(rest).toEqual(COMPARISON);
    expect({ totalRows, returnedRows, truncated }).toEqual({ totalRows: 5, returnedRows: 5, truncated: false });
    expect(shareUrl).toBe(`${base}/tools/compare?env=staging&a=root&b=ns%3Autility`);
  });

  it('leaves out same rows by default, keeps summary and sides unchanged, and says diff=1 in the link', async () => {
    const body = json(await call(toolsCompareTool, { a: 'root', b: 'ns:utility' }));
    expect(body.rows.map((r: any) => r.key)).toEqual(['tool:two', 'tool:three', 'tool:five']);
    expect(body.summary).toEqual(COMPARISON.summary);
    expect(body.sides).toEqual(COMPARISON.sides);
    expect(body.shareUrl).toBe(`${base}/tools/compare?env=staging&a=root&b=ns%3Autility&diff=1`);
    // The API is asked for every row: `diff` filters in the client only.
    expect(seen[0]!.query.has('diff')).toBe(false);
  });

  it('applies limit after differencesOnly and reports the cut', async () => {
    const body = json(await call(toolsCompareTool, { a: 'root', b: 'ns:utility', limit: 2 }));
    expect(body.rows.map((r: any) => r.key)).toEqual(['tool:two', 'tool:three']);
    expect({ totalRows: body.totalRows, returnedRows: body.returnedRows, truncated: body.truncated }).toEqual({ totalRows: 3, returnedRows: 2, truncated: true });
  });

  it('passes refresh to the API but never into the share link', async () => {
    const body = json(await call(toolsCompareTool, { a: 'root', b: 'ns:utility', refresh: true }));
    expect(seen[0]!.query.get('refresh')).toBe('1');
    expect(body.shareUrl).not.toContain('refresh');
  });

  it('returns an API error envelope as isError with its code and message', async () => {
    reply = () => ({ status: 409, body: { error: { code: 'environment_mismatch', message: 'This server serves the "staging" environment', details: { environment: 'staging' } } } });
    const result = await call(toolsCompareTool, { a: 'root', b: 'ns:utility' });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[1].text)).toEqual({ error: { code: 'environment_mismatch', message: 'This server serves the "staging" environment' } });
  });
});

describe('tools.inspect and tools.explain', () => {
  it('AC-12: tools.inspect returns the API inspection unchanged, with a link that opens it', async () => {
    const body = json(await call(toolsInspectTool, { selection: 'adv:ns:utility|a.b', a: 'root', b: 'ns:utility' }));
    const { shareUrl, ...rest } = body;
    expect(rest).toEqual(INSPECTION);
    expect(Object.fromEntries(seen[0]!.query)).toEqual({ env: 'staging', a: 'root', b: 'ns:utility', sel: 'adv:ns:utility|a.b' });
    expect(shareUrl).toBe(`${base}/tools/compare?env=staging&a=root&b=ns%3Autility&sel=adv%3Ans%3Autility%7Ca.b`);
  });

  it('opens an inspection without a comparison beside the catalog', async () => {
    expect(json(await call(toolsInspectTool, { selection: 'tool:grockle' })).shareUrl).toBe(`${base}/tools/catalog?env=staging&sel=tool%3Agrockle`);
  });

  it('tools.explain asks with tool and endpoint and returns the orchestrator answer unchanged', async () => {
    const body = json(await call(toolsExplainTool, { toolId: 'grockle', endpoint: 'ns:utility' }));
    expect(Object.fromEntries(seen[0]!.query)).toEqual({ env: 'staging', tool: 'grockle', endpoint: 'ns:utility' });
    const { shareUrl, ...rest } = body;
    expect(rest).toEqual(EXPLANATION);
    expect(shareUrl).toBe(`${base}/tools/catalog?env=staging&sel=tool%3Agrockle`);
  });

  it('uses the connection context over the argument', async () => {
    await toolsCatalogTool.handler({ context: 'staging' }, { name: 'prod' } as any);
    expect(seen[0]!.query.get('env')).toBe('prod');
  });

  it('reports an unreachable admin-ui as isError', async () => {
    setWorkbenchDeps({ env: { ADMIN_UI_URL: 'http://127.0.0.1:1' }, token: () => TOKEN });
    const result = await call(toolsExplainTool, { toolId: 'x', endpoint: 'root' });
    expect(result.isError).toBe(true);
    expect(allText(result)).toMatch(/unreachable: admin-ui could not be reached at http:\/\/127\.0\.0\.1:1/);
  });
});

describe('helpers', () => {
  it('trimRows', () => {
    const rows = [{ difference: 'same' }, { difference: 'only-a' }, { difference: 'same' }];
    expect(trimRows(rows, true, 10)).toEqual({ rows: [{ difference: 'only-a' }], totalRows: 1, returnedRows: 1, truncated: false });
    expect(trimRows(rows, false, 2)).toEqual({ rows: rows.slice(0, 2), totalRows: 3, returnedRows: 2, truncated: true });
    expect(DEFAULT_COMPARE_LIMIT).toBe(200);
  });

  it('inquiryQuery writes the inquiry order, leaves out empty and false values, and writes true as 1', () => {
    expect(inquiryQuery({ sel: 'tool:x', env: 'staging', diff: true, q: '', b: 'root', a: undefined })).toBe('env=staging&b=root&diff=1&sel=tool%3Ax');
    expect(inquiryQuery({ env: 'staging', diff: false })).toBe('env=staging');
    expect(shareUrlFor('http://h:1', 'catalog', { env: 'e' })).toBe('http://h:1/tools/catalog?env=e');
  });
});

describe('admin-ui URL resolution (TA §9 order)', () => {
  const d = (over: Partial<WorkbenchDeps>): WorkbenchDeps => ({
    env: {},
    rawContext: async () => undefined,
    discoverPort: async () => null,
    fetch: (() => { throw new Error('no fetch'); }) as any,
    token: () => undefined,
    ...over,
  });
  const staging = { deployment: { type: 'docker-compose', docker: { host: 'ssh://root@staging.bitbrat.lan' } }, runtime: { adminUi: { url: 'http://configured:3027/' } } };

  it('1. ADMIN_UI_URL wins over everything', async () => {
    const discoverPort = jest.fn(async () => '3028');
    await expect(resolveAdminUiUrl('staging', d({ env: { ADMIN_UI_URL: 'http://env:1/' }, rawContext: async () => staging, discoverPort }))).resolves.toBe('http://env:1');
    expect(discoverPort).not.toHaveBeenCalled();
  });

  it('2. then the context runtime.adminUi.url', async () => {
    const discoverPort = jest.fn(async () => '3028');
    await expect(resolveAdminUiUrl('staging', d({ rawContext: async () => staging, discoverPort }))).resolves.toBe('http://configured:3027');
    expect(discoverPort).not.toHaveBeenCalled();
  });

  it('3. then the admin-ui compose service port on the context Docker host', async () => {
    const discoverPort = jest.fn(async () => '3028');
    const raw = { ...staging, runtime: {} };
    await expect(resolveAdminUiUrl('staging', d({ rawContext: async () => raw, discoverPort }))).resolves.toBe('http://staging.bitbrat.lan:3028');
    expect(discoverPort).toHaveBeenCalledWith('ssh://root@staging.bitbrat.lan', 'admin-ui');
    const local = { deployment: { type: 'docker-compose', docker: { host: 'unix:///var/run/docker.sock' } }, runtime: {} };
    await expect(resolveAdminUiUrl('local', d({ rawContext: async () => local, discoverPort }))).resolves.toBe('http://localhost:3028');
  });

  it('4. otherwise an error naming ADMIN_UI_URL (also for an unknown context or a resolver failure)', async () => {
    await expect(resolveAdminUiUrl('nowhere', d({}))).rejects.toThrow(/admin-ui URL not found for context "nowhere": set ADMIN_UI_URL/);
    await expect(resolveAdminUiUrl('x', d({ rawContext: async () => { throw new Error('bad yaml'); } }))).rejects.toThrow(/ADMIN_UI_URL/);
    // A Docker host is only used for a docker-compose deployment.
    const cloud = { deployment: { type: 'cloud-run', docker: { host: 'ssh://root@elsewhere' } }, runtime: {} };
    const discoverPort = jest.fn(async () => '1');
    await expect(resolveAdminUiUrl('prod', d({ rawContext: async () => cloud, discoverPort }))).rejects.toThrow(/ADMIN_UI_URL/);
    expect(discoverPort).not.toHaveBeenCalled();
  });

  it('resolves through the real execution contexts of architecture.yaml for staging (no adminUi.url configured)', async () => {
    const discoverPort = jest.fn(async () => '3027');
    setWorkbenchDeps({ env: {}, discoverPort });
    await expect(resolveAdminUiUrl('staging')).resolves.toBe('http://staging.bitbrat.lan:3027');
    expect(discoverPort).toHaveBeenCalledWith('ssh://root@staging.bitbrat.lan', 'admin-ui');
  });
});

describe('shared pieces changed for the tools', () => {
  it('resolveImportToken is still exported and is resolveApiToken', () => {
    expect(resolveImportToken).toBe(resolveApiToken);
    expect(resolveApiToken({ env: { BITBRAT_API_TOKEN: 'a', DEV_MCP_AUTH_TOKEN: 'b' } })).toEqual({ token: 'a', source: 'BITBRAT_API_TOKEN' });
    expect(resolveApiToken({ env: { DEV_MCP_AUTH_TOKEN: 'b' } })).toEqual({ token: 'b', source: 'DEV_MCP_AUTH_TOKEN' });
  });

  it('docker ps filters by the compose service, api-gateway by default', () => {
    expect(buildDockerPsCommand('unix:///var/run/docker.sock', false)).toBe("docker ps --filter 'label=com.docker.compose.service=api-gateway' --format '{{.Ports}}'");
    expect(buildDockerPsCommand('ssh://root@h', true, 'admin-ui')).toBe(`ssh root@h "docker ps --filter 'label=com.docker.compose.service=admin-ui' --format '{{.Ports}}'"`);
    expect(parsePortFromDockerPs('0.0.0.0:3028->3000/tcp, [::]:3028->3000/tcp')).toBe('3028');
    expect(parsePortFromDockerPs('')).toBeNull();
  });

  it('the execution context schema takes an optional runtime.adminUi.url and checks it is a URL', () => {
    const persistence = { driver: 'postgres', autoDiscover: true };
    expect(RuntimeConfigSchema.safeParse({ persistence }).success).toBe(true);
    expect(RuntimeConfigSchema.safeParse({ persistence, adminUi: { url: 'http://staging.bitbrat.lan:3027' } }).success).toBe(true);
    expect(RuntimeConfigSchema.safeParse({ persistence, adminUi: { url: 'not a url' } }).success).toBe(false);
  });
});
