import * as http from 'http';
import type { AddressInfo } from 'net';

/** A stand-in for llm-bot's `GET /_debug/mcp`. */
export class StubLlmBot {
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
