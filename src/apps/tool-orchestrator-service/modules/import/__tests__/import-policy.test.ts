/**
 * Import policy (Sprint 72, BL-004): D2 transport, D3 network, D4 name, D5 identity, D6 tools, D7 credentials.
 */
import {
  checkConnectTarget,
  checkCredentials,
  checkServerName,
  checkTransport,
  deniedAddressReason,
  evaluateImportRequest,
  externalToolIdentity,
  selectTools,
  type ImportPolicyContext,
  type DiscoveredTool,
} from '../import-policy';
import { readAllowedHosts } from '../../../../../common/tool-lifecycle-config';

const SECRET_VALUE = 'sk-live-should-never-leak-123';

const dns: Record<string, string[]> = {
  'mcp.example.com': ['93.184.216.34'],
  'api.tools.example.org': ['10.20.30.40'],
  'fixture': ['172.18.0.25'],
  'rebind.example.com': ['127.0.0.1'],
  'meta.example.com': ['93.184.216.35', '169.254.169.254'],
  'mapped.example.com': ['::ffff:127.0.0.1'],
  'v6.example.com': ['2001:db8::10'],
  'bitip.example.com': ['172.18.0.9'],
};
const lookup = jest.fn(async (host: string) => {
  if (!(host in dns)) throw new Error(`getaddrinfo ENOTFOUND ${host}`);
  return dns[host];
});

function ctx(over: Partial<ImportPolicyContext> = {}): ImportPolicyContext {
  return {
    allowedHosts: readAllowedHosts({
      EXTERNAL_MCP_ALLOWED_HOSTS: 'mcp.example.com,*.tools.example.org,fixture:8080,rebind.example.com,meta.example.com,mapped.example.com,v6.example.com,bitip.example.com,llm-bot,127.0.0.1,[::1],169.254.169.254,unknown.example.com',
    }),
    deniedHosts: ['tool-orchestrator', 'tool-orchestrator.bitbrat.local', 'llm-bot', '*.bitbrat.local'],
    deniedAddresses: new Set(['172.18.0.9']),
    lookup,
    selfName: 'tool-orchestrator',
    existing: null,
    env: { EXTERNAL_MCP_FIXTURE_TOKEN: SECRET_VALUE, DATABASE_URL: 'postgres://secret' },
    ...over,
  };
}

const request = (over: Record<string, unknown> = {}) => ({
  action: 'import',
  serverName: 'ext-fixture',
  transport: 'streamable-http',
  url: 'http://fixture:8080/mcp',
  auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_FIXTURE_TOKEN' },
  options: { toolFilter: ['echo', 'add', 'echo'], requiredRoles: ['admin', 'admin'] },
  ...over,
});

beforeEach(() => lookup.mockClear());

describe('evaluateImportRequest: a valid request', () => {
  it('returns the normalized plan', async () => {
    const result = await evaluateImportRequest(request(), ctx());
    expect(result).toEqual({
      ok: true,
      value: {
        serverName: 'ext-fixture',
        requestedTransport: 'streamable-http',
        transport: 'sse',
        target: { url: 'http://fixture:8080/mcp', host: 'fixture', port: 8080, addresses: ['172.18.0.25'] },
        auth: { secretRef: 'EXTERNAL_MCP_FIXTURE_TOKEN', env: { Authorization: 'Bearer ${EXTERNAL_MCP_FIXTURE_TOKEN}' } },
        toolFilter: ['echo', 'add'],
        requiredRoles: ['admin'],
        reimport: false,
      },
    });
  });

  it('never includes a secret value in the plan or an error (D7)', async () => {
    const results = [
      await evaluateImportRequest(request(), ctx()),
      await evaluateImportRequest(request({ url: 'http://rebind.example.com/mcp' }), ctx()),
      await evaluateImportRequest(request({ auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_MISSING' } }), ctx()),
      await evaluateImportRequest(request({ auth: { type: 'bearer', secretRef: 'DATABASE_URL' } }), ctx()),
    ];
    for (const r of results) {
      const text = JSON.stringify(r);
      expect(text).not.toContain(SECRET_VALUE);
      expect(text).not.toContain('postgres://secret');
    }
  });

  it('marks an existing external record as a re-import (D9)', async () => {
    const result = await evaluateImportRequest(request(), ctx({ existing: { kind: 'external' } }));
    expect(result.ok && result.value.reimport).toBe(true);
  });

  it('accepts sse as an alias and imports without auth or options', async () => {
    const result = await evaluateImportRequest({ serverName: 'ext-a', transport: 'sse', url: 'https://mcp.example.com/mcp' }, ctx());
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ requestedTransport: 'sse', transport: 'sse', requiredRoles: [], reimport: false }) });
    expect(result.ok && result.value).not.toHaveProperty('auth');
    expect(result.ok && result.value).not.toHaveProperty('toolFilter');
  });

  it('checks the name, credentials and transport before any DNS lookup', async () => {
    await evaluateImportRequest(request({ serverName: 'bad' }), ctx());
    await evaluateImportRequest(request({ transport: 'stdio' }), ctx());
    await evaluateImportRequest(request({ auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_MISSING' } }), ctx());
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('evaluateImportRequest: one rejection per rule', () => {
  it.each([
    // INVALID_REQUEST
    ['literal env', request({ env: { A: 'b' } }), 'INVALID_REQUEST', /env/],
    ['headers', request({ headers: { Authorization: 'Bearer x' } }), 'INVALID_REQUEST', /headers/],
    ['command (stdio shape)', request({ command: '/bin/sh' }), 'INVALID_REQUEST', /command/],
    ['a remove action', { action: 'remove', serverName: 'ext-fixture' }, 'INVALID_REQUEST', /not an import/],
    ['a name without the ext- prefix', request({ serverName: 'fixture' }), 'INVALID_REQUEST', /ext-/],
    ['an uppercase name', request({ serverName: 'ext-Fixture' }), 'INVALID_REQUEST', /serverName/],
    ['a 46-character name', request({ serverName: `ext-${'a'.repeat(42)}` }), 'INVALID_REQUEST', /serverName/],
    ['a non-EXTERNAL_MCP secretRef', request({ auth: { type: 'bearer', secretRef: 'DATABASE_URL' } }), 'INVALID_REQUEST', /EXTERNAL_MCP_/],
    ['userinfo in the URL', request({ url: 'http://user:pw@fixture:8080/mcp' }), 'INVALID_REQUEST', /credentials in the URL/],
    ['an unparseable URL', request({ url: 'not a url' }), 'INVALID_REQUEST', /valid absolute URL/],
    // UNSUPPORTED_TRANSPORT
    ['stdio', request({ transport: 'stdio' }), 'UNSUPPORTED_TRANSPORT', /stdio/],
    // NAME_CONFLICT
    ["tool-orchestrator's own name", request({ serverName: 'tool-orchestrator' }), 'NAME_CONFLICT', /own name/],
    // SECRET_NOT_FOUND
    ['an unset secretRef', request({ auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_MISSING' } }), 'SECRET_NOT_FOUND', /EXTERNAL_MCP_MISSING/],
    // URL_NOT_ALLOWED
    ['a file: URL', request({ url: 'file:///etc/passwd' }), 'URL_NOT_ALLOWED', /scheme file/],
    ['a host outside the allowlist', request({ url: 'https://evil.example.net/mcp' }), 'URL_NOT_ALLOWED', /not in EXTERNAL_MCP_ALLOWED_HOSTS/],
    ['the wrong port for a host:port entry', request({ url: 'http://fixture:9090/mcp' }), 'URL_NOT_ALLOWED', /fixture:9090/],
    ['a Bit host even when allowlisted', request({ url: 'http://llm-bot:3000/mcp' }), 'URL_NOT_ALLOWED', /platform service/],
    ['a *.bitbrat.local host', request({ url: 'http://utility.bitbrat.local:3000/mcp' }), 'URL_NOT_ALLOWED', /platform service/],
    ['tool-orchestrator itself', request({ url: 'http://tool-orchestrator:3000/mcp' }), 'URL_NOT_ALLOWED', /platform service/],
    ['localhost', request({ url: 'http://localhost:3000/mcp' }), 'URL_NOT_ALLOWED', /loopback/],
    ['a loopback literal even when allowlisted', request({ url: 'http://127.0.0.1/mcp' }), 'URL_NOT_ALLOWED', /loopback/],
    ['an IPv6 loopback literal even when allowlisted', request({ url: 'http://[::1]/mcp' }), 'URL_NOT_ALLOWED', /loopback/],
    ['the metadata address even when allowlisted', request({ url: 'http://169.254.169.254/latest' }), 'URL_NOT_ALLOWED', /link-local/],
    ['a decimal-encoded loopback', request({ url: 'http://2130706433/mcp' }), 'URL_NOT_ALLOWED', /loopback/],
    ['an IPv4-mapped loopback literal', request({ url: 'http://[::ffff:127.0.0.1]/mcp' }), 'URL_NOT_ALLOWED', /IPv4-mapped loopback/],
    ['the unspecified address', request({ url: 'http://0.0.0.0/mcp' }), 'URL_NOT_ALLOWED', /unspecified/],
    ['a host that resolves to loopback (DNS rebinding)', request({ url: 'http://rebind.example.com/mcp' }), 'URL_NOT_ALLOWED', /resolves to 127\.0\.0\.1/],
    ['a host with one metadata address among several', request({ url: 'http://meta.example.com/mcp' }), 'URL_NOT_ALLOWED', /169\.254\.169\.254/],
    ['a host that resolves to a mapped loopback', request({ url: 'http://mapped.example.com/mcp' }), 'URL_NOT_ALLOWED', /IPv4-mapped loopback/],
    ['a host that resolves to a Bit address', request({ url: 'http://bitip.example.com/mcp' }), 'URL_NOT_ALLOWED', /platform service/],
    // CONNECTION_FAILED
    ['an allowlisted host that does not resolve', request({ url: 'http://unknown.example.com/mcp' }), 'CONNECTION_FAILED', /ENOTFOUND/],
  ])('rejects %s', async (_label, payload, code, message) => {
    const result = await evaluateImportRequest(payload, ctx());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(code);
      expect(result.error.message).toMatch(message);
    }
  });

  it('rejects every import when the allowlist is empty (deny by default)', async () => {
    const result = await evaluateImportRequest(request(), ctx({ allowedHosts: [] }));
    expect(result).toEqual({ ok: false, error: { code: 'URL_NOT_ALLOWED', message: expect.stringMatching(/EXTERNAL_MCP_ALLOWED_HOSTS is empty/) } });
  });

  it('rejects a name held by a Bit or manual record with NAME_CONFLICT (pattern checked after)', async () => {
    for (const [serverName, existing] of [['llm-bot', {}], ['Tavily', {}], ['ext-manual', { kind: undefined }]] as const) {
      const result = await evaluateImportRequest(request({ serverName }), ctx({ existing }));
      expect(result.ok === false && result.error.code).toBe('NAME_CONFLICT');
    }
  });
});

describe('checkConnectTarget (D3, exported for every connect)', () => {
  const opts = () => ({ allowedHosts: readAllowedHosts({ EXTERNAL_MCP_ALLOWED_HOSTS: 'mcp.example.com,*.tools.example.org,v6.example.com' }), deniedHosts: [], lookup });

  it.each([
    ['an exact host, default https port', 'https://MCP.Example.com./mcp', 'mcp.example.com', 443],
    ['a subdomain of a wildcard entry', 'http://api.tools.example.org/mcp', 'api.tools.example.org', 80],
    ['a host resolving to a public IPv6 address', 'https://v6.example.com/mcp', 'v6.example.com', 443],
  ])('allows %s', async (_label, url, host, port) => {
    const result = await checkConnectTarget(url, opts());
    expect(result).toEqual({ ok: true, value: expect.objectContaining({ host, port }) });
  });

  it('does not let a wildcard match the bare domain', async () => {
    const result = await checkConnectTarget('http://tools.example.org/mcp', opts());
    expect(result.ok === false && result.error.code).toBe('URL_NOT_ALLOWED');
  });

  it('re-runs DNS on every call, so a later rebinding is caught', async () => {
    const original = dns['mcp.example.com'];
    expect((await checkConnectTarget('https://mcp.example.com/mcp', opts())).ok).toBe(true);
    dns['mcp.example.com'] = ['169.254.169.254'];
    try {
      const result = await checkConnectTarget('https://mcp.example.com/mcp', opts());
      expect(result.ok === false && result.error.code).toBe('URL_NOT_ALLOWED');
    } finally {
      dns['mcp.example.com'] = original;
    }
  });
});

describe('deniedAddressReason', () => {
  it.each([
    ['127.0.0.1', 'loopback'], ['127.255.0.9', 'loopback'], ['::1', 'loopback'], ['0:0:0:0:0:0:0:1', 'loopback'],
    ['0.0.0.0', 'unspecified'], ['0.1.2.3', 'unspecified'], ['::', 'unspecified'],
    ['169.254.169.254', 'link-local/metadata'], ['fe80::1', 'link-local'], ['FEBF::1%eth0', 'link-local'],
    ['::ffff:127.0.0.1', 'IPv4-mapped loopback'], ['::ffff:7f00:1', 'IPv4-mapped loopback'],
    ['::ffff:169.254.169.254', 'IPv4-mapped link-local/metadata'], ['::ffff:0.0.0.0', 'IPv4-mapped unspecified'],
    ['::127.0.0.1', 'IPv4-compatible loopback'], ['[::1]', 'loopback'],
  ])('%s is denied (%s)', (address, reason) => {
    expect(deniedAddressReason(address)).toBe(reason);
  });

  it.each([['10.0.0.1'], ['172.18.0.25'], ['192.168.1.5'], ['93.184.216.34'], ['2001:db8::1'], ['fec0::1'], ['::ffff:10.0.0.1'], ['mcp.example.com']])(
    '%s is allowed (private ranges are allowed; names are resolved first)', (address) => {
      expect(deniedAddressReason(address)).toBeNull();
    },
  );
});

describe('checkServerName, checkTransport, checkCredentials', () => {
  it('accepts names at the pattern limits', () => {
    expect(checkServerName('ext-a', 'tool-orchestrator', null).ok).toBe(true);
    expect(checkServerName(`ext-a${'b'.repeat(40)}`, 'tool-orchestrator', null).ok).toBe(true);
    expect(checkServerName('ext--x', 'tool-orchestrator', null).ok).toBe(false);
  });

  it('maps transports', () => {
    expect(checkTransport('streamable-http')).toEqual({ ok: true, value: 'sse' });
    expect(checkTransport('sse')).toEqual({ ok: true, value: 'sse' });
    expect(checkTransport('stdio')).toEqual({ ok: false, error: expect.objectContaining({ code: 'UNSUPPORTED_TRANSPORT' }) });
  });

  it('treats an empty secret value as missing', () => {
    expect(checkCredentials({ type: 'bearer', secretRef: 'EXTERNAL_MCP_X' }, { EXTERNAL_MCP_X: '  ' })).toEqual({
      ok: false, error: expect.objectContaining({ code: 'SECRET_NOT_FOUND' }),
    });
    expect(checkCredentials(undefined, {})).toEqual({ ok: true, value: undefined });
  });
});

describe('selectTools (D5, D6)', () => {
  const schema = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] };
  const tool = (name: string, over: Partial<DiscoveredTool> = {}): DiscoveredTool => ({ name, description: `${name} tool`, inputSchema: schema, ...over });

  it('builds the D5 identity', () => {
    expect(externalToolIdentity('ext-fixture', 'echo')).toEqual({
      id: 'mcp:ext-fixture/echo', canonicalName: 'ext-fixture.echo', exposedName: 'ext-fixture.echo', namespaces: ['external/ext-fixture'],
    });
    expect(externalToolIdentity(`ext-${'a'.repeat(41)}`, 'x'.repeat(64)).exposedName.length).toBeLessThanOrEqual(128);
  });

  it('applies the filter first and reports unknown filter names as NOT_FOUND', () => {
    const result = selectTools('ext-fixture', [tool('echo'), tool('add'), tool('shell')], { toolFilter: ['echo', 'missing'], maxTools: 25 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.tools.map((t) => t.name)).toEqual(['echo']);
    expect(result.value.skipped).toEqual([
      { name: 'add', status: 'skipped', reason: 'FILTERED: not in toolFilter' },
      { name: 'shell', status: 'skipped', reason: 'FILTERED: not in toolFilter' },
      { name: 'missing', status: 'skipped', reason: 'NOT_FOUND: the server does not offer this tool' },
    ]);
  });

  it('skips invalid tools and keeps the rest', () => {
    const big = { type: 'object', properties: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`p${i}`, { type: 'string', description: 'x'.repeat(40) }])) };
    const result = selectTools('ext-fixture', [
      tool('ok.tool-1'),
      tool('bad name'),
      tool('x'.repeat(65)),
      tool('no_schema', { inputSchema: undefined }),
      tool('array_root', { inputSchema: { type: 'array' } }),
      tool('any_of', { inputSchema: { type: 'object', anyOf: [{}] } }),
      tool('untyped_root', { inputSchema: { properties: {} } }),
      tool('too_big', { inputSchema: big }),
    ], { maxTools: 25 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.tools.map((t) => t.name)).toEqual(['ok.tool-1']);
    const reasons = Object.fromEntries(result.value.skipped.map((s) => [s.name, s.reason?.split(':')[0]]));
    expect(reasons).toEqual({
      'bad name': 'INVALID_NAME', ['x'.repeat(65)]: 'INVALID_NAME', no_schema: 'INVALID_SCHEMA', array_root: 'INVALID_SCHEMA',
      any_of: 'INVALID_SCHEMA', untyped_root: 'INVALID_SCHEMA', too_big: 'INVALID_SCHEMA',
    });
  });

  it('cuts descriptions at 1024 characters and normalizes the schema', () => {
    const result = selectTools('ext-fixture', [tool('echo', {
      description: 'd'.repeat(5000),
      inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object' },
    })], { maxTools: 25 });
    expect(result.ok && result.value.tools[0].description.length).toBe(1024);
    expect(result.ok && result.value.tools[0].inputSchema).toEqual({ type: 'object', properties: {} });
  });

  it('keeps the first of duplicate tool names', () => {
    const result = selectTools('ext-fixture', [tool('echo', { description: 'first' }), tool('echo', { description: 'second' })], { maxTools: 25 });
    expect(result.ok && result.value.tools.map((t) => t.description)).toEqual(['first']);
  });

  it('fails with NO_TOOLS_MATCHED when nothing valid is left', () => {
    expect(selectTools('ext-fixture', [], { maxTools: 25 })).toEqual({ ok: false, error: { code: 'NO_TOOLS_MATCHED', message: 'the server offers no valid tools' } });
    expect(selectTools('ext-fixture', [tool('echo')], { toolFilter: ['other'], maxTools: 25 })).toEqual({
      ok: false, error: { code: 'NO_TOOLS_MATCHED', message: 'no valid tool matched toolFilter' },
    });
    expect(selectTools('ext-fixture', [tool('bad name')], { maxTools: 25 }).ok).toBe(false);
  });

  it('fails with TOO_MANY_TOOLS above the cap, counting only valid tools after the filter', () => {
    const many = Array.from({ length: 26 }, (_, i) => tool(`t${i}`));
    expect(selectTools('ext-fixture', many, { maxTools: 25 })).toEqual({ ok: false, error: expect.objectContaining({ code: 'TOO_MANY_TOOLS' }) });
    expect(selectTools('ext-fixture', many, { maxTools: 26 }).ok).toBe(true);
    expect(selectTools('ext-fixture', many, { toolFilter: many.slice(0, 3).map((t) => t.name), maxTools: 25 }).ok).toBe(true);
    expect(selectTools('ext-fixture', [...many.slice(0, 25), tool('bad name')], { maxTools: 25 }).ok).toBe(true);
  });
});
