/**
 * D3 connect guard (Sprint 72, BL-006): the import policy's network check plus platform hosts and
 * addresses, evaluated on every connect.
 */
import { createExternalConnectGuard } from '../connect-guard';
import { readAllowedHosts } from '../../../../../common/tool-lifecycle-config';

function setup(answers: Record<string, string[] | string[][]>) {
  const calls: Record<string, number> = {};
  const lookup = jest.fn(async (host: string) => {
    const a = answers[host];
    if (!a) throw new Error(`ENOTFOUND ${host}`);
    calls[host] = (calls[host] ?? 0) + 1;
    // A list of lists answers differently on each call (DNS change between connects).
    return Array.isArray(a[0]) ? (a as string[][])[Math.min(calls[host] - 1, a.length - 1)] : (a as string[]);
  });
  let nowMs = 0;
  const platform = ['tool-orchestrator', 'llm-bot', 'llm-bot.bitbrat.local'];
  const guard = createExternalConnectGuard({
    allowedHosts: readAllowedHosts({ EXTERNAL_MCP_ALLOWED_HOSTS: 'mcp.example.com,rebinder.example.com,llm-bot' }),
    platformHosts: () => platform,
    lookup,
    now: () => nowMs,
  });
  return { guard, lookup, platform, advance: (ms: number) => { nowMs += ms; } };
}

describe('createExternalConnectGuard', () => {
  it('allows an allowlisted public host', async () => {
    const { guard } = setup({ 'mcp.example.com': ['93.184.216.34'], 'llm-bot': ['172.18.0.9'], 'tool-orchestrator': ['172.18.0.5'] });
    await expect(guard('https://mcp.example.com/mcp')).resolves.toEqual({ ok: true });
  });

  it('denies a Bit by name even when allowlisted, and any *.bitbrat.local host', async () => {
    const { guard } = setup({ 'llm-bot': ['172.18.0.9'] });
    await expect(guard('http://llm-bot:3000/mcp')).resolves.toEqual({ ok: false, code: 'URL_NOT_ALLOWED', message: expect.stringMatching(/platform service/) });
    await expect(guard('http://scheduler.bitbrat.local:3000/mcp')).resolves.toMatchObject({ ok: false, code: 'URL_NOT_ALLOWED' });
  });

  it('re-resolves on every connect: a host re-pointed at a Bit address (DNS rebinding) is denied on the next connect', async () => {
    const { guard } = setup({
      'rebinder.example.com': [['93.184.216.34'], ['172.18.0.9']],
      'llm-bot': ['172.18.0.9'],
      'tool-orchestrator': ['172.18.0.5'],
    });
    await expect(guard('https://rebinder.example.com/mcp')).resolves.toEqual({ ok: true });
    await expect(guard('https://rebinder.example.com/mcp')).resolves.toEqual({
      ok: false, code: 'URL_NOT_ALLOWED', message: expect.stringMatching(/resolves to 172\.18\.0\.9, an address of a platform service/),
    });
  });

  it('re-resolves on every connect: a host re-pointed at loopback is denied', async () => {
    const { guard } = setup({ 'rebinder.example.com': [['93.184.216.34'], ['127.0.0.1']], 'llm-bot': [], 'tool-orchestrator': [] });
    await expect(guard('https://rebinder.example.com/mcp')).resolves.toEqual({ ok: true });
    await expect(guard('https://rebinder.example.com/mcp')).resolves.toMatchObject({ ok: false, message: expect.stringMatching(/loopback/) });
  });

  it('caches platform addresses briefly and tolerates platform hosts that do not resolve', async () => {
    const { guard, lookup, advance } = setup({ 'mcp.example.com': ['93.184.216.34'], 'llm-bot': ['172.18.0.9'] });
    await guard('https://mcp.example.com/mcp');
    await guard('https://mcp.example.com/mcp');
    const platformLookups = () => lookup.mock.calls.filter(([h]) => h !== 'mcp.example.com').length;
    expect(platformLookups()).toBe(3); // one round for 3 platform hosts, then cached
    advance(61_000);
    await guard('https://mcp.example.com/mcp');
    expect(platformLookups()).toBe(6);
  });

  it('denies everything when the allowlist is empty', async () => {
    const guard = createExternalConnectGuard({ allowedHosts: [], platformHosts: () => [], lookup: async () => ['93.184.216.34'] });
    await expect(guard('https://mcp.example.com/mcp')).resolves.toMatchObject({ ok: false, code: 'URL_NOT_ALLOWED' });
  });
});
