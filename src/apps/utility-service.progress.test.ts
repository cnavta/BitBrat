/** Sprint 384 (BL-024): agent.sendProgressUpdate on the utility Bit, called by a real MCP client over HTTP. */
import type { Server } from 'http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { UtilityService } from './utility-service';

const EVENT = {
  v: '2', correlationId: 'req-1', type: 'chat.message.v1',
  ingress: { source: 'ingress.slack', connector: 'slack', channel: 'C1' },
  identity: { external: { id: 'U1', platform: 'slack' } },
  egress: { destination: 'slack' },
  routing: { stage: 'analysis', slip: [], history: [] },
};

describe('agent.sendProgressUpdate (utility)', () => {
  const token = process.env.MCP_AUTH_TOKEN;
  let bit: any;
  let http: Server;
  let client: Client;
  let publish: jest.SpyInstance;

  beforeAll(async () => {
    delete process.env.MCP_AUTH_TOKEN;
    bit = new UtilityService();
    if (!bit.setupComplete) await bit.setup();
    const keys = new Map<string, string>([['bitbrat:claim:event:req-1', JSON.stringify({ kind: 'initial', event: EVENT })]]);
    bit.redis = {
      get: async (k: string) => keys.get(k) ?? null,
      set: async (k: string, v: string, o: any) => (o?.NX && keys.has(k) ? null : (keys.set(k, v), 'OK')),
      incr: async (k: string) => { keys.set(k, String(Number(keys.get(k)) + 1)); return Number(keys.get(k)); },
    };
    publish = jest.spyOn(bit, 'publishEvent').mockResolvedValue(undefined);
    http = await new Promise<Server>((resolve) => { const h = bit.getApp().listen(0, '127.0.0.1', () => resolve(h)); });
    client = new Client({ name: 'probe', version: '1.0.0' }, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(http.address() as any).port}/mcp`)));
  });

  afterAll(async () => {
    await client.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await bit.close('test');
    if (token !== undefined) process.env.MCP_AUTH_TOKEN = token;
  });
  beforeEach(() => publish.mockClear());

  const call = (args: object, _meta?: object) =>
    client.callTool({ name: 'agent.sendProgressUpdate', arguments: args, ...(_meta && { _meta }) } as any) as Promise<any>;

  it('is advertised without any way to choose a destination', async () => {
    const tool = (await client.listTools()).tools.find((t) => t.name === 'agent.sendProgressUpdate')!;
    expect(Object.keys((tool.inputSchema as any).properties).sort()).toEqual(['emoji', 'message']);
  });

  it('sends to the channel of the request named in _meta', async () => {
    const res = await call({ message: 'Working on it' }, { userId: 'slack:U1', correlationId: 'req-1' });
    expect(JSON.parse(res.content[0].text)).toEqual({ sent: true });
    expect(publish).toHaveBeenCalledWith('internal.egress.v1', expect.objectContaining({ ingress: EVENT.ingress, egress: EVENT.egress }));
  });

  it('answers a refusal as a normal result', async () => {
    const res = await call({ message: 'Hello' }, { userId: 'slack:U2', correlationId: 'req-1' });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0].text)).toEqual({ sent: false, reason: 'not_your_request' });
    expect(publish).not.toHaveBeenCalled();
  });

  it.each(['', '   ', 'x'.repeat(201)])('rejects a message outside 1-200 characters', async (message) => {
    const res = await call({ message }, { userId: 'slack:U1', correlationId: 'req-1' }).catch((e) => ({ isError: true, e }));
    expect(res.isError).toBe(true);
    expect(publish).not.toHaveBeenCalled();
  });
});
