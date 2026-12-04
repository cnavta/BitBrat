/**
 * Fixture external MCP server (Sprint 72, BL-005), exercised with the same MCP SDK client
 * tool-orchestrator's McpClientManager uses (StreamableHTTPClientTransport).
 */
import * as fs from 'fs';
import * as path from 'path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startFixtureServer, optionsFromEnv, type FixtureServer } from '../server';

async function connect(url: string, headers: Record<string, string> = {}) {
  const client = new Client({ name: 'fixture-test', version: '1.0.0' }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

describe('external MCP fixture server', () => {
  let fixture: FixtureServer | undefined;
  const lines: string[] = [];
  const log = (line: string) => { lines.push(line); };

  afterEach(async () => {
    await fixture?.close();
    fixture = undefined;
    lines.length = 0;
  });

  it('answers initialize, tools/list, tools/call and ping over Streamable HTTP', async () => {
    fixture = await startFixtureServer({ port: 0, log });
    expect(fixture.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const client = await connect(fixture.url);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['echo', 'add', 'fail']);
      expect(tools[0].inputSchema).toEqual({ type: 'object', properties: { text: { type: 'string', description: 'Text to echo' } }, required: ['text'] });

      expect(await client.callTool({ name: 'echo', arguments: { text: 'hello' } })).toEqual({ content: [{ type: 'text', text: 'hello' }] });
      expect(await client.callTool({ name: 'add', arguments: { a: 2, b: 40 } })).toEqual({ content: [{ type: 'text', text: '42' }] });
      expect(await client.callTool({ name: 'fail', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'fixture failure' }], isError: true });
      await expect(client.ping()).resolves.toBeDefined();
    } finally {
      await client.close();
    }
  });

  it('logs one line per tools/call with the tool name and argument keys, never values', async () => {
    fixture = await startFixtureServer({ port: 0, log });
    const client = await connect(fixture.url);
    try {
      await client.callTool({ name: 'echo', arguments: { text: 'secret-value-xyz' } });
      await client.callTool({ name: 'add', arguments: { b: 1, a: 2 } });
    } finally {
      await client.close();
    }
    expect(fixture.calls).toEqual([{ tool: 'echo', argKeys: ['text'] }, { tool: 'add', argKeys: ['a', 'b'] }]);
    const callLines = lines.filter((l) => l.includes('fixture.tools_call'));
    expect(callLines.map((l) => JSON.parse(l))).toEqual([
      { msg: 'fixture.tools_call', tool: 'echo', argKeys: ['text'] },
      { msg: 'fixture.tools_call', tool: 'add', argKeys: ['a', 'b'] },
    ]);
    expect(lines.join('\n')).not.toContain('secret-value-xyz');
  });

  it('adds the invalid-schema tool and extra tools only when asked', async () => {
    fixture = await startFixtureServer({ port: 0, log, invalidTool: true, extraTools: 3 });
    const res = await fetch(fixture.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const { result } = await res.json() as { result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> } };
    expect(result.tools.map((t) => t.name)).toEqual(['echo', 'add', 'fail', 'invalid_schema', 'tool_1', 'tool_2', 'tool_3']);
    expect(result.tools.find((t) => t.name === 'invalid_schema')?.inputSchema).toMatchObject({ type: 'array' });
  });

  it('documents for BL-006: the SDK client rejects the WHOLE tools/list when one tool schema is not an object', async () => {
    fixture = await startFixtureServer({ port: 0, log, invalidTool: true });
    const client = await connect(fixture.url);
    try {
      await expect(client.listTools()).rejects.toThrow(/Invalid result for tools\/list/);
    } finally {
      await client.close();
    }
  });

  it('requires the bearer token when one is configured (missing or wrong -> 401)', async () => {
    fixture = await startFixtureServer({ port: 0, log, token: 'fixture-token' });
    await expect(connect(fixture.url)).rejects.toThrow();
    await expect(connect(fixture.url, { Authorization: 'Bearer wrong' })).rejects.toThrow();
    const raw = await fetch(fixture.url, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    expect(raw.status).toBe(401);
    await raw.text();
    expect(lines.some((l) => l.includes('fixture-token'))).toBe(false);

    const client = await connect(fixture.url, { Authorization: 'Bearer fixture-token' });
    try {
      expect((await client.listTools()).tools).toHaveLength(3);
    } finally {
      await client.close();
    }
  });

  it('redirect mode answers every request with a 307 to the configured location', async () => {
    fixture = await startFixtureServer({ port: 0, log, redirectTo: 'http://169.254.169.254/latest/meta-data' });
    for (const [method, url] of [['POST', fixture.url], ['GET', fixture.url.replace('/mcp', '/healthz')]] as const) {
      const res = await fetch(url, { method, redirect: 'manual', ...(method === 'POST' && { body: '{}' }) });
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe('http://169.254.169.254/latest/meta-data');
      await res.text();
    }
  });

  it('serves /healthz, rejects other paths and GET on the MCP path', async () => {
    fixture = await startFixtureServer({ port: 0, log });
    const health = await fetch(fixture.url.replace('/mcp', '/healthz'));
    expect([health.status, await health.text()]).toEqual([200, 'ok']);
    const other = await fetch(fixture.url.replace('/mcp', '/other'));
    expect(other.status).toBe(404);
    await other.text();
    const get = await fetch(fixture.url);
    expect(get.status).toBe(405);
    await get.text();
    expect(fixture.requestCount()).toBe(3);
  });

  it('reads its staging options from FIXTURE_* variables', () => {
    expect(optionsFromEnv({})).toEqual({ port: 8080, host: '0.0.0.0', path: '/mcp', invalidTool: false, extraTools: 0 });
    expect(optionsFromEnv({
      FIXTURE_PORT: '9000', FIXTURE_TOKEN: 't', FIXTURE_REDIRECT_TO: 'http://x', FIXTURE_INVALID_TOOL: 'true', FIXTURE_EXTRA_TOOLS: '30', FIXTURE_NAME: 'ext-fixture',
    })).toEqual({
      port: 9000, host: '0.0.0.0', path: '/mcp', token: 't', redirectTo: 'http://x', invalidTool: true, extraTools: 30, name: 'ext-fixture',
    });
  });

  it('depends only on Node built-ins, so the compiled file runs with plain node', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports).toEqual(['http', 'net']);
  });
});
