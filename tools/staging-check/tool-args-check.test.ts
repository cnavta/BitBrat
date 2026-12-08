/**
 * Sprint 74 (BL-011): tools/staging-check/tool-args-check.js.
 *
 * The gateway client, the context lookup and the log reader are replaced through `deps`; one case
 * at the end runs the real ApiGatewayClient against a real WebSocket server.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AddressInfo } from 'net';
import { WebSocketServer } from 'ws';
import { ApiGatewayClient } from '../brat/src/dev-mcp/api-gateway-client';
import { buildPlatformPreset } from '../brat/src/dev-mcp/tools/messaging';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const check = require('./tool-args-check.js');
const { EXIT, parseArgs, resolveToken, logQuery, toolCallsInLog, redact, printableUrl, run } = check;

const TOKEN = 'tok-3f9a1c77d2e84b6fa0c5';
const CORRELATION_ID = '11111111-2222-4333-8444-555555555555';
const SENT_AT = Date.parse('2026-12-08T12:00:00.000Z');

interface Harness {
  deps: any;
  lines: string[];
  output: () => string;
  sent: any[];
  clientOptions: any[];
  resolveContext: jest.Mock;
  readContainerLog: jest.Mock;
  disconnect: jest.Mock;
}

/** A run() environment with a gateway that answers, unless `sendMessage`/`connect` say otherwise. */
function harness(over: {
  env?: Record<string, string>;
  sendMessage?: (frame: any) => Promise<any>;
  connect?: () => Promise<void>;
  context?: any;
  log?: string | Error;
} = {}): Harness {
  const lines: string[] = [];
  const sent: any[] = [];
  const clientOptions: any[] = [];
  const disconnect = jest.fn(async () => undefined);
  const resolveContext = jest.fn(async () => over.context ?? {
    runtime: { gateway: { url: 'ws://gateway.from-context.test:3021/ws/v1' } },
    deployment: { docker: { host: 'ssh://root@docker.from-context.test' } },
  });
  const readContainerLog = jest.fn(async () => {
    if (over.log instanceof Error) throw over.log;
    return over.log ?? '';
  });
  let clock = SENT_AT;
  const deps = {
    env: over.env ?? { DEV_MCP_AUTH_TOKEN: TOKEN },
    root: '/repo',
    out: (line: string) => lines.push(line),
    now: () => { const t = clock; clock += 1500; return t; },
    newId: () => CORRELATION_ID,
    readFile: () => { throw new Error('ENOENT'); },
    readContainerLog,
    loadBuild: () => ({
      createClient: (options: any) => {
        clientOptions.push(options);
        return {
          connect: over.connect ?? (async () => undefined),
          disconnect,
          sendMessage: async (frame: any) => {
            sent.push(frame);
            if (over.sendMessage) return over.sendMessage(frame);
            return {
              type: 'chat.message.received',
              payload: { text: 'The counter `staging-check-probe` is currently `0`.' },
              metadata: { id: frame.metadata.id, source: 'llm-bot' },
            };
          },
        };
      },
      apiPreset: () => buildPlatformPreset('api'),
      resolveContext,
    }),
  };
  return { deps, lines, output: () => lines.join('\n'), sent, clientOptions, resolveContext, readContainerLog, disconnect };
}

const namespaceLine = (keys: string[], correlationId = CORRELATION_ID) => JSON.stringify({
  ts: '2026-12-08T12:00:02.000Z', service: 'tool-orchestrator', level: 'debug', severity: 'DEBUG',
  msg: 'mcp_server.tool_execution_via_namespace_endpoint', toolId: 'mcp:counter.get', correlationId,
  hasMeta: true, hasArgs: keys.length > 0, toolArgsKeys: keys,
});

describe('tool-args-check: arguments', () => {
  it('uses the defaults: staging, the counter prompt with @BitBrat, 120 s', () => {
    expect(parseArgs([])).toMatchObject({
      context: 'staging',
      timeoutMs: 120000,
      verifyLogs: false,
      textGiven: false,
      text: '@BitBrat please use your counter tool to get the current value of the counter named staging-check-probe',
    });
  });

  it('reads every option', () => {
    expect(parseArgs([
      '--context', 'agent-dev-x1', '--text', 'hey @BitBrat roll a d20', '--timeout-ms', '5000',
      '--gateway-url', 'ws://api-gateway:3000/ws/v1', '--docker-host', 'ssh://root@host.test', '--verify-logs',
    ])).toMatchObject({
      context: 'agent-dev-x1', text: 'hey @BitBrat roll a d20', textGiven: true, timeoutMs: 5000,
      gatewayUrl: 'ws://api-gateway:3000/ws/v1', dockerHost: 'ssh://root@host.test', verifyLogs: true,
    });
  });

  it('puts --counter into the default text', () => {
    expect(parseArgs(['--counter', 'probe_2']).text).toMatch(/counter named probe_2$/);
  });

  it.each([
    [['--nope'], /Unknown option: --nope/],
    [['--context'], /--context needs a value/],
    [['--context', '--verify-logs'], /--context needs a value/],
    [['--context', 'Staging;rm'], /--context must be a context name/],
    [['--counter', 'a b'], /--counter must be/],
    [['--timeout-ms', 'soon'], /--timeout-ms must be a positive whole number/],
    [['--timeout-ms', '0'], /--timeout-ms must be a positive whole number/],
    [['--timeout-ms', '1.5'], /--timeout-ms must be a positive whole number/],
    [['--text', 'what is the counter?'], /must mention @BitBrat/],
    [['--gateway-url', 'http://gateway/ws'], /--gateway-url must start with ws/],
    [['--docker-host', 'root@host'], /--docker-host must be/],
    [['--verify-logs', '--gateway-url', 'ws://api-gateway:3000/ws/v1'], /also needs --docker-host/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv as string[])).toThrow(message as RegExp);
  });

  it('exits 2 with the reason and the usage text, before any connection', async () => {
    const h = harness();
    expect(await run(['--timeout-ms', 'soon'], h.deps)).toBe(EXIT.USAGE);
    expect(h.output()).toContain('Error: --timeout-ms must be a positive whole number: soon');
    expect(h.output()).toContain('Usage: node tools/staging-check/tool-args-check.js');
    expect(h.clientOptions).toHaveLength(0);
  });

  it('prints the usage text and exits 0 for --help, without needing a token', async () => {
    const h = harness({ env: {} });
    expect(await run(['--help'], h.deps)).toBe(EXIT.OK);
    expect(h.output()).toContain('Exit codes:');
  });
});

describe('tool-args-check: token', () => {
  const mcpJson = (env: Record<string, string>) => () => JSON.stringify({ mcpServers: { 'bitbrat-dev': { env } } });

  it('takes DEV_MCP_AUTH_TOKEN, then BITBRAT_AUTH_TOKEN, from the environment before .mcp.json', () => {
    const readFile = mcpJson({ DEV_MCP_AUTH_TOKEN: 'from-file' });
    expect(resolveToken({ env: { DEV_MCP_AUTH_TOKEN: 'a', BITBRAT_AUTH_TOKEN: 'b' }, root: '/repo', readFile }))
      .toEqual({ token: 'a', source: 'environment (DEV_MCP_AUTH_TOKEN)' });
    expect(resolveToken({ env: { BITBRAT_AUTH_TOKEN: 'b' }, root: '/repo', readFile }))
      .toEqual({ token: 'b', source: 'environment (BITBRAT_AUTH_TOKEN)' });
  });

  it('falls back to the bitbrat-dev server env in <root>/.mcp.json', () => {
    const read = jest.fn(mcpJson({ MCP_DEV_TOKEN: 'other', DEV_MCP_AUTH_TOKEN: 'from-file' }));
    expect(resolveToken({ env: {}, root: '/repo', readFile: read }))
      .toEqual({ token: 'from-file', source: '.mcp.json (bitbrat-dev, DEV_MCP_AUTH_TOKEN)' });
    expect(read).toHaveBeenCalledWith(path.join('/repo', '.mcp.json'));
  });

  it('does not accept an empty value or an unexpanded ${PLACEHOLDER}', () => {
    const readFile = mcpJson({ DEV_MCP_AUTH_TOKEN: '${DEV_MCP_AUTH_TOKEN}' });
    expect(() => resolveToken({ env: { DEV_MCP_AUTH_TOKEN: '  ' }, root: '/repo', readFile })).toThrow(/No token/);
  });

  it.each([
    ['no .mcp.json', () => { throw new Error('ENOENT'); }],
    ['a .mcp.json that is not JSON', () => '{ not json'],
    ['a .mcp.json without the server', () => JSON.stringify({ mcpServers: {} })],
  ])('exits 2 and says where a token can come from (%s)', async (_name, readFile) => {
    const h = harness({ env: {} });
    h.deps.readFile = readFile;
    expect(await run([], h.deps)).toBe(EXIT.USAGE);
    expect(h.lines[0]).toBe(
      `Error: No token. Set DEV_MCP_AUTH_TOKEN or BITBRAT_AUTH_TOKEN, or put it in the env of the "bitbrat-dev" server in ${path.join('/repo', '.mcp.json')}.`,
    );
    expect(h.clientOptions).toHaveLength(0);
  });
});

describe('tool-args-check: the chat round trip', () => {
  it('exits 0 when a reply arrives, and prints the correlationId and the log query for it', async () => {
    const h = harness();
    expect(await run(['--context', 'staging'], h.deps)).toBe(EXIT.OK);

    const out = h.output();
    expect(out).toContain(`correlationId:  ${CORRELATION_ID}`);
    expect(out).toContain('reply:          arrived after 1500 ms (type chat.message.received, source llm-bot, 51 characters)');
    expect(out).toContain('reply names the counter "staging-check-probe": yes');
    // The query: read-only, the context's Docker host, two minutes before the send time.
    expect(out).toContain(
      `  ssh root@docker.from-context.test 'docker logs --since 2026-12-08T11:58:00.000Z bitbrat-staging-tool-orchestrator-1 2>&1' | grep ${CORRELATION_ID} | grep toolArgsKeys`,
    );
    expect(out).toContain(`  Loki: {service="tool-orchestrator"} |= "${CORRELATION_ID}" |= "toolArgsKeys"`);
    expect(h.lines[h.lines.length - 1]).toMatch(/^RESULT: PASS, a reply arrived\./);
    expect(h.readContainerLog).not.toHaveBeenCalled();
    expect(h.disconnect).toHaveBeenCalledTimes(1);
  });

  it('takes the gateway URL from the context, and sends the chat the way dev MCP message.send does', async () => {
    const h = harness();
    await run(['--context', 'staging', '--timeout-ms', '9000'], h.deps);

    expect(h.resolveContext).toHaveBeenCalledWith('staging');
    expect(h.clientOptions[0]).toMatchObject({ gatewayUrl: 'ws://gateway.from-context.test:3021/ws/v1', authToken: TOKEN });
    const preset = buildPlatformPreset('api');
    expect(h.sent).toEqual([{
      type: 'chat.message.v1',
      payload: {
        text: '@BitBrat please use your counter tool to get the current value of the counter named staging-check-probe',
        connector: preset.connector, source: preset.source, identity: preset.identity, egress: preset.egress,
      },
      metadata: { id: CORRELATION_ID },
      waitForResponse: true,
      timeoutMs: 9000,
    }]);
  });

  it('uses --gateway-url without a context lookup, and says where to run the query', async () => {
    const h = harness();
    expect(await run(['--gateway-url', 'ws://api-gateway:3000/ws/v1'], h.deps)).toBe(EXIT.OK);

    expect(h.resolveContext).not.toHaveBeenCalled();
    expect(h.clientOptions[0].gatewayUrl).toBe('ws://api-gateway:3000/ws/v1');
    expect(h.output()).toContain('Log query (read-only, run on the Docker host of context "staging").');
    expect(h.output()).toContain(
      `  docker logs --since 2026-12-08T11:58:00.000Z bitbrat-staging-tool-orchestrator-1 2>&1 | grep ${CORRELATION_ID} | grep toolArgsKeys`,
    );
  });

  it('exits 3 when no reply arrives in time', async () => {
    const h = harness({ sendMessage: async () => { throw new Error('Response timeout after 9000ms'); } });
    expect(await run(['--timeout-ms', '9000'], h.deps)).toBe(EXIT.TIMEOUT);
    expect(h.lines[h.lines.length - 1]).toBe('RESULT: FAIL, no reply within 9000 ms (exit 3)');
    expect(h.output()).toContain(`correlationId:  ${CORRELATION_ID}`); // still needed to look for the message
    expect(h.disconnect).toHaveBeenCalledTimes(1);
  });

  it('exits 1 when the gateway rejects the message or the connection drops', async () => {
    const h = harness({ sendMessage: async () => { throw new Error('api-gateway rejected the frame: Unauthorized'); } });
    expect(await run([], h.deps)).toBe(EXIT.FAILED);
    expect(h.output()).toContain('reply:          none after 1500 ms (api-gateway rejected the frame: Unauthorized)');
  });

  it('exits 1 when it cannot connect, and points to --gateway-url', async () => {
    const h = harness({ connect: async () => { throw new Error('getaddrinfo ENOTFOUND gateway.from-context.test'); } });
    expect(await run([], h.deps)).toBe(EXIT.FAILED);
    expect(h.output()).toContain('Error: cannot connect to the gateway: getaddrinfo ENOTFOUND gateway.from-context.test');
    expect(h.output()).toContain('pass --gateway-url');
    expect(h.sent).toHaveLength(0);
  });

  it('exits 1 when the context cannot be resolved', async () => {
    const h = harness();
    h.resolveContext.mockRejectedValueOnce(new Error("Context 'nope' not found"));
    expect(await run(['--context', 'nope'], h.deps)).toBe(EXIT.FAILED);
    expect(h.output()).toContain(`Error: cannot resolve context "nope": Context 'nope' not found`);
  });

  it('exits 2 when there is no build', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-args-check-'));
    try {
      const h = harness();
      delete h.deps.loadBuild; // the real loader
      h.deps.root = root;
      expect(await run([], h.deps)).toBe(EXIT.USAGE);
      expect(h.lines[0]).toBe(`Error: No build in ${root} (dist/tools/brat/src). Run "npm install && npm run build" first.`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('tool-args-check: the token is never printed', () => {
  const runs: Array<[string, string[], Parameters<typeof harness>[0]]> = [
    ['a reply', [], {}],
    ['a timeout', [], { sendMessage: async () => { throw new Error('Response timeout after 120000ms'); } }],
    ['an error text that quotes the header', [], { sendMessage: async () => { throw new Error(`bad header "Authorization: Bearer ${TOKEN}"`); } }],
    ['a connect error that quotes the token', [], { connect: async () => { throw new Error(`401 for token ${TOKEN}`); } }],
    ['a gateway URL with ?token=', ['--gateway-url', `ws://api-gateway:3000/ws/v1?token=${TOKEN}`], {}],
    ['a log that contains the token', ['--verify-logs'], { log: `${namespaceLine(['name'])}\nleak ${TOKEN}` }],
    ['a log reader error that quotes the token', ['--verify-logs'], { log: new Error(`ssh failed: ${TOKEN}`) }],
    ['a usage error', ['--nope'], {}],
    ['the token in .mcp.json', [], { env: {} }],
  ];

  it.each(runs)('with %s', async (name, argv, over) => {
    const h = harness(over);
    if (name === 'the token in .mcp.json') {
      h.deps.readFile = () => JSON.stringify({ mcpServers: { 'bitbrat-dev': { env: { DEV_MCP_AUTH_TOKEN: TOKEN } } } });
    }
    await run(argv, h.deps);
    expect(h.lines.length).toBeGreaterThan(0);
    expect(h.output()).not.toContain(TOKEN);
  });

  it('an unexpected error is reported without the token and exits 1', async () => {
    const h = harness();
    h.deps.loadBuild = () => { throw new TypeError(`cannot load with ${TOKEN}`); };
    expect(await run([], h.deps)).toBe(EXIT.FAILED);
    expect(h.output()).toBe('Error: cannot load with [token]');
  });

  it('says where the token came from', async () => {
    const h = harness();
    await run([], h.deps);
    expect(h.output()).toContain('token:          from environment (DEV_MCP_AUTH_TOKEN); not shown');
  });

  it('redact() and printableUrl() remove it', () => {
    expect(redact(`a ${TOKEN} b ${TOKEN}`, TOKEN)).toBe('a [token] b [token]');
    expect(redact('nothing to hide', undefined)).toBe('nothing to hide');
    expect(printableUrl(`ws://user:${TOKEN}@host:3021/ws/v1?token=${TOKEN}`)).toBe('ws://host:3021/ws/v1');
  });
});

describe('tool-args-check: --verify-logs', () => {
  it('exits 0 when a tool call for the correlationId logged argument names, and reads the log read-only', async () => {
    const h = harness({ log: [namespaceLine(['name'], 'another-request'), 'not json', namespaceLine(['name'])].join('\n') });
    expect(await run(['--verify-logs'], h.deps)).toBe(EXIT.OK);

    expect(h.readContainerLog).toHaveBeenCalledWith({
      ssh: 'root@docker.from-context.test',
      container: 'bitbrat-staging-tool-orchestrator-1',
      sinceIso: '2026-12-08T11:58:00.000Z',
    });
    expect(h.output()).toContain('logged:         mcp_server.tool_execution_via_namespace_endpoint mcp:counter.get toolArgsKeys ["name"]');
    expect(h.lines[h.lines.length - 1]).toBe('RESULT: PASS, a reply arrived and a tool call received arguments (exit 0)');
  });

  it('exits 4 when the tool call arrived without arguments (the Sprint 71 defect)', async () => {
    const h = harness({ log: namespaceLine([]) });
    expect(await run(['--verify-logs'], h.deps)).toBe(EXIT.NO_ARGUMENTS_LOGGED);
    expect(h.output()).toContain('toolArgsKeys []');
    expect(h.output()).toContain('tool calls for this correlationId, all with an empty argument list');
  });

  it('exits 4 when no tool call was logged for the correlationId, and lists the possible causes', async () => {
    const h = harness({ log: namespaceLine(['name'], 'another-request') });
    expect(await run(['--verify-logs'], h.deps)).toBe(EXIT.NO_ARGUMENTS_LOGGED);
    expect(h.output()).toContain('no tool call with toolArgsKeys for this correlationId');
    expect(h.output()).toContain('brat fleet log tool-orchestrator --level debug');
  });

  it('exits 1 when the log cannot be read', async () => {
    const h = harness({ log: new Error('ssh failed: Connection timed out') });
    expect(await run(['--verify-logs'], h.deps)).toBe(EXIT.FAILED);
    expect(h.output()).toContain('Error: cannot read the log of bitbrat-staging-tool-orchestrator-1: ssh failed: Connection timed out');
  });

  it('reads a local context with docker, without ssh', async () => {
    const h = harness({ context: { runtime: { gateway: { url: 'ws://localhost:3004/ws/v1' } }, deployment: { docker: { host: 'unix:///var/run/docker.sock' } } }, log: namespaceLine(['name']) });
    expect(await run(['--context', 'local', '--verify-logs'], h.deps)).toBe(EXIT.OK);
    expect(h.readContainerLog).toHaveBeenCalledWith(expect.objectContaining({ ssh: undefined, container: 'bitbrat-local-tool-orchestrator-1' }));
  });

  it('toolCallsInLog() reads all three events and ignores lines of other requests', () => {
    const line = (o: object) => JSON.stringify({ level: 'debug', correlationId: CORRELATION_ID, ...o });
    const log = [
      line({ msg: 'mcp_server.tool_call.raw_params', toolId: 'mcp:a', toolArgsKeys: ['x', 'y'] }),
      `2026-12-08T12:00:00Z ${line({ msg: 'mcp_server.tool_handler_invoked', toolName: 'bit.info', toolArgsKeys: [] })}`,
      line({ msg: 'mcp_operation.started', operation: 'tool:mcp:a' }), // no toolArgsKeys
      line({ msg: 'mcp_server.tool_call.raw_params', toolId: 'mcp:b', toolArgsKeys: ['z'], correlationId: 'other' }),
      `${CORRELATION_ID} toolArgsKeys but not JSON`,
    ].join('\n');
    expect(toolCallsInLog(log, CORRELATION_ID)).toEqual([
      { event: 'mcp_server.tool_call.raw_params', tool: 'mcp:a', toolArgsKeys: ['x', 'y'] },
      { event: 'mcp_server.tool_handler_invoked', tool: 'bit.info', toolArgsKeys: [] },
    ]);
  });

  it('logQuery() names the container of the context', () => {
    expect(logQuery({ context: 'local', dockerHost: 'local', correlationId: 'c', sinceIso: 't' })).toMatchObject({
      container: 'bitbrat-local-tool-orchestrator-1', ssh: undefined, where: undefined,
      command: 'docker logs --since t bitbrat-local-tool-orchestrator-1 2>&1 | grep c | grep toolArgsKeys',
    });
  });
});

describe('tool-args-check: with the real ApiGatewayClient and a real WebSocket server', () => {
  let server: WebSocketServer;
  const seen: { authorization?: string; frames: any[] } = { frames: [] };

  beforeAll(async () => {
    server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    server.on('connection', (socket, request) => {
      seen.authorization = request.headers.authorization;
      socket.on('message', (data) => {
        const frame = JSON.parse(String(data));
        seen.frames.push(frame);
        if (frame.payload.text.includes('stay silent')) return;
        socket.send(JSON.stringify({
          type: 'chat.message.received',
          payload: { text: 'staging-check-probe is 0' },
          metadata: { id: frame.metadata.id, source: 'llm-bot' },
        }));
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const realDeps = (lines: string[]) => ({
    env: { DEV_MCP_AUTH_TOKEN: TOKEN },
    root: '/repo',
    out: (line: string) => lines.push(line),
    loadBuild: () => ({
      createClient: (options: any) => new ApiGatewayClient(options),
      apiPreset: () => buildPlatformPreset('api'),
      resolveContext: async () => { throw new Error('not used'); },
    }),
  });
  const url = () => `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws/v1`;

  it('authenticates with the token, gets the reply for its correlationId, exits 0', async () => {
    const lines: string[] = [];
    expect(await run(['--gateway-url', url()], realDeps(lines))).toBe(EXIT.OK);

    expect(seen.authorization).toBe(`Bearer ${TOKEN}`);
    const frame = seen.frames[seen.frames.length - 1];
    expect(frame.type).toBe('chat.message.v1');
    expect(lines.join('\n')).toContain(`correlationId:  ${frame.metadata.id}`);
    expect(lines.join('\n')).toContain('reply names the counter "staging-check-probe": yes');
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('exits 3 when the server never answers', async () => {
    const lines: string[] = [];
    const code = await run(['--gateway-url', url(), '--text', '@BitBrat stay silent', '--timeout-ms', '300'], realDeps(lines));
    expect(code).toBe(EXIT.TIMEOUT);
    expect(lines[lines.length - 1]).toBe('RESULT: FAIL, no reply within 300 ms (exit 3)');
  });

  it('exits 1 when nothing listens at the address', async () => {
    const lines: string[] = [];
    expect(await run(['--gateway-url', 'ws://127.0.0.1:1/ws/v1'], realDeps(lines))).toBe(EXIT.FAILED);
    expect(lines.join('\n')).toContain('Error: cannot connect to the gateway:');
  });
});
