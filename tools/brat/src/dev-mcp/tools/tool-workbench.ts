/**
 * Dev MCP tools `tools.catalog`, `tools.compare`, `tools.inspect`, `tools.explain` (Sprint 75, BL-026; TA §9).
 *
 * The agent side of the tool workbench: each tool asks admin-ui's HTTP API the same question the web application
 * asks, with the same parameters (TA §4.8: `query` is `q`, `namespace` is `ns`, `selection` is `sel`) plus
 * `env=<context name>`, and returns the API's answer with a `shareUrl`, the browser address of the same inquiry.
 * The tools never match or classify anything; the only processing is `differencesOnly` and `limit` on the rows of
 * `tools.compare`, reported as `totalRows`, `returnedRows` and `truncated` beside the unchanged `summary` and `sides`.
 *
 * Token: `resolveApiToken` (BITBRAT_API_TOKEN, .bitbrat.json, DEV_MCP_AUTH_TOKEN, BITBRAT_AUTH_TOKEN), sent as
 * `Authorization: Bearer`, never printed. It needs `tool:inspect` in its own `api_tokens.permissions`.
 * Logs go to stderr only: stdout carries the dev MCP stdio protocol.
 */

import { z } from 'zod';
import { INQUIRY_URL_KEYS } from '../../../../../src/types/tool-workbench';
import { resolveApiToken } from '../../business/mcp-import-request';
import { ContextResolver } from '../../context/context-resolver';
import { discoverServicePort, extractHostFromSSH } from '../../context/gateway-discovery';
import { ToolDefinition } from '../types.js';
import { findRepoRoot } from './messaging.js';

/** How the tools find admin-ui and talk to it; every part can be replaced in tests. */
export interface WorkbenchDeps {
  env: Record<string, string | undefined>;
  /** `executionContexts.<name>` as written, or undefined for an unknown context. */
  rawContext(name: string): Promise<{ deployment?: { type?: string; docker?: { host?: string } }; runtime?: { adminUi?: { url?: string } } } | undefined>;
  discoverPort(dockerHost: string, composeService: string): Promise<string | null>;
  fetch: typeof fetch;
  token(): string | undefined;
}

const defaultDeps = (): WorkbenchDeps => ({
  env: process.env,
  rawContext: (name) => new ContextResolver(findRepoRoot()).getRawContext(name) as ReturnType<WorkbenchDeps['rawContext']>,
  discoverPort: discoverServicePort,
  fetch: (...args) => fetch(...args),
  token: () => resolveApiToken({ rootDir: findRepoRoot() }).token,
});

let deps: WorkbenchDeps = defaultDeps();

/** Test seam: replace parts of the dependencies, or with no argument restore the defaults. */
export function setWorkbenchDeps(override?: Partial<WorkbenchDeps>): void {
  deps = override ? { ...defaultDeps(), ...override } : defaultDeps();
}

const stripSlash = (url: string): string => url.replace(/\/+$/, '');

/**
 * admin-ui's base URL for a context, first match wins (TA §9): ADMIN_UI_URL; the context's `runtime.adminUi.url`;
 * the published port of the `admin-ui` compose service on the context's Docker host; otherwise an error naming
 * ADMIN_UI_URL.
 */
export async function resolveAdminUiUrl(contextName: string, d: WorkbenchDeps = deps): Promise<string> {
  const fromEnv = d.env.ADMIN_UI_URL?.trim();
  if (fromEnv) return stripSlash(fromEnv);

  let raw: Awaited<ReturnType<WorkbenchDeps['rawContext']>>;
  try {
    raw = await d.rawContext(contextName);
  } catch {
    raw = undefined;
  }
  const configured = raw?.runtime?.adminUi?.url?.trim();
  if (configured) return stripSlash(configured);

  const dockerHost = raw?.deployment?.type === 'docker-compose' ? raw.deployment.docker?.host : undefined;
  if (dockerHost) {
    const port = await d.discoverPort(dockerHost, 'admin-ui');
    if (port) {
      const host = dockerHost.includes('ssh://') ? extractHostFromSSH(dockerHost) : 'localhost';
      return `http://${host}:${port}`;
    }
  }
  throw new Error(
    `admin-ui URL not found for context "${contextName}": set ADMIN_UI_URL, or runtime.adminUi.url in the execution context, ` +
      'or deploy admin-ui so its port can be discovered.',
  );
}

type InquiryValues = Partial<Record<(typeof INQUIRY_URL_KEYS)[number], string | boolean | undefined>>;

/** A query string in the inquiry's own order (`env` first), as the web application writes it. */
export function inquiryQuery(values: InquiryValues, extra: Record<string, string | number | undefined> = {}): string {
  const params = new URLSearchParams();
  for (const key of INQUIRY_URL_KEYS) {
    const value = values[key];
    if (value === undefined || value === false || value === '') continue;
    params.set(key, value === true ? '1' : value);
  }
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) params.set(key, String(value));
  return params.toString();
}

/** The browser address of an inquiry: never carries `refresh`. */
export function shareUrlFor(base: string, page: 'catalog' | 'compare', values: InquiryValues): string {
  return `${base}/tools/${page}?${inquiryQuery(values)}`;
}

class ApiCallError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** One GET to admin-ui with the bearer token; an error envelope becomes an ApiCallError with its code and message. */
async function apiGet(base: string, path: string, query: string): Promise<unknown> {
  const token = deps.token();
  if (!token) {
    throw new ApiCallError('no_token', 'No API token: set BITBRAT_API_TOKEN (or .bitbrat.json apiToken) to a token with tool:inspect.');
  }
  let res: Response;
  try {
    res = await deps.fetch(`${base}${path}?${query}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } });
  } catch (err) {
    throw new ApiCallError('unreachable', `admin-ui could not be reached at ${base}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const text = await res.text();
  let body: unknown;
  try {
    body = text === '' ? undefined : JSON.parse(text);
  } catch {
    throw new ApiCallError('invalid_response', `admin-ui answered ${res.status} with a body that is not JSON`);
  }
  if (!res.ok) {
    const error = (body as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
    if (error && typeof error.code === 'string' && typeof error.message === 'string') throw new ApiCallError(error.code, error.message);
    throw new ApiCallError('http', `admin-ui answered ${res.status}`);
  }
  return body;
}

const contextArg = z.string().optional().describe('Execution context (local, staging, prod). Defaults to the server startup context.');
const configArg = (side: string) => z.string().optional().describe(`Configuration ${side}: root, consumer:llm-bot, or ns:<path>[,<path>...]`);

type Handler = ToolDefinition['handler'];

/** Runs one tool: resolves the context and admin-ui, calls `run`, and turns failures into `isError` results. */
function workbenchHandler<A extends { context?: string }>(name: string, run: (args: A, ctx: { context: string; base: string }) => Promise<unknown>): Handler {
  return async (args, connection) => {
    const context = (connection as { name?: string } | undefined)?.name || (args as A).context || 'local';
    try {
      const base = await resolveAdminUiUrl(context);
      const result = await run(args as A, { context, base });
      return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
    } catch (err) {
      const code = err instanceof ApiCallError ? err.code : 'failed';
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [
          { type: 'text' as const, text: `${name} failed: ${code}: ${message}` },
          { type: 'text' as const, text: JSON.stringify({ error: { code, message } }, null, 2) },
        ],
        isError: true,
      };
    }
  };
}

const catalogSchema = z.object({
  context: contextArg,
  query: z.string().optional().describe('Fragment of a registry ID, canonical name or description (q)'),
  namespace: z.string().optional().describe('Namespace path filter (ns)'),
  source: z.string().optional().describe('Registry source: mcp, internal, composition, ...'),
  status: z.string().optional().describe('Registry status, e.g. active'),
  a: configArg('A (lists observed names for query)'),
  b: configArg('B (lists observed names for query)'),
  limit: z.coerce.number().int().positive().optional().describe('Rows per page (the server caps it)'),
  offset: z.coerce.number().int().nonnegative().optional().describe('Rows to skip'),
  refresh: z.coerce.boolean().optional().describe('Bypass the server caches for this request'),
});

export const toolsCatalogTool: ToolDefinition = {
  name: 'tools.catalog',
  description: 'Search the tool registry as admin-ui shows it (registry ID, canonical name, source, status, namespaces). Needs tool:inspect.',
  inputSchema: catalogSchema,
  handler: workbenchHandler<z.infer<typeof catalogSchema>>('tools.catalog', async (args, { context, base }) => {
    const values: InquiryValues = { env: context, q: args.query, ns: args.namespace, source: args.source, status: args.status, a: args.a, b: args.b };
    const body = (await apiGet(base, '/api/v1/tools/catalog', inquiryQuery(values, { limit: args.limit, offset: args.offset, refresh: args.refresh ? '1' : undefined }))) as Record<string, unknown>;
    return { ...body, shareUrl: shareUrlFor(base, 'catalog', values) };
  }),
};

export const DEFAULT_COMPARE_LIMIT = 200;

const compareSchema = z.object({
  context: contextArg,
  a: z.string().describe('Configuration A: root, consumer:llm-bot, or ns:<path>[,<path>...]'),
  b: z.string().describe('Configuration B: root, consumer:llm-bot, or ns:<path>[,<path>...]'),
  differencesOnly: z.coerce.boolean().optional().describe('Leave out rows that are the same on both sides (default true)'),
  limit: z.coerce.number().int().positive().optional().describe(`Most rows to return (default ${DEFAULT_COMPARE_LIMIT})`),
  refresh: z.coerce.boolean().optional().describe('Bypass the server caches for this request'),
});

/**
 * The only processing a tool does (TA §9): rows that are the same are left out when asked, then at most `limit`
 * are returned. `totalRows` counts the rows after `differencesOnly`, so `truncated` says whether `limit` cut any.
 */
export function trimRows<R extends { difference: string }>(rows: R[], differencesOnly: boolean, limit: number): { rows: R[]; totalRows: number; returnedRows: number; truncated: boolean } {
  const kept = differencesOnly ? rows.filter((r) => r.difference !== 'same') : rows;
  const returned = kept.slice(0, limit);
  return { rows: returned, totalRows: kept.length, returnedRows: returned.length, truncated: returned.length < kept.length };
}

export const toolsCompareTool: ToolDefinition = {
  name: 'tools.compare',
  description:
    'Compare the tools two configurations advertise (root, consumer:llm-bot as deployed, or namespaces), as admin-ui does: ' +
    'one row per identity with same / different spelling / only on one side / indeterminate. Needs tool:inspect.',
  inputSchema: compareSchema,
  handler: workbenchHandler<z.infer<typeof compareSchema>>('tools.compare', async (args, { context, base }) => {
    const differencesOnly = args.differencesOnly ?? true;
    const values: InquiryValues = { env: context, a: args.a, b: args.b, diff: differencesOnly };
    const body = (await apiGet(base, '/api/v1/tools/comparison', inquiryQuery({ env: context, a: args.a, b: args.b }, { refresh: args.refresh ? '1' : undefined }))) as {
      rows: Array<{ difference: string }>;
    } & Record<string, unknown>;
    const { rows, ...rest } = body;
    return { ...rest, ...trimRows(rows, differencesOnly, args.limit ?? DEFAULT_COMPARE_LIMIT), shareUrl: shareUrlFor(base, 'compare', values) };
  }),
};

const inspectSchema = z.object({
  context: contextArg,
  selection: z.string().describe('tool:<registry id> or adv:<endpoint>|<advertised name> (sel)'),
  a: configArg('A (for advertisement context)'),
  b: configArg('B (for advertisement context)'),
  refresh: z.coerce.boolean().optional().describe('Bypass the server caches for this request'),
});

export const toolsInspectTool: ToolDefinition = {
  name: 'tools.inspect',
  description:
    'Inspect one tool or advertised name as admin-ui does: registry record, advertised names by endpoint, schemas, recorded ' +
    'access requirements, provenance and (for a composition) its declared steps. Needs tool:inspect.',
  inputSchema: inspectSchema,
  handler: workbenchHandler<z.infer<typeof inspectSchema>>('tools.inspect', async (args, { context, base }) => {
    const values: InquiryValues = { env: context, a: args.a, b: args.b, sel: args.selection };
    const body = (await apiGet(base, '/api/v1/tools/inspection', inquiryQuery(values, { refresh: args.refresh ? '1' : undefined }))) as Record<string, unknown>;
    // The inspector opens beside the comparison when one is active, otherwise beside the catalog.
    return { ...body, shareUrl: shareUrlFor(base, args.a !== undefined && args.b !== undefined ? 'compare' : 'catalog', values) };
  }),
};

const explainSchema = z.object({
  context: contextArg,
  toolId: z.string().describe('Registry ID of the tool'),
  endpoint: z.string().describe('root or ns:<namespace path>'),
});

export const toolsExplainTool: ToolDefinition = {
  name: 'tools.explain',
  description:
    "Ask tool-orchestrator, through admin-ui, why a tool is or is not advertised by one endpoint. The answer is tool-orchestrator's own; " +
    'when it cannot be read the outcome is "unknown". Needs tool:inspect.',
  inputSchema: explainSchema,
  handler: workbenchHandler<z.infer<typeof explainSchema>>('tools.explain', async (args, { context, base }) => {
    const query = new URLSearchParams({ env: context, tool: args.toolId, endpoint: args.endpoint }).toString();
    const body = (await apiGet(base, '/api/v1/tools/explanation', query)) as Record<string, unknown>;
    return { ...body, shareUrl: shareUrlFor(base, 'catalog', { env: context, sel: `tool:${args.toolId}` }) };
  }),
};

export const toolWorkbenchTools: ToolDefinition[] = [toolsCatalogTool, toolsCompareTool, toolsInspectTool, toolsExplainTool];
