/**
 * Sprint 384 (BL-022): handlers of a base-class Bit receive the caller's details, seen through a real MCP client over
 * HTTP. They used to be read from the validated arguments, which never contain `_meta`, and from `headers['x-…']`,
 * which is undefined on a Headers object, so every handler got nothing.
 */
import type { Server } from 'http';
import { z } from 'zod';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Bit } from './base-server';

const META = { userId: 'slack:U1', userRoles: ['viewer', 'mod'], correlationId: 'corr-1', sessionId: 'sess-1' };
const HEADERS = { 'x-user-id': 'slack:U2', 'x-roles': 'viewer, mod', 'x-correlation-id': 'corr-2', 'x-session-id': 'sess-2' };

describe('MCP caller details on a base-class Bit (BL-022)', () => {
  let bit: any;
  let http: Server;
  let seen: any;
  let client: Client;
  const token = process.env.MCP_AUTH_TOKEN;

  class ProbeBit extends Bit {
    constructor() {
      super({ serviceName: 'probe', mcpExposure: 'platform-only' } as any);
      this.registerTool('probe.tool', 'tool', z.object({ a: z.string() }), async (_args, extra) => {
        seen = extra;
        return { content: [{ type: 'text', text: 'ok' }] };
      });
      this.registerResource('probe://r', 'r', 'resource', async (_uri: string, extra: any) => {
        seen = extra;
        return { contents: [{ uri: 'probe://r', text: 'ok' }] };
      });
      this.registerPrompt('probe.prompt', 'prompt', [], async (_name: string, _args: any, extra: any) => {
        seen = extra;
        return { messages: [] };
      });
      this.registerPrompt('probe.args', 'prompt with arguments', [{ name: 'topic', required: true }, { name: 'tone' }], async (_name: string, args: any, extra: any) => {
        seen = { ...extra, args };
        return { messages: [] };
      });
    }
  }

  beforeAll(async () => {
    delete process.env.MCP_AUTH_TOKEN;
    bit = new ProbeBit();
    http = await new Promise<Server>((resolve) => { const h = bit.getApp().listen(0, '127.0.0.1', () => resolve(h)); });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await bit.close('test');
    if (token !== undefined) process.env.MCP_AUTH_TOKEN = token;
  });

  beforeEach(() => { seen = undefined; });
  afterEach(() => client.close());

  const connect = async (headers: Record<string, string> = {}) => {
    client = new Client({ name: 'probe-client', version: '1.0.0' }, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(http.address() as any).port}/mcp`), { requestInit: { headers } }));
  };

  const calls: Array<[string, (meta?: object) => Promise<unknown>]> = [
    ['tool', (_meta) => client.callTool({ name: 'probe.tool', arguments: { a: '1' }, ...(_meta && { _meta }) } as any)],
    ['resource', (_meta) => client.readResource({ uri: 'probe://r', ...(_meta && { _meta }) } as any)],
    ['prompt', (_meta) => client.getPrompt({ name: 'probe.prompt', ...(_meta && { _meta }) } as any)],
  ];

  describe.each(calls)('%s', (_kind, call) => {
    it('gets the details from _meta, which wins over headers', async () => {
      await connect(HEADERS);
      await call(META);
      expect(seen).toMatchObject(META);
    });

    it('falls back to headers, with roles as a list', async () => {
      await connect(HEADERS);
      await call();
      expect(seen).toMatchObject({ userId: 'slack:U2', userRoles: ['viewer', 'mod'], correlationId: 'corr-2', sessionId: 'sess-2' });
    });

    it('succeeds without any details', async () => {
      await connect();
      await call();
      expect(seen).toBeDefined();
      expect([seen.userId, seen.userRoles, seen.correlationId, seen.sessionId]).toEqual([undefined, undefined, undefined, undefined]);
    });
  });

  it('a prompt with arguments gets them and the details', async () => {
    await connect();
    await client.getPrompt({ name: 'probe.args', arguments: { topic: 'space' }, _meta: META } as any);
    expect(seen).toMatchObject({ ...META, args: { topic: 'space' } });
  });
});
