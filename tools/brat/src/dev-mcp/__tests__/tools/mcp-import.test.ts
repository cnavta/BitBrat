/**
 * Dev MCP `mcp.import` tool and context gateway URL resolution (Sprint 72, BL-012).
 */
import { mcpImportTool, setMcpImportClientFactory, MCP_IMPORT_CONNECTION_ID, formatLogLine } from '../../tools/mcp-import';
import { resolveGatewayUrl, setGatewayUrlResolver } from '../../tools/messaging';

const completed = {
  action: 'import', serverName: 'ext-fixture',
  tools: [{ name: 'echo', exposedName: 'external.ext-fixture.echo', status: 'registered' }],
  summary: { registered: 1, updated: 0, skipped: 0, removed: 0 },
  requestedBy: { principal: 'importer', connectionUserId: 'brat-dev-mcp:mcp-import', clientSource: 'dev-mcp-tool' },
};
const failed = { action: 'import', serverName: 'ext-fixture', error: { code: 'FORBIDDEN', message: 'import denied: the token lacks mcp:import' }, requestedBy: { principal: 'anonymous', connectionUserId: 'brat-dev-mcp:mcp-import' } };

function injectClient(reply: () => Promise<any>) {
  const created: any[] = [];
  const sent: any[] = [];
  setMcpImportClientFactory((o) => {
    created.push(o);
    return { connect: async () => undefined, disconnect: async () => undefined, sendMessage: async (m: any) => { sent.push(m); return reply(); } };
  });
  return { created, sent };
}

describe('dev MCP gateway URL resolution (BL-012)', () => {
  afterEach(() => setGatewayUrlResolver());

  it('resolves staging through the context resolver (no more "Gateway URL not configured")', async () => {
    const resolver = jest.fn(async (name: string) => (name === 'staging' ? 'ws://staging.bitbrat.lan:3003/ws/v1' : undefined));
    setGatewayUrlResolver(resolver);
    await expect(resolveGatewayUrl('staging')).resolves.toBe('ws://staging.bitbrat.lan:3003/ws/v1');
    expect(resolver).toHaveBeenCalledWith('staging');
  });

  it('keeps agent-dev unchanged (no resolver call)', async () => {
    const resolver = jest.fn(async () => 'ws://elsewhere');
    setGatewayUrlResolver(resolver);
    await expect(resolveGatewayUrl('agent-dev-abc')).resolves.toBe('ws://localhost:3008');
    expect(resolver).not.toHaveBeenCalled();
  });

  it('falls back to ws://localhost:3008 for local, and errors clearly elsewhere', async () => {
    setGatewayUrlResolver(async () => { throw new Error('context not found'); });
    await expect(resolveGatewayUrl('local')).resolves.toBe('ws://localhost:3008');
    await expect(resolveGatewayUrl('prod')).rejects.toThrow(/Gateway URL not configured for context "prod" \(context not found\)/);
  });
});

describe('mcp.import tool (BL-012)', () => {
  beforeEach(() => setGatewayUrlResolver(async () => 'ws://staging.bitbrat.lan:3003/ws/v1'));
  afterEach(() => {
    setGatewayUrlResolver();
    setMcpImportClientFactory();
  });

  it('declares the approved arguments', () => {
    expect(mcpImportTool.name).toBe('mcp.import');
    const shape = (mcpImportTool.inputSchema as any).shape;
    expect(Object.keys(shape).sort()).toEqual([
      'action', 'context', 'requiredRoles', 'secretRef', 'serverName', 'timeoutMs', 'toolFilter', 'transport', 'url', 'waitForCompletion',
    ]);
    expect(mcpImportTool.inputSchema.safeParse({ serverName: 'ext-a', url: 'https://a/mcp', waitForCompletion: 'true', timeoutMs: '5000' }).success).toBe(true);
    expect(mcpImportTool.inputSchema.safeParse({ url: 'https://a/mcp' }).success).toBe(false);
    expect(mcpImportTool.inputSchema.safeParse({ serverName: 'ext-a', action: 'upsert' }).success).toBe(false);
  });

  it('sends the D1 payload (client.source dev-mcp-tool) to the context gateway and returns the summary', async () => {
    const { created, sent } = injectClient(async () => ({ payload: completed }));
    const result = await mcpImportTool.handler({
      serverName: 'ext-fixture', url: 'https://mcp.example.com/mcp', toolFilter: ['echo'], requiredRoles: ['admin'], secretRef: 'EXTERNAL_MCP_X',
    }, { name: 'staging' } as any);
    expect(created[0]).toMatchObject({ gatewayUrl: 'ws://staging.bitbrat.lan:3003/ws/v1', userId: MCP_IMPORT_CONNECTION_ID });
    expect(sent[0]).toMatchObject({
      type: 'mcp.import.requested.v1',
      payload: {
        action: 'import', serverName: 'ext-fixture', transport: 'streamable-http', url: 'https://mcp.example.com/mcp',
        auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_X' }, options: { toolFilter: ['echo'], requiredRoles: ['admin'] },
        client: { source: 'dev-mcp-tool' },
      },
      waitForResponse: true,
    });
    expect(result.isError).toBeUndefined();
    expect((result.content[0] as any).text).toMatch(/^Imported ext-fixture: 1 registered/);
    expect(JSON.parse((result.content[1] as any).text)).toMatchObject({ status: 'completed', context: 'staging', summary: completed.summary });
  });

  it('returns the failure code and message as an error result', async () => {
    injectClient(async () => ({ payload: failed }));
    const result = await mcpImportTool.handler({ serverName: 'ext-fixture', url: 'https://mcp.example.com/mcp' }, { name: 'staging' } as any);
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/FORBIDDEN: import denied/);
  });

  it('returns the correlationId when not waiting, and sends a removal with only the server name', async () => {
    const { sent } = injectClient(async () => null);
    const result = await mcpImportTool.handler({ serverName: 'ext-fixture', action: 'remove', waitForCompletion: false }, { name: 'staging' } as any);
    expect(sent[0].payload).toEqual({ action: 'remove', serverName: 'ext-fixture', client: { source: 'dev-mcp-tool' } });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse((result.content[1] as any).text)).toMatchObject({ status: 'sent', correlationId: expect.any(String) });
  });

  it('reports an invalid request without connecting', async () => {
    const { created } = injectClient(async () => null);
    const result = await mcpImportTool.handler({ serverName: 'ext-fixture' }, { name: 'staging' } as any);
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/url is required/);
    expect(created).toEqual([]);
  });

  it('reports a timeout with the hint', async () => {
    injectClient(async () => { throw new Error('Response timeout after 50ms'); });
    const result = await mcpImportTool.handler({ serverName: 'ext-fixture', url: 'https://a/mcp', timeoutMs: 50 }, { name: 'staging' } as any);
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/timeout .*mcp-import-request/);
  });
});

describe('dev MCP mcp.import stderr log lines', () => {
  it('prints pino-style object arguments as JSON, not [object Object] (staging E2E finding)', () => {
    expect(formatLogLine([{ type: 'connection.established' }, 'Received message without correlationId']))
      .toBe('[mcp.import] {"type":"connection.established"} Received message without correlationId\n');
    expect(formatLogLine([new Error('boom')])).toBe('[mcp.import] boom\n');
  });
});
