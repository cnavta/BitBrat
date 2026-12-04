/**
 * Fixture external MCP server (Sprint 72, BL-005).
 *
 * A standalone, non-Bit MCP server that stands in for a third-party server in Jest integration tests
 * and in the staging end-to-end validation of external MCP import. It has NO dependencies beyond Node
 * built-ins, so the compiled file (dist/tools/fixtures/external-mcp-server/server.js) runs with plain
 * `node` in any Node container.
 *
 * Protocol: MCP over Streamable HTTP, stateless, JSON responses (no SSE stream, no session id).
 *   POST <path>  JSON-RPC request -> JSON response; notifications -> 202
 *   GET  <path>  405 (no server-to-client stream; MCP clients handle this)
 *   GET  /healthz -> 200
 * Methods: initialize, ping, tools/list, tools/call. Unknown methods -> JSON-RPC -32601.
 *
 * Tools: echo(text), add(a, b), fail() (always an MCP error result); with `invalidTool` also
 * `invalid_schema` (root type 'array', for D6 tests); with `extraTools: n` also tool_1..tool_n.
 *
 * Options: bearer `token` (missing or wrong -> 401); `redirectTo` answers EVERY request with a 307 to
 * that location (for the D3 no-redirect test). One log line per tools/call with the tool name and the
 * received argument KEYS (never values): the Sprint 71 LEARN-001 argument evidence.
 *
 * Run (staging): node server.js   env FIXTURE_PORT (8080), FIXTURE_HOST (0.0.0.0), FIXTURE_PATH (/mcp),
 *   FIXTURE_TOKEN, FIXTURE_REDIRECT_TO, FIXTURE_INVALID_TOOL=true, FIXTURE_EXTRA_TOOLS=<n>, FIXTURE_NAME.
 */

import * as http from 'http';
import type { AddressInfo } from 'net';

export interface FixtureOptions {
  /** 0 picks a free port (tests). */
  port?: number;
  host?: string;
  path?: string;
  /** When set, requests must carry `Authorization: Bearer <token>`. */
  token?: string;
  /** When set, every request is answered with 307 Location: <redirectTo>. */
  redirectTo?: string;
  /** Adds the `invalid_schema` tool. */
  invalidTool?: boolean;
  /** Adds tool_1..tool_n (for tool-count caps). */
  extraTools?: number;
  /** serverInfo.name. */
  name?: string;
  /** Receives one JSON line per event; default stdout. */
  log?: (line: string) => void;
}

export interface FixtureCall {
  tool: string;
  argKeys: string[];
}

export interface FixtureServer {
  /** e.g. http://127.0.0.1:54321/mcp */
  url: string;
  port: number;
  /** tools/call log (tool name and argument keys), in order. */
  calls: FixtureCall[];
  /** Number of HTTP requests received (any path). */
  requestCount(): number;
  close(): Promise<void>;
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>) => { text: string; isError?: boolean };
}

function buildTools(opts: FixtureOptions): ToolDef[] {
  const tools: ToolDef[] = [
    {
      name: 'echo',
      description: 'Returns the given text unchanged.',
      inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'Text to echo' } }, required: ['text'] },
      run: (args) => ({ text: String(args.text ?? '') }),
    },
    {
      name: 'add',
      description: 'Adds two numbers.',
      inputSchema: {
        type: 'object',
        properties: { a: { type: 'number' }, b: { type: 'number' } },
        required: ['a', 'b'],
      },
      run: (args) => {
        const a = Number(args.a);
        const b = Number(args.b);
        if (!Number.isFinite(a) || !Number.isFinite(b)) return { text: 'a and b must be numbers', isError: true };
        return { text: String(a + b) };
      },
    },
    {
      name: 'fail',
      description: 'Always fails (returns an MCP error result).',
      inputSchema: { type: 'object', properties: {} },
      run: () => ({ text: 'fixture failure', isError: true }),
    },
  ];
  if (opts.invalidTool) {
    tools.push({
      name: 'invalid_schema',
      description: 'Has an input schema that is not an object schema.',
      inputSchema: { type: 'array', items: { type: 'string' } },
      run: () => ({ text: 'should never be imported' }),
    });
  }
  for (let i = 1; i <= (opts.extraTools ?? 0); i++) {
    tools.push({
      name: `tool_${i}`,
      description: `Extra fixture tool ${i}.`,
      inputSchema: { type: 'object', properties: {} },
      run: () => ({ text: `tool_${i}` }),
    });
  }
  return tools;
}

type JsonRpcId = string | number | null;

function rpcResult(id: JsonRpcId, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function send(res: http.ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
  if (body === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers });
  res.end(text);
}

const MAX_BODY_BYTES = 1024 * 1024;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Starts the fixture. Resolves once it is listening. */
export async function startFixtureServer(opts: FixtureOptions = {}): Promise<FixtureServer> {
  const path = opts.path ?? '/mcp';
  const host = opts.host ?? '127.0.0.1';
  const name = opts.name ?? 'bitbrat-external-mcp-fixture';
  const log = opts.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const tools = buildTools(opts);
  const calls: FixtureCall[] = [];
  let requests = 0;

  const handleRpc = (msg: any): object | null => {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return rpcError(msg?.id ?? null, -32600, 'Invalid Request');
    }
    const isNotification = msg.id === undefined;
    if (isNotification) return null;
    const id: JsonRpcId = msg.id;
    switch (msg.method) {
      case 'initialize': {
        const requested = msg.params?.protocolVersion;
        return rpcResult(id, {
          protocolVersion: typeof requested === 'string' ? requested : '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name, version: '1.0.0' },
        });
      }
      case 'ping':
        return rpcResult(id, {});
      case 'tools/list':
        return rpcResult(id, { tools: tools.map(({ name: n, description, inputSchema }) => ({ name: n, description, inputSchema })) });
      case 'tools/call': {
        const toolName = msg.params?.name;
        const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
        const tool = tools.find((t) => t.name === toolName);
        if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(toolName)}`);
        const call = { tool: tool.name, argKeys: Object.keys(args).filter((k) => k !== '_meta').sort() };
        calls.push(call);
        log(JSON.stringify({ msg: 'fixture.tools_call', ...call }));
        const out = tool.run(args);
        return rpcResult(id, { content: [{ type: 'text', text: out.text }], ...(out.isError && { isError: true }) });
      }
      default:
        return rpcError(id, -32601, `Method not found: ${msg.method}`);
    }
  };

  const server = http.createServer(async (req, res) => {
    requests++;
    try {
      if (opts.redirectTo) {
        send(res, 307, undefined, { Location: opts.redirectTo });
        return;
      }
      const reqPath = (req.url ?? '/').split('?')[0];
      if (req.method === 'GET' && reqPath === '/healthz') {
        send(res, 200, 'ok');
        return;
      }
      if (reqPath !== path) {
        send(res, 404, 'not found');
        return;
      }
      if (opts.token && req.headers.authorization !== `Bearer ${opts.token}`) {
        log(JSON.stringify({ msg: 'fixture.unauthorized', method: req.method }));
        send(res, 401, rpcError(null, -32001, 'Unauthorized'), { 'WWW-Authenticate': 'Bearer' });
        return;
      }
      if (req.method === 'DELETE') {
        send(res, 200, undefined);
        return;
      }
      if (req.method !== 'POST') {
        send(res, 405, rpcError(null, -32000, 'Method not allowed'), { Allow: 'POST' });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readBody(req));
      } catch {
        send(res, 400, rpcError(null, -32700, 'Parse error'));
        return;
      }
      if (Array.isArray(parsed)) {
        const responses = parsed.map(handleRpc).filter((r): r is object => r !== null);
        if (responses.length === 0) send(res, 202, undefined);
        else send(res, 200, responses);
        return;
      }
      const response = handleRpc(parsed);
      if (response === null) send(res, 202, undefined);
      else send(res, 200, response);
    } catch (err) {
      if (!res.headersSent) send(res, 500, rpcError(null, -32603, err instanceof Error ? err.message : 'Internal error'));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  const urlHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  log(JSON.stringify({ msg: 'fixture.listening', name, port, path, auth: !!opts.token, redirect: !!opts.redirectTo, tools: tools.map((t) => t.name) }));

  return {
    url: `http://${urlHost}:${port}${path}`,
    port,
    calls,
    requestCount: () => requests,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/** Options from FIXTURE_* environment variables (staging container). */
export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): FixtureOptions {
  const extra = Number(env.FIXTURE_EXTRA_TOOLS ?? 0);
  return {
    port: env.FIXTURE_PORT ? Number(env.FIXTURE_PORT) : 8080,
    host: env.FIXTURE_HOST || '0.0.0.0',
    path: env.FIXTURE_PATH || '/mcp',
    ...(env.FIXTURE_TOKEN && { token: env.FIXTURE_TOKEN }),
    ...(env.FIXTURE_REDIRECT_TO && { redirectTo: env.FIXTURE_REDIRECT_TO }),
    invalidTool: env.FIXTURE_INVALID_TOOL === 'true',
    extraTools: Number.isInteger(extra) && extra > 0 ? extra : 0,
    ...(env.FIXTURE_NAME && { name: env.FIXTURE_NAME }),
  };
}

if (require.main === module) {
  startFixtureServer(optionsFromEnv()).then((fixture) => {
    const stop = () => { void fixture.close().then(() => process.exit(0)); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  }).catch((err) => {
    process.stderr.write(`${JSON.stringify({ msg: 'fixture.start_failed', error: err instanceof Error ? err.message : String(err) })}\n`);
    process.exit(1);
  });
}
