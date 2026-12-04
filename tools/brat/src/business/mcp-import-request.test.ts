/**
 * Shared import-request helper (Sprint 72, BL-011).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { WebSocketServer } from 'ws';
import type { AddressInfo } from 'net';
import {
  buildImportPayload,
  formatImportResult,
  resolveImportToken,
  sendMcpImportRequest,
  splitList,
  IMPORT_TIMEOUT_HINT,
  type ImportGatewayClient,
} from './mcp-import-request';
import { ApiGatewayClient } from '../dev-mcp/api-gateway-client';

const completed = {
  action: 'import', serverName: 'ext-fixture',
  tools: [{ name: 'echo', exposedName: 'external.ext-fixture.echo', status: 'registered' }, { name: 'fail', status: 'skipped', reason: 'FILTERED: not in toolFilter' }],
  summary: { registered: 1, updated: 0, skipped: 1, removed: 0 },
  requestedBy: { principal: 'importer', connectionUserId: 'importer', clientSource: 'brat-cli' },
};
const failed = { action: 'import', serverName: 'ext-fixture', error: { code: 'FORBIDDEN', message: 'import denied: the token lacks mcp:import' }, requestedBy: { principal: 'anonymous', connectionUserId: 'anonymous' } };

function fakeClient(reply: () => Promise<any>) {
  const sent: any[] = [];
  const client: ImportGatewayClient & { sent: any[]; connect: jest.Mock; disconnect: jest.Mock } = {
    sent,
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    sendMessage: jest.fn(async (o: any) => { sent.push(o); return reply(); }),
  } as any;
  return client;
}

describe('buildImportPayload', () => {
  it('builds a D1 import payload with defaults and the client hint', () => {
    expect(buildImportPayload({
      serverName: 'ext-fixture', url: 'https://mcp.example.com/mcp', toolFilter: ['echo'], requiredRoles: ['admin'],
      secretRef: 'EXTERNAL_MCP_X', clientSource: 'brat-cli', clientVersion: '0.53.0',
    })).toEqual({
      action: 'import', serverName: 'ext-fixture', transport: 'streamable-http', url: 'https://mcp.example.com/mcp',
      auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_X' }, options: { toolFilter: ['echo'], requiredRoles: ['admin'] },
      client: { source: 'brat-cli', version: '0.53.0' },
    });
    expect(buildImportPayload({ serverName: 'ext-a', url: 'http://a/mcp', clientSource: 'dev-mcp-tool' })).toEqual({
      action: 'import', serverName: 'ext-a', transport: 'streamable-http', url: 'http://a/mcp', client: { source: 'dev-mcp-tool' },
    });
  });

  it('builds a removal with only the server name', () => {
    expect(buildImportPayload({ serverName: 'ext-a', remove: true, url: 'ignored', clientSource: 'brat-cli' }))
      .toEqual({ action: 'remove', serverName: 'ext-a', client: { source: 'brat-cli' } });
  });

  it('refuses an invalid request before it is sent', () => {
    expect(() => buildImportPayload({ serverName: 'ext-a', clientSource: 'brat-cli' })).toThrow(/url is required/);
    expect(() => buildImportPayload({ serverName: '', url: 'http://a', clientSource: 'brat-cli' })).toThrow(/serverName/);
  });

  it('splits comma lists', () => {
    expect(splitList(' a, b,,c ')).toEqual(['a', 'b', 'c']);
    expect(splitList('')).toBeUndefined();
    expect(splitList(undefined)).toBeUndefined();
  });
});

describe('resolveImportToken (--token > BITBRAT_API_TOKEN > .bitbrat.json > DEV_MCP_AUTH_TOKEN/BITBRAT_AUTH_TOKEN)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's72-token-'));
  fs.writeFileSync(path.join(dir, '.bitbrat.json'), JSON.stringify({ apiToken: 'from-file' }));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each([
    [{ flag: 'from-flag', env: { BITBRAT_API_TOKEN: 'e' }, rootDir: dir }, 'from-flag', '--token'],
    [{ env: { BITBRAT_API_TOKEN: 'from-env', DEV_MCP_AUTH_TOKEN: 'd' }, rootDir: dir }, 'from-env', 'BITBRAT_API_TOKEN'],
    [{ env: { DEV_MCP_AUTH_TOKEN: 'd' }, rootDir: dir }, 'from-file', '.bitbrat.json'],
    [{ env: { DEV_MCP_AUTH_TOKEN: 'from-dev', BITBRAT_AUTH_TOKEN: 'b' } }, 'from-dev', 'DEV_MCP_AUTH_TOKEN'],
    [{ env: { BITBRAT_AUTH_TOKEN: 'from-auth' } }, 'from-auth', 'BITBRAT_AUTH_TOKEN'],
    [{ env: {} }, undefined, 'none'],
  ])('%j', (sources, token, source) => {
    expect(resolveImportToken(sources as any)).toEqual({ ...(token && { token }), source });
  });
});

describe('sendMcpImportRequest', () => {
  const payload = buildImportPayload({ serverName: 'ext-fixture', url: 'https://mcp.example.com/mcp', clientSource: 'brat-cli' });

  it('sends a plain mcp.import.requested.v1 frame (never event.inject.v2) and returns the completed payload', async () => {
    const client = fakeClient(async () => ({ type: 'chat.message.received', correlationId: 'c1', payload: { ...completed, channel: undefined }, metadata: { id: 'c1' } }));
    const createClient = jest.fn(() => client);
    const result = await sendMcpImportRequest({ gatewayUrl: 'ws://gw:3003/ws/v1', authToken: 't', payload, correlationId: 'c1', createClient });
    expect(createClient).toHaveBeenCalledWith({ gatewayUrl: 'ws://gw:3003/ws/v1', authToken: 't', userId: undefined });
    expect(client.sent).toEqual([{ type: 'mcp.import.requested.v1', payload, metadata: { id: 'c1' }, waitForResponse: true, timeoutMs: 45000 }]);
    expect(result).toEqual({ status: 'completed', correlationId: 'c1', payload: completed });
    expect(client.disconnect).toHaveBeenCalled();
  });

  it('returns the failed payload', async () => {
    const client = fakeClient(async () => ({ payload: { ...failed, channel: undefined } }));
    await expect(sendMcpImportRequest({ gatewayUrl: 'ws://gw', payload, correlationId: 'c2', createClient: () => client }))
      .resolves.toEqual({ status: 'failed', correlationId: 'c2', payload: failed });
  });

  it('does not wait with wait: false', async () => {
    const client = fakeClient(async () => null);
    await expect(sendMcpImportRequest({ gatewayUrl: 'ws://gw', payload, correlationId: 'c3', wait: false, createClient: () => client }))
      .resolves.toEqual({ status: 'sent', correlationId: 'c3' });
    expect(client.sent[0].waitForResponse).toBe(false);
  });

  it('reports a timeout with the hint, and a correlated gateway error as rejected', async () => {
    const timeoutClient = fakeClient(async () => { throw new Error('Response timeout after 45000ms'); });
    await expect(sendMcpImportRequest({ gatewayUrl: 'ws://gw', payload, correlationId: 'c4', createClient: () => timeoutClient }))
      .resolves.toEqual({ status: 'timeout', correlationId: 'c4', message: `Response timeout after 45000ms. ${IMPORT_TIMEOUT_HINT}` });
    const rejectedClient = fakeClient(async () => { throw new Error('api-gateway rejected the frame: Invalid message frame'); });
    await expect(sendMcpImportRequest({ gatewayUrl: 'ws://gw', payload, correlationId: 'c5', createClient: () => rejectedClient }))
      .resolves.toEqual({ status: 'rejected', correlationId: 'c5', message: 'api-gateway rejected the frame: Invalid message frame' });
    expect(rejectedClient.disconnect).toHaveBeenCalled();
  });

  it('reports an unreachable gateway as rejected without crashing on the client error event (staging E2E finding)', async () => {
    const { EventEmitter } = require('events');
    const client: any = new EventEmitter();
    client.connect = jest.fn(async () => {
      const err = Object.assign(new Error('connect EHOSTUNREACH 192.0.2.1:3003'), { code: 'EHOSTUNREACH' });
      client.emit('error', err); // ApiGatewayClient emits before rejecting; no listener would throw
      throw err;
    });
    client.disconnect = jest.fn(async () => undefined);
    client.sendMessage = jest.fn();
    await expect(sendMcpImportRequest({ gatewayUrl: 'ws://gw:3003/ws/v1', payload, correlationId: 'c7', createClient: () => client }))
      .resolves.toEqual({ status: 'rejected', correlationId: 'c7', message: 'could not connect to api-gateway at ws://gw:3003/ws/v1: connect EHOSTUNREACH 192.0.2.1:3003' });
    expect(client.sendMessage).not.toHaveBeenCalled();
  });

  it('treats an unexpected reply as rejected', async () => {
    const client = fakeClient(async () => ({ type: 'chat.message.received', payload: { text: 'hi' } }));
    await expect(sendMcpImportRequest({ gatewayUrl: 'ws://gw', payload, correlationId: 'c6', createClient: () => client }))
      .resolves.toMatchObject({ status: 'rejected' });
  });

  it('works end to end with the real ApiGatewayClient over a WebSocket (reply and correlated error frame)', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((r) => wss.on('listening', () => r()));
    const frames: any[] = [];
    let authHeader: string | undefined;
    wss.on('connection', (ws, req) => {
      authHeader = req.headers.authorization;
      ws.on('message', (data) => {
        const frame = JSON.parse(data.toString());
        frames.push(frame);
        if (frame.payload.serverName === 'ext-bad') {
          ws.send(JSON.stringify({ type: 'chat.error', payload: { message: 'Permission denied' }, metadata: { id: frame.metadata.id } }));
        } else {
          ws.send(JSON.stringify({ type: 'chat.message.received', payload: { ...completed, channel: undefined }, metadata: { id: frame.metadata.id } }));
        }
      });
    });
    const url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/ws/v1`;
    const logger: any = { debug() {}, info() {}, warn() {}, error() {} };
    const createClient = (o: any) => new ApiGatewayClient({ ...o, logger });
    try {
      const ok = await sendMcpImportRequest({ gatewayUrl: url, authToken: 'tok', payload, createClient, timeoutMs: 3000 });
      expect(ok).toMatchObject({ status: 'completed', payload: completed });
      expect(frames[0]).toMatchObject({ type: 'mcp.import.requested.v1', payload, metadata: { id: ok.correlationId } });
      expect(authHeader).toBe('Bearer tok');
      const bad = await sendMcpImportRequest({
        gatewayUrl: url, payload: buildImportPayload({ serverName: 'ext-bad', url: 'http://a', clientSource: 'brat-cli' }), createClient, timeoutMs: 3000,
      });
      expect(bad).toMatchObject({ status: 'rejected', message: 'api-gateway rejected the frame: Permission denied' });
    } finally {
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });
});

describe('formatImportResult', () => {
  it('prints a summary, a per-tool table and the correlationId', () => {
    const lines = formatImportResult({ status: 'completed', correlationId: 'c1', payload: completed as any });
    expect(lines[0]).toBe('Imported ext-fixture: 1 registered, 0 updated, 1 skipped, 0 removed');
    expect(lines[1]).toMatch(/^ {2}echo +registered +external\.ext-fixture\.echo$/);
    expect(lines[2]).toMatch(/^ {2}fail +skipped +\(FILTERED: not in toolFilter\)$/);
    expect(lines[3]).toBe('correlationId c1');
  });

  it('prints the failure code and message', () => {
    expect(formatImportResult({ status: 'failed', correlationId: 'c2', payload: failed as any })[0])
      .toBe('Import of ext-fixture failed: FORBIDDEN: import denied: the token lacks mcp:import');
  });
});
