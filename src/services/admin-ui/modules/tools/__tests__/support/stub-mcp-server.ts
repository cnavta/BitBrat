/**
 * A scriptable MCP endpoint for the tool-workbench tests: just enough Streamable HTTP + JSON-RPC for the SDK
 * client to initialize, list tools and call a tool. It records every request so tests can count captures,
 * read headers and see which sessions were closed.
 */
import http from 'http';
import type { AddressInfo } from 'net';

export interface StubRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  rpc?: { method?: string; params?: Record<string, unknown>; id?: number | string };
}

export type StubReply =
  | { result: unknown }
  | { error: { code: number; message: string } }
  | { status: number; body?: string }
  /** Never answer: the request stays open until the client gives up. */
  | { stall: true };

export interface StubHandlers {
  /** Answers `tools/list`. Default: one empty page. */
  list?(req: StubRequest): StubReply | Promise<StubReply>;
  /** Answers `tools/call`. Default: method not found. */
  call?(req: StubRequest): StubReply | Promise<StubReply>;
  /** Answers `initialize` instead of the default success. */
  initialize?(req: StubRequest): StubReply | Promise<StubReply>;
}

export class StubMcpServer {
  readonly requests: StubRequest[] = [];
  private readonly server: http.Server;
  private readonly sockets = new Set<import('net').Socket>();
  handlers: StubHandlers = {};
  /** Closes the connection without answering for the next N requests (a connection error for the client). */
  dropNext = 0;
  url = '';

  constructor() {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    this.server.on('connection', (s) => {
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
    });
  }

  async start(): Promise<void> {
    // Explicit loopback: the wildcard address can collide with an IDE proxy port on developer machines.
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Requests whose JSON-RPC method matched. */
  rpcCalls(method: string): StubRequest[] {
    return this.requests.filter((r) => r.rpc?.method === method);
  }

  reset(): void {
    this.requests.length = 0;
    this.dropNext = 0;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const record: StubRequest = { method: req.method ?? '', path: (req.url ?? '').split('?')[0], headers: req.headers };
    if (raw) {
      try { record.rpc = JSON.parse(raw); } catch { /* not JSON */ }
    }
    this.requests.push(record);

    if (this.dropNext > 0) {
      this.dropNext--;
      req.socket.destroy();
      return;
    }
    if (req.method === 'GET') { res.writeHead(405).end(); return; } // no server-initiated stream
    if (req.method === 'DELETE') { res.writeHead(200).end(); return; }
    const rpc = record.rpc;
    if (!rpc || rpc.method === undefined) { res.writeHead(400).end(); return; }
    if (rpc.id === undefined) { res.writeHead(202).end(); return; } // notification

    let reply: StubReply;
    switch (rpc.method) {
      case 'initialize':
        reply = this.handlers.initialize
          ? await this.handlers.initialize(record)
          : {
              result: {
                protocolVersion: (rpc.params as { protocolVersion?: string })?.protocolVersion ?? '2025-06-18',
                capabilities: { tools: {} },
                serverInfo: { name: 'stub', version: '1.0.0' },
              },
            };
        break;
      case 'tools/list':
        reply = this.handlers.list ? await this.handlers.list(record) : { result: { tools: [] } };
        break;
      case 'tools/call':
        reply = this.handlers.call ? await this.handlers.call(record) : { error: { code: -32601, message: 'Method not found' } };
        break;
      default:
        reply = { error: { code: -32601, message: 'Method not found' } };
    }

    if ('stall' in reply) return;
    if ('status' in reply) { res.writeHead(reply.status, { 'content-type': 'text/plain' }).end(reply.body ?? ''); return; }
    const body = 'error' in reply
      ? { jsonrpc: '2.0', id: rpc.id, error: reply.error }
      : { jsonrpc: '2.0', id: rpc.id, result: reply.result };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }
}

/** The text content shape of an MCP tool result carrying JSON. */
export function jsonToolResult(value: unknown): { result: unknown } {
  return { result: { content: [{ type: 'text', text: JSON.stringify(value) }] } };
}
