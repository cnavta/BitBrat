/**
 * Sprint 73 (BL-004): McpClientProfile connects to one tool-orchestrator endpoint per namespace in
 * TOOL_ORCHESTRATOR_NAMESPACES, and keeps the legacy single connection when the variable is unset.
 * The manager is a stub here; the real manager is covered by mcp-client-profile-namespaces.test.ts.
 */

const stub = {
  configs: [] as any[],
  failing: new Set<string>(),
  toolIds: new Map<string, string[] | undefined>(),
  status: new Map<string, string>(),
  pending: 0,
  maxPending: 0,
  refreshResults: new Map<string, any>(),
  refreshed: [] as string[],
};

jest.mock('../../mcp/client-manager', () => ({
  McpClientManager: jest.fn().mockImplementation(() => ({
    connectServer: jest.fn(async (cfg: any) => {
      stub.configs.push(cfg);
      stub.pending++;
      stub.maxPending = Math.max(stub.maxPending, stub.pending);
      await new Promise((r) => setTimeout(r, 5));
      stub.pending--;
      stub.status.set(cfg.name, stub.failing.has(cfg.name) ? 'error' : 'connected');
    }),
    getStats: () => ({ getServerStats: (name: string) => ({ status: stub.status.get(name) }) }),
    getServerToolIds: (name: string) => (stub.toolIds.has(name) ? stub.toolIds.get(name) : [`mcp:${name}.tool`]),
    refreshTools: jest.fn(async (name: string) => {
      stub.refreshed.push(name);
      return stub.refreshResults.get(name) ?? { ok: true, total: 1, added: 0, removed: 0 };
    }),
    shutdown: jest.fn(async () => undefined),
  })),
}));

import { McpClientProfile, McpClientCapability } from '../mcp-client-profile';

const ENV_KEYS = [
  'ENABLE_TOOL_ORCHESTRATOR',
  'TOOL_ORCHESTRATOR_URL',
  'TOOL_ORCHESTRATOR_NAMESPACES',
  'MCP_GATEWAY_URL',
  'MCP_GATEWAY_CONNECT_RETRIES',
  'MCP_GATEWAY_CONNECT_BACKOFF_MS',
  'MCP_AUTH_TOKEN',
];

function makeBit(config: Record<string, string> = {}) {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), trace: jest.fn() };
  const startup: Array<() => Promise<void>> = [];
  const bit: any = {
    serviceName: 'llm-bot',
    getLogger: () => logger,
    getConfig: (key: string) => config[key],
    onStartup: (fn: () => Promise<void>) => startup.push(fn),
    onShutdown: () => undefined,
  };
  McpClientProfile({ createRegistry: () => ({}) as any }).install(bit);
  return { bit, logger, mcp: bit.mcpClient as McpClientCapability, start: () => Promise.all(startup.map((f) => f())) };
}

/** The pre-Sprint-73 URL rule, for comparison in legacy mode. */
const oldUrl = (u: string) => (u.endsWith('/mcp') ? u : `${u}/mcp`);

const logged = (fn: jest.Mock, msg: string) => fn.mock.calls.filter((c) => c[0] === msg).map((c) => c[1]);

describe('McpClientProfile tool provider connections', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    process.env.ENABLE_TOOL_ORCHESTRATOR = 'true';
    process.env.MCP_GATEWAY_CONNECT_RETRIES = '2';
    process.env.MCP_GATEWAY_CONNECT_BACKOFF_MS = '100';
    stub.configs = [];
    stub.failing.clear();
    stub.toolIds.clear();
    stub.status.clear();
    stub.pending = 0;
    stub.maxPending = 0;
    stub.refreshResults.clear();
    stub.refreshed = [];
  });
  afterEach(() => {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  describe('legacy mode (variable unset or empty)', () => {
    it.each([
      [undefined, 'http://tool-orchestrator:3000/mcp'],
      ['http://tool-orchestrator:3030/mcp', 'http://tool-orchestrator:3030/mcp'],
      ['http://tool-orchestrator:3030', 'http://tool-orchestrator:3030/mcp'],
    ])('TOOL_ORCHESTRATOR_URL=%p opens one tool-orchestrator connection to the same URL as before', async (url, expected) => {
      if (url) process.env.TOOL_ORCHESTRATOR_URL = url;
      const { start, mcp } = makeBit();
      await start();
      expect(stub.configs).toHaveLength(1);
      expect(stub.configs[0]).toMatchObject({ name: 'tool-orchestrator', transport: 'sse', url: expected });
      expect(stub.configs[0].url).toBe(oldUrl(url ?? 'http://tool-orchestrator:3000/mcp'));
      expect(mcp.providers).toEqual(['tool-orchestrator']);
    });

    it.each(['', '   '])('treats TOOL_ORCHESTRATOR_NAMESPACES=%p as unset', async (value) => {
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = value;
      const { start } = makeBit();
      await start();
      expect(stub.configs.map((c) => [c.name, c.url])).toEqual([['tool-orchestrator', 'http://tool-orchestrator:3000/mcp']]);
    });

    it('fixes a trailing slash after /mcp (previously .../mcp//mcp)', async () => {
      process.env.TOOL_ORCHESTRATOR_URL = 'http://h:3030/mcp/';
      const { start } = makeBit();
      await start();
      expect(stub.configs[0].url).toBe('http://h:3030/mcp');
    });

    it('drops a path below /mcp with a warn instead of nesting /mcp', async () => {
      process.env.TOOL_ORCHESTRATOR_URL = 'http://h:3030/mcp/platform';
      const { start, logger } = makeBit();
      await start();
      expect(stub.configs[0].url).toBe('http://h:3030/mcp');
      expect(logged(logger.warn, 'bit.mcp_client.orchestrator_url_path_dropped')).toEqual([
        expect.objectContaining({ variable: 'TOOL_ORCHESTRATOR_URL', droppedPath: 'platform' }),
      ]);
    });
  });

  describe('namespace mode', () => {
    it('opens exactly one connection per valid namespace, in parallel, never root /mcp', async () => {
      process.env.TOOL_ORCHESTRATOR_URL = 'http://h:3030/mcp';
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = 'platform, Domain/Creative ,,platform/admin';
      const { start, logger, mcp } = makeBit();
      await start();
      expect(stub.configs.map((c) => [c.name, c.url])).toEqual([
        ['tool-orchestrator:platform', 'http://h:3030/mcp/platform'],
        ['tool-orchestrator:domain/creative', 'http://h:3030/mcp/domain/creative'],
      ]);
      expect(stub.configs.every((c) => c.transport === 'sse' && c.env['x-agent-name'] === 'llm-bot')).toBe(true);
      expect(stub.maxPending).toBe(2);
      expect(mcp.providers).toEqual(['tool-orchestrator:platform', 'tool-orchestrator:domain/creative']);
      expect(logged(logger.info, 'bit.mcp_client.namespace_collapsed')).toEqual([{ namespace: 'platform/admin', coveredBy: 'platform' }]);
      expect(logged(logger.info, 'bit.mcp_client.gateway_connected')).toEqual([
        { attempt: 1, server: 'tool-orchestrator:platform', namespace: 'platform' },
        { attempt: 1, server: 'tool-orchestrator:domain/creative', namespace: 'domain/creative' },
      ]);
    });

    it.each(['http://h:3030', 'http://h:3030/', 'http://h:3030/mcp', 'http://h:3030/mcp/'])(
      'builds http://h:3030/mcp/<ns> from TOOL_ORCHESTRATOR_URL=%s',
      async (url) => {
        process.env.TOOL_ORCHESTRATOR_URL = url;
        process.env.TOOL_ORCHESTRATOR_NAMESPACES = 'external';
        const { start } = makeBit();
        await start();
        expect(stub.configs.map((c) => c.url)).toEqual(['http://h:3030/mcp/external']);
      },
    );

    it('reads the namespace list from Bit config when the env var is unset', async () => {
      const { start } = makeBit({ TOOL_ORCHESTRATOR_NAMESPACES: 'platform' });
      await start();
      expect(stub.configs.map((c) => c.name)).toEqual(['tool-orchestrator:platform']);
    });

    it('keeps the other namespaces when one fails after its retries', async () => {
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = 'platform,domain';
      stub.failing.add('tool-orchestrator:domain');
      const { start, logger, mcp } = makeBit();
      await start();
      expect(stub.configs.filter((c) => c.name === 'tool-orchestrator:domain')).toHaveLength(2);
      expect(stub.configs.filter((c) => c.name === 'tool-orchestrator:platform')).toHaveLength(1);
      expect(logged(logger.error, 'bit.mcp_client.gateway_connect_failed')).toEqual([
        expect.objectContaining({ server: 'tool-orchestrator:domain', namespace: 'domain', attempts: 2 }),
      ]);
      expect(logged(logger.info, 'bit.mcp_client.namespaces_connected')).toEqual([
        { connected: ['platform'], failed: ['domain'], totalTools: 1 },
      ]);
      expect(mcp.providers).toEqual(['tool-orchestrator:platform', 'tool-orchestrator:domain']);
    });

    it('drops an invalid entry with an error log and connects the rest', async () => {
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = 'platform,bad ns!';
      const { start, logger } = makeBit();
      await start();
      expect(stub.configs.map((c) => c.name)).toEqual(['tool-orchestrator:platform']);
      expect(logged(logger.error, 'bit.mcp_client.namespace_rejected')).toEqual([
        expect.objectContaining({ variable: 'TOOL_ORCHESTRATOR_NAMESPACES', entry: 'bad ns!' }),
      ]);
    });

    it.each(['bad ns!', ',,', 'a//b, under_score'])('fails closed when no valid namespace remains (%p)', async (value) => {
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = value;
      const { start, logger, mcp } = makeBit();
      await expect(start()).resolves.toBeDefined();
      expect(stub.configs).toEqual([]);
      expect(mcp.providers).toEqual([]);
      expect(logged(logger.error, 'bit.mcp_client.namespaces_invalid')).toEqual([
        expect.objectContaining({ variable: 'TOOL_ORCHESTRATOR_NAMESPACES', value }),
      ]);
      await expect(mcp.refreshTools()).resolves.toEqual({ ok: false, error: 'no tool provider connected through a gateway URL' });
    });

    it('warns about a namespace that lists no tools and logs the distinct total', async () => {
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = 'platform,admin,typo';
      stub.toolIds.set('tool-orchestrator:platform', ['mcp:a', 'mcp:shared']);
      stub.toolIds.set('tool-orchestrator:admin', ['mcp:shared', 'mcp:b']);
      stub.toolIds.set('tool-orchestrator:typo', undefined);
      const { start, logger } = makeBit();
      await start();
      expect(logged(logger.warn, 'bit.mcp_client.namespace_no_tools')).toEqual([
        expect.objectContaining({ server: 'tool-orchestrator:typo', namespace: 'typo' }),
      ]);
      expect(logged(logger.info, 'bit.mcp_client.namespaces_connected')).toEqual([
        { connected: ['platform', 'admin', 'typo'], failed: [], totalTools: 3 },
      ]);
    });
  });

  describe('refreshTools (BL-005, D9)', () => {
    it('keeps the legacy single-provider result shape', async () => {
      const { start, mcp } = makeBit();
      await start();
      stub.refreshResults.set('tool-orchestrator', { ok: true, total: 7, added: 1, removed: 0 });
      await expect(mcp.refreshTools()).resolves.toEqual({ ok: true, total: 7, added: 1, removed: 0 });
      expect(stub.refreshed).toEqual(['tool-orchestrator']);
    });

    it('refreshes every namespace provider in parallel and aggregates distinct tool ids', async () => {
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = 'platform,admin';
      stub.toolIds.set('tool-orchestrator:platform', ['mcp:a', 'mcp:shared']);
      stub.toolIds.set('tool-orchestrator:admin', ['mcp:shared', 'mcp:b']);
      const { start, mcp, logger } = makeBit();
      await start();
      stub.refreshResults.set('tool-orchestrator:platform', { ok: true, total: 2, added: 1, removed: 1 });
      stub.refreshResults.set('tool-orchestrator:admin', { ok: true, total: 2, added: 0, removed: 0 });
      // platform swaps mcp:a for mcp:c during the refresh.
      const refreshing = mcp.refreshTools();
      stub.toolIds.set('tool-orchestrator:platform', ['mcp:c', 'mcp:shared']);
      await expect(refreshing).resolves.toEqual({
        ok: true,
        total: 3,
        added: 1,
        removed: 1,
        servers: {
          'tool-orchestrator:platform': { ok: true, total: 2, added: 1, removed: 1 },
          'tool-orchestrator:admin': { ok: true, total: 2, added: 0, removed: 0 },
        },
      });
      expect(stub.refreshed.sort()).toEqual(['tool-orchestrator:admin', 'tool-orchestrator:platform']);
      expect(logged(logger.info, 'bit.mcp_client.namespaces_refreshed')).toEqual([
        { ok: true, total: 3, added: 1, removed: 1, failed: [] },
      ]);
    });

    it('reports ok:false naming the failed provider, with the others still refreshed', async () => {
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = 'platform,domain';
      const { start, mcp } = makeBit();
      await start();
      stub.refreshResults.set('tool-orchestrator:domain', { ok: false, error: 'tools/list timed out' });
      const result = await mcp.refreshTools();
      expect(result).toMatchObject({ ok: false, error: 'tool-orchestrator:domain: tools/list timed out' });
      expect(result.servers).toEqual({
        'tool-orchestrator:platform': { ok: true, total: 1, added: 0, removed: 0 },
        'tool-orchestrator:domain': { ok: false, error: 'tools/list timed out' },
      });
      expect(stub.refreshed.sort()).toEqual(['tool-orchestrator:domain', 'tool-orchestrator:platform']);
    });

    it('aggregates for a single namespace too (servers field present)', async () => {
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = 'platform';
      const { start, mcp } = makeBit();
      await start();
      const result = await mcp.refreshTools();
      expect(result.ok).toBe(true);
      expect(Object.keys(result.servers ?? {})).toEqual(['tool-orchestrator:platform']);
    });
  });

  describe('tool-gateway mode (ENABLE_TOOL_ORCHESTRATOR not true)', () => {
    it('ignores the namespace list with one warn and uses MCP_GATEWAY_URL', async () => {
      process.env.ENABLE_TOOL_ORCHESTRATOR = 'false';
      process.env.TOOL_ORCHESTRATOR_NAMESPACES = 'platform,domain';
      const { start, logger, mcp } = makeBit({ MCP_GATEWAY_URL: 'http://tool-gateway:3000/mcp' });
      await start();
      expect(stub.configs.map((c) => [c.name, c.url])).toEqual([['tool-gateway', 'http://tool-gateway:3000/mcp']]);
      expect(logged(logger.warn, 'bit.mcp_client.namespaces_ignored')).toHaveLength(1);
      expect(mcp.providers).toEqual(['tool-gateway']);
    });
  });
});
