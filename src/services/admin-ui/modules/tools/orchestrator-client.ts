/**
 * Client for tool-orchestrator (Sprint 75, technical-architecture.md 4.4 and 6.5).
 *
 *  - `callTool(name, args, who)`: calls an own tool by bare name on root `/mcp` and parses the JSON text result.
 *  - `withEndpoint(endpoint, fn)`: opens one MCP session to root or a namespace endpoint, runs `fn`, closes it.
 *
 * Every failure is thrown as an {@link OrchestratorError} with a code and a fixed message: SDK messages carry
 * host names and ports, and the message is shown in the UI. The raw error is only available as `cause` for logs.
 * No caller text other than a validated endpoint reference reaches a URL.
 */
import { randomUUID } from 'crypto';
import {
  Client,
  ProtocolError,
  ProtocolErrorCode,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { namespaceEndpointUrl } from '../../../../common/mcp/namespace-endpoints';
import { type EndpointRef } from '../../../../common/tool-discovery/references';

export type OrchestratorErrorCode = 'timeout' | 'unauthorized' | 'unreachable' | 'http' | 'protocol' | 'tool_error';

export class OrchestratorError extends Error {
  constructor(
    readonly code: OrchestratorErrorCode,
    message: string,
    /** The server answered JSON-RPC `-32601` (method not found). */
    readonly methodNotFound = false,
    readonly status?: number,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'OrchestratorError';
  }
}

/**
 * The text of an `isError` tool result, for classification only (for example "Tool not found: x"). It is never
 * returned to a browser: the error's own message is fixed text.
 */
export function toolErrorText(err: unknown): string | undefined {
  return err instanceof OrchestratorError && err.code === 'tool_error' && typeof err.cause === 'string' ? err.cause : undefined;
}

/** A tool as listed by `tools/list`; only what the workbench reads. */
export interface ListedTool {
  name: string;
  description?: string;
  _meta?: unknown;
}

export interface ToolsPage {
  tools: ListedTool[];
  nextCursor?: string;
}

export interface EndpointConnection {
  /** One `tools/list` page; pass the previous page's `nextCursor` for the next. */
  listToolsPage(cursor?: string): Promise<ToolsPage>;
}

/** Per-call timeout when none is configured (TA 6.5). */
export const DEFAULT_CALL_TIMEOUT_MS = 10_000;

export interface OrchestratorClientConfig {
  /** `TOOL_ORCHESTRATOR_URL`, in any form `orchestratorBase` accepts. */
  baseUrl: string;
  /** `MCP_AUTH_TOKEN`. */
  mcpToken: string;
  /** Bound for one whole session (connect included). Default {@link DEFAULT_CALL_TIMEOUT_MS}. */
  timeoutMs?: number;
}

const MESSAGES: Record<OrchestratorErrorCode, (timeoutMs: number, status?: number) => string> = {
  timeout: (ms) => `The endpoint did not answer within ${ms} ms`,
  unauthorized: (_ms, status) => `The endpoint rejected the credential${status ? ` (HTTP ${status})` : ''}`,
  unreachable: () => 'The endpoint could not be reached',
  http: (_ms, status) => `The endpoint answered HTTP ${status ?? 'error'}`,
  protocol: () => 'The endpoint reply was not a valid MCP response',
  tool_error: () => 'The tool reported an error',
};

/** Turns whatever the SDK or the network threw into an OrchestratorError. */
export function classifyError(err: unknown, timedOut: boolean, timeoutMs: number): OrchestratorError {
  if (err instanceof OrchestratorError) return err;
  const make = (code: OrchestratorErrorCode, status?: number, methodNotFound = false) =>
    new OrchestratorError(code, MESSAGES[code](timeoutMs, status), methodNotFound, status, err);

  if (timedOut) return make('timeout');
  if (err instanceof ProtocolError) {
    if (err.code === ProtocolErrorCode.MethodNotFound) return make('protocol', undefined, true);
    return make('protocol');
  }
  if (err instanceof SdkHttpError) {
    const status = err.status;
    if (status === 401 || status === 403) return make('unauthorized', status);
    return make('http', status);
  }
  if (err instanceof SdkError) {
    switch (err.code) {
      case SdkErrorCode.RequestTimeout:
        return make('timeout');
      case SdkErrorCode.ClientHttpAuthentication:
      case SdkErrorCode.ClientHttpForbidden:
        return make('unauthorized');
      case SdkErrorCode.ConnectionClosed:
      case SdkErrorCode.SendFailed:
      case SdkErrorCode.NotConnected:
      case SdkErrorCode.EraNegotiationFailed:
        return make('unreachable');
      default:
        return make('protocol');
    }
  }
  // fetch() failures (ECONNREFUSED, ENOTFOUND, reset) arrive as TypeError('fetch failed') or errors with a network code.
  const name = (err as { name?: string })?.name;
  const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  if (name === 'AbortError' || name === 'TimeoutError') return make('timeout');
  if (err instanceof TypeError || (typeof code === 'string' && /^E[A-Z]+$|^UND_ERR/.test(code))) return make('unreachable');
  return make('protocol');
}

export class OrchestratorClient {
  constructor(private readonly config: OrchestratorClientConfig) {}

  get timeoutMs(): number {
    return this.config.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  }

  /** URL of an endpoint. Only a validated endpoint reference can reach it. */
  endpointUrl(endpoint: EndpointRef): string {
    return namespaceEndpointUrl(this.config.baseUrl, endpoint.kind === 'namespace' ? endpoint.path : undefined);
  }

  /**
   * Calls an own tool of tool-orchestrator by bare name and returns its parsed JSON text.
   * Retries once, on connection errors only.
   */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    who: { uid: string; correlationId?: string },
  ): Promise<unknown> {
    const headers = {
      'x-user-id': `admin-ui:${who.uid}`,
      'x-correlation-id': who.correlationId ?? randomUUID(),
    };
    const attempt = () =>
      this.withEndpoint({ kind: 'root' }, async (_conn, client) => {
        const result = await client.callTool({ name, arguments: args }, { timeout: this.timeoutMs });
        const text = (result.content as Array<{ type: string; text?: string }> | undefined)?.find((c) => c.type === 'text')?.text;
        if (result.isError) throw new OrchestratorError('tool_error', MESSAGES.tool_error(this.timeoutMs), false, undefined, text);
        if (text === undefined) throw new OrchestratorError('protocol', MESSAGES.protocol(this.timeoutMs));
        try {
          return JSON.parse(text) as unknown;
        } catch (err) {
          throw new OrchestratorError('protocol', MESSAGES.protocol(this.timeoutMs), false, undefined, err);
        }
      }, headers);
    try {
      return await attempt();
    } catch (err) {
      if (err instanceof OrchestratorError && err.code === 'unreachable') return attempt();
      throw err;
    }
  }

  /**
   * Opens one MCP session to the endpoint, runs `fn`, and always closes the session. The whole thing, connect
   * included, is bounded by the configured timeout.
   */
  async withEndpoint<T>(
    endpoint: EndpointRef,
    fn: (connection: EndpointConnection, client: Client) => Promise<T>,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    const { mcpToken } = this.config;
    const timeoutMs = this.timeoutMs;
    const deadline = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; deadline.abort(); }, timeoutMs);

    const headers: Record<string, string> = { ...extraHeaders };
    if (mcpToken) headers.Authorization = `Bearer ${mcpToken}`;
    const transport = new StreamableHTTPClientTransport(new URL(this.endpointUrl(endpoint)), {
      requestInit: { headers },
      // Every request of this session ends at the deadline, so a stalled endpoint cannot hold the capture open.
      fetch: (url, init) => fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal }),
    });
    const client = new Client({ name: 'bitbrat-admin-ui', version: '1.0.0' }, { capabilities: {} });

    const connection: EndpointConnection = {
      listToolsPage: async (cursor) => {
        // The per-page request, not listTools(): listTools() without a cursor aggregates every page inside the SDK,
        // which would hide a failure after the first page, and caches the result.
        const page = await client.request(
          { method: 'tools/list', params: cursor === undefined ? {} : { cursor } },
          { timeout: timeoutMs },
        );
        return { tools: page.tools as ListedTool[], ...(page.nextCursor !== undefined && { nextCursor: page.nextCursor }) };
      },
    };

    try {
      const run = (async () => {
        await client.connect(transport, { timeout: timeoutMs });
        return fn(connection, client);
      })();
      // The deadline also settles the call if the SDK ignores the abort (for example during connection negotiation).
      const expired = new Promise<never>((_, reject) => deadline.signal.addEventListener('abort', () => reject(new Error('deadline')), { once: true }));
      run.catch(() => undefined); // the race below reports the outcome; do not leave a second, unhandled rejection
      return await Promise.race([run, expired]);
    } catch (err) {
      throw classifyError(err, timedOut, timeoutMs);
    } finally {
      clearTimeout(timer);
      deadline.abort(); // ends anything still in flight
      await client.close().catch(() => undefined);
    }
  }
}
