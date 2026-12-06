/**
 * brat tool import (Sprint 72, BL-011): flag handling, payload, gateway URL and token resolution,
 * output and exit codes. oclif parsing is stubbed (as other brat command tests do) and the gateway
 * client is injected through the createClient seam. Kept outside oclif-commands/ because jest.config.js
 * ignores that directory.
 */
import ToolImport from '../oclif-commands/tool/import';
import { BratCommand } from '../oclif-commands/base';

const completed = {
  action: 'import', serverName: 'ext-fixture',
  tools: [{ name: 'echo', exposedName: 'external.ext-fixture.echo', status: 'registered' }],
  summary: { registered: 1, updated: 0, skipped: 0, removed: 0 },
  requestedBy: { principal: 'importer', connectionUserId: 'importer', clientSource: 'brat-cli' },
};

function command(args: Record<string, unknown>, flags: Record<string, unknown>, reply: () => Promise<any>) {
  const cmd: any = new ToolImport([], { version: '0.53.0', runHook: async () => ({}) } as any);
  const defaults = { transport: 'streamable-http', remove: false, wait: true, timeout: 45000, json: false };
  cmd.parse = jest.fn(async () => ({ args, flags: { ...defaults, ...flags } }));
  cmd.logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  cmd.context = { name: 'staging', runtime: { gateway: { url: 'ws://staging.bitbrat.lan:3003/ws/v1' } } };
  cmd.repoRoot = '/nonexistent';
  const lines: string[] = [];
  cmd.log = (l: string) => lines.push(l);
  const sent: any[] = [];
  const created: any[] = [];
  cmd.createClient = (o: any) => {
    created.push(o);
    return { connect: async () => undefined, disconnect: async () => undefined, sendMessage: async (m: any) => { sent.push(m); return reply(); } };
  };
  return { cmd, lines, sent, created };
}

describe('brat tool import', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });

  it('extends BratCommand with the base flags', () => {
    expect(ToolImport.prototype).toBeInstanceOf(BratCommand);
    expect(Object.keys(ToolImport.flags)).toEqual(expect.arrayContaining(['context', 'verbose', 'url', 'filter', 'required-roles', 'secret-ref', 'remove', 'wait', 'timeout', 'token', 'gateway-url', 'json']));
  });

  it('sends the D1 payload to the context gateway with the token and prints the result table', async () => {
    const { cmd, lines, sent, created } = command({ serverName: 'ext-fixture' }, {
      url: 'https://mcp.example.com/mcp', filter: 'echo, add', 'required-roles': 'admin', 'secret-ref': 'EXTERNAL_MCP_X', token: 'tok',
    }, async () => ({ payload: completed }));
    await cmd.run();
    expect(created).toEqual([{ gatewayUrl: 'ws://staging.bitbrat.lan:3003/ws/v1', authToken: 'tok', userId: undefined }]);
    expect(sent[0]).toMatchObject({
      type: 'mcp.import.requested.v1',
      payload: {
        action: 'import', serverName: 'ext-fixture', transport: 'streamable-http', url: 'https://mcp.example.com/mcp',
        auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_X' }, options: { toolFilter: ['echo', 'add'], requiredRoles: ['admin'] },
        client: { source: 'brat-cli', version: '0.53.0' },
      },
      waitForResponse: true, timeoutMs: 45000,
    });
    expect(lines[0]).toBe('Imported ext-fixture: 1 registered, 0 updated, 0 skipped, 0 removed');
  });

  it('--gateway-url overrides the context gateway', async () => {
    const { cmd, created } = command({ serverName: 'ext-fixture' }, { url: 'https://x/mcp', token: 't', 'gateway-url': 'ws://127.0.0.1:13003/ws/v1' }, async () => ({ payload: completed }));
    await cmd.run();
    expect(created[0].gatewayUrl).toBe('ws://127.0.0.1:13003/ws/v1');
  });

  it('uses BITBRAT_API_TOKEN when no --token is given', async () => {
    process.env.BITBRAT_API_TOKEN = 'env-token';
    const { cmd, created } = command({ serverName: 'ext-fixture' }, { url: 'https://mcp.example.com/mcp' }, async () => ({ payload: completed }));
    await cmd.run();
    expect(created[0].authToken).toBe('env-token');
  });

  it('sends a removal without --url', async () => {
    const { cmd, sent } = command({ serverName: 'ext-fixture' }, { remove: true, token: 't' }, async () => ({ payload: { ...completed, action: 'remove' } }));
    await cmd.run();
    expect(sent[0].payload).toEqual({ action: 'remove', serverName: 'ext-fixture', client: { source: 'brat-cli', version: '0.53.0' } });
  });

  it('requires --url for an import', async () => {
    const { cmd } = command({ serverName: 'ext-fixture' }, {}, async () => null);
    await expect(cmd.run()).rejects.toThrow(/--url is required/);
  });

  it('rejects an invalid request before connecting', async () => {
    const { cmd, created } = command({ serverName: 'ext-fixture' }, { url: 'https://a', filter: 'x'.repeat(300) }, async () => null);
    await expect(cmd.run()).rejects.toThrow(/Invalid import request/);
    expect(created).toEqual([]);
  });

  it('exits non-zero on a failed result and prints the code', async () => {
    const failed = { action: 'import', serverName: 'ext-fixture', error: { code: 'URL_NOT_ALLOWED', message: 'host x is not in EXTERNAL_MCP_ALLOWED_HOSTS' }, requestedBy: { principal: 'u', connectionUserId: 'u' } };
    const { cmd, lines } = command({ serverName: 'ext-fixture' }, { url: 'https://x/mcp', token: 't' }, async () => ({ payload: failed }));
    await expect(cmd.run()).rejects.toMatchObject({ oclif: { exit: 1 } });
    expect(lines[0]).toBe('Import of ext-fixture failed: URL_NOT_ALLOWED: host x is not in EXTERNAL_MCP_ALLOWED_HOSTS');
  });

  it('exits non-zero on a timeout and prints the hint', async () => {
    const { cmd, lines } = command({ serverName: 'ext-fixture' }, { url: 'https://x/mcp', token: 't', timeout: 10 }, async () => { throw new Error('Response timeout after 10ms'); });
    await expect(cmd.run()).rejects.toMatchObject({ oclif: { exit: 1 } });
    expect(lines[0]).toMatch(/timeout .*ENABLE_EXTERNAL_MCP_IMPORT/);
  });

  it('--json prints the outcome payload with status and correlationId', async () => {
    const { cmd, lines } = command({ serverName: 'ext-fixture' }, { url: 'https://x/mcp', token: 't', json: true }, async () => ({ payload: completed }));
    await cmd.run();
    expect(JSON.parse(lines.join('\n'))).toEqual({ status: 'completed', correlationId: expect.any(String), ...completed });
  });

  it('--no-wait returns after sending', async () => {
    const { cmd, lines, sent } = command({ serverName: 'ext-fixture' }, { url: 'https://x/mcp', token: 't', wait: false }, async () => null);
    await cmd.run();
    expect(sent[0].waitForResponse).toBe(false);
    expect(lines[0]).toMatch(/not waiting for the result/);
  });

  it('never uses console.log', () => {
    const src = require('fs').readFileSync(require.resolve('../oclif-commands/tool/import'), 'utf8');
    expect(src).not.toMatch(/console\.log/);
  });
});
