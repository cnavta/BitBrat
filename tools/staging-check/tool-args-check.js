#!/usr/bin/env node
/**
 * Tool-argument check for an execution context (Sprint 74, BL-011).
 *
 * Sends one `@BitBrat` chat through api-gateway that the model can only answer by calling a tool
 * WITH an argument (the counter tool, read-only), waits for the reply, and prints the correlationId
 * and the read-only log query that shows which argument names tool-orchestrator received
 * (`toolArgsKeys`) for that correlationId. With --verify-logs it runs that query itself.
 *
 * Why: a reply alone does not show that a tool got its arguments. Until Sprint 71 every relayed
 * tool call arrived with `{}`, and chat checks still passed.
 *
 * It uses the compiled client the dev MCP `message.send` tool uses (`npm run build` first).
 * The token is read from the environment or `.mcp.json` and is never printed.
 *
 * Usage:
 *   node tools/staging-check/tool-args-check.js --context staging [options]
 *
 * See `usage()` below for the options and exit codes, and
 * documentation/guides/dev-mcp-messaging.md ("Staging Validation: Tool-Argument Check").
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { execFile } = require('child_process');

const EXIT = Object.freeze({
  OK: 0, // a reply arrived (and, with --verify-logs, argument names were logged)
  FAILED: 1, // could not connect, the gateway rejected the message, or another error
  USAGE: 2, // bad arguments, no token, or no build
  TIMEOUT: 3, // no reply within --timeout-ms
  NO_ARGUMENTS_LOGGED: 4, // --verify-logs: a reply arrived, but no logged tool call had arguments
});

const DEFAULTS = Object.freeze({
  context: 'staging',
  counter: 'staging-check-probe',
  timeoutMs: 120000,
});

const TOKEN_ENV_NAMES = ['DEV_MCP_AUTH_TOKEN', 'BITBRAT_AUTH_TOKEN'];
const MCP_SERVER_NAME = 'bitbrat-dev';
/** How far before the send time the log query starts: host and workstation clocks can differ. */
const LOG_SINCE_MARGIN_MS = 120000;

class UsageError extends Error {}

function usage() {
  return [
    'Usage: node tools/staging-check/tool-args-check.js --context <name> [options]',
    '',
    'Options:',
    `  --context <name>      Execution context (default: ${DEFAULTS.context}).`,
    '  --text <text>         Chat text. Must contain @BitBrat and should need a tool argument.',
    `  --counter <name>      Counter named in the default text (default: ${DEFAULTS.counter}).`,
    `  --timeout-ms <n>      How long to wait for the reply (default: ${DEFAULTS.timeoutMs}).`,
    '  --gateway-url <url>   api-gateway WebSocket URL. Skips the context lookup; needed inside a',
    '                        container (ws://api-gateway:3000/ws/v1) or when discovery fails.',
    '  --docker-host <host>  Docker host for the log query: ssh://user@host or "local".',
    '                        Default: the host of the context.',
    '  --verify-logs         After the reply, read tool-orchestrator\'s log (read-only) and fail',
    '                        unless a tool call for this correlationId logged argument names.',
    '  --help                Show this text.',
    '',
    `Token: ${TOKEN_ENV_NAMES.join(' or ')} in the environment, or the env of the "${MCP_SERVER_NAME}"`,
    'server in .mcp.json. It is never printed.',
    '',
    'Exit codes: 0 reply arrived; 1 failed; 2 usage, no token or no build; 3 no reply in time;',
    '            4 (--verify-logs) no logged tool call with arguments.',
  ].join('\n');
}

function parseArgs(argv) {
  const options = { ...DEFAULTS, text: undefined, textGiven: false, gatewayUrl: undefined, dockerHost: undefined, verifyLogs: false, help: false };
  const valueOptions = {
    '--context': 'context',
    '--text': 'text',
    '--counter': 'counter',
    '--timeout-ms': 'timeoutMs',
    '--gateway-url': 'gatewayUrl',
    '--docker-host': 'dockerHost',
  };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    if (name === '--help' || name === '-h') { options.help = true; continue; }
    if (name === '--verify-logs') { options.verifyLogs = true; continue; }
    const key = valueOptions[name];
    if (!key) throw new UsageError(`Unknown option: ${name}`);
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${name} needs a value`);
    options[key] = value;
  }
  if (options.help) return options;

  if (!/^[a-z0-9][a-z0-9-]*$/.test(options.context)) {
    throw new UsageError(`--context must be a context name (lower-case letters, digits, "-"): ${options.context}`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(options.counter)) {
    throw new UsageError(`--counter must be letters, digits, "-" or "_": ${options.counter}`);
  }
  const timeoutMs = Number(options.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new UsageError(`--timeout-ms must be a positive whole number: ${options.timeoutMs}`);
  }
  options.timeoutMs = timeoutMs;
  if (options.gatewayUrl !== undefined && !/^wss?:\/\//.test(options.gatewayUrl)) {
    throw new UsageError('--gateway-url must start with ws:// or wss://');
  }
  if (options.dockerHost !== undefined && options.dockerHost !== 'local' && !/^ssh:\/\/[^\s/]+$/.test(options.dockerHost)) {
    throw new UsageError('--docker-host must be "local" or ssh://user@host');
  }
  if (options.verifyLogs && options.gatewayUrl !== undefined && options.dockerHost === undefined) {
    // Without the context lookup the Docker host is not known.
    throw new UsageError('--verify-logs with --gateway-url also needs --docker-host');
  }
  options.textGiven = options.text !== undefined;
  if (!options.textGiven) {
    options.text = `@BitBrat please use your counter tool to get the current value of the counter named ${options.counter}`;
  } else if (!options.text.includes('@BitBrat')) {
    // event-router sends a chat without the mention to internal.router.dlq.v1: no reply would ever come.
    throw new UsageError('--text must mention @BitBrat, or the message is never answered');
  }
  return options;
}

/** A real token value: not empty and not an unexpanded ${PLACEHOLDER}. */
function usable(value) {
  return typeof value === 'string' && value.trim() !== '' && !/^\$\{.*\}$/.test(value.trim());
}

/**
 * The token and where it came from. The source is safe to print; the token is not.
 * Order: environment, then the bitbrat-dev server's env in <root>/.mcp.json.
 */
function resolveToken({ env, root, readFile = (p) => fs.readFileSync(p, 'utf8') }) {
  for (const name of TOKEN_ENV_NAMES) {
    if (usable(env[name])) return { token: env[name].trim(), source: `environment (${name})` };
  }
  const mcpJson = path.join(root, '.mcp.json');
  let text;
  try { text = readFile(mcpJson); } catch { text = undefined; }
  if (text !== undefined) {
    let serverEnv;
    try { serverEnv = JSON.parse(text)?.mcpServers?.[MCP_SERVER_NAME]?.env; } catch { serverEnv = undefined; }
    for (const name of TOKEN_ENV_NAMES) {
      if (usable(serverEnv?.[name])) return { token: serverEnv[name].trim(), source: `.mcp.json (${MCP_SERVER_NAME}, ${name})` };
    }
  }
  throw new UsageError(
    `No token. Set ${TOKEN_ENV_NAMES.join(' or ')}, or put it in the env of the "${MCP_SERVER_NAME}" server in ${mcpJson}.`,
  );
}

/** Replaces the token wherever it appears, so no error text or URL can carry it to the output. */
function redact(text, token) {
  return token ? String(text).split(token).join('[token]') : String(text);
}

/** The URL without credentials or query string (a ?token= must not be printed). */
function printableUrl(url) {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(not a URL)';
  }
}

/** The compiled brat modules. Loaded on demand: a missing build is a usage error, not a crash. */
function loadBuild(root) {
  const base = path.join(root, 'dist', 'tools', 'brat', 'src');
  if (!fs.existsSync(path.join(base, 'dev-mcp', 'api-gateway-client.js'))) {
    throw new UsageError(`No build in ${root} (dist/tools/brat/src). Run "npm install && npm run build" first.`);
  }
  const load = (p) => require(path.join(base, p));
  return {
    createClient: (o) => new (load('dev-mcp/api-gateway-client').ApiGatewayClient)(o),
    apiPreset: () => load('dev-mcp/tools/messaging').buildPlatformPreset('api'),
    resolveContext: (name) => new (load('context/context-resolver').ContextResolver)(root).resolve(name),
  };
}

/**
 * Where tool-orchestrator's log is read, and the command a person can paste.
 * dockerHost: "local", ssh://user@host, or undefined when it is not known (--gateway-url without
 * --docker-host): then the command is the one to run on the Docker host itself.
 */
function logQuery({ context, dockerHost, correlationId, sinceIso }) {
  const container = `bitbrat-${context}-tool-orchestrator-1`;
  const dockerLogs = `docker logs --since ${sinceIso} ${container} 2>&1`;
  const filter = `grep ${correlationId} | grep toolArgsKeys`;
  const ssh = dockerHost && dockerHost !== 'local' ? dockerHost.replace(/^ssh:\/\//, '') : undefined;
  return {
    container,
    ssh,
    command: ssh ? `ssh ${ssh} '${dockerLogs}' | ${filter}` : `${dockerLogs} | ${filter}`,
    where: ssh || dockerHost === 'local' ? undefined : `on the Docker host of context "${context}"`,
    loki: `{service="tool-orchestrator"} |= "${correlationId}" |= "toolArgsKeys"`,
  };
}

/** Reads the container log (read-only). Resolves with the log text. */
function readContainerLog({ ssh, container, sinceIso }) {
  const [file, args] = ssh
    ? ['ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', ssh, `docker logs --since ${sinceIso} ${container} 2>&1`]]
    : ['docker', ['logs', '--since', sinceIso, container]];
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 256 * 1024 * 1024, timeout: 60000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${file} failed: ${String(stderr || error.message).trim().split('\n')[0]}`));
      else resolve(`${stdout}\n${stderr}`);
    });
  });
}

/** The tool calls logged for one correlationId: [{ event, tool, toolArgsKeys }]. */
function toolCallsInLog(logText, correlationId) {
  const calls = [];
  for (const line of logText.split('\n')) {
    if (!line.includes(correlationId) || !line.includes('toolArgsKeys')) continue;
    let entry;
    try { entry = JSON.parse(line.slice(line.indexOf('{'))); } catch { continue; }
    if (entry.correlationId !== correlationId || !Array.isArray(entry.toolArgsKeys)) continue;
    calls.push({ event: entry.msg, tool: entry.toolId || entry.toolName, toolArgsKeys: entry.toolArgsKeys });
  }
  return calls;
}

const quietLogger = { debug() {}, info() {}, warn() {}, error() {}, child() { return quietLogger; } };

/**
 * Runs the check. Everything it touches comes in through `deps`, so tests replace the gateway
 * client, the context lookup and the log reader.
 * @returns {Promise<number>} the exit code
 */
async function run(argv, deps) {
  const secret = { token: undefined };
  try {
    return await check(argv, deps, secret);
  } catch (error) {
    deps.out(redact(`Error: ${error?.message || error}`, secret.token));
    return EXIT.FAILED;
  }
}

async function check(argv, deps, secret) {
  const { env, root, out, now = () => Date.now(), newId = randomUUID } = deps;
  let token;
  const say = (line = '') => out(redact(line, token));

  let options;
  let build;
  let tokenSource;
  try {
    options = parseArgs(argv);
    if (options.help) { say(usage()); return EXIT.OK; }
    ({ token, source: tokenSource } = resolveToken({ env, root, readFile: deps.readFile }));
    secret.token = token;
    build = (deps.loadBuild || loadBuild)(root);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    say(`Error: ${error.message}`);
    say();
    say(usage());
    return EXIT.USAGE;
  }

  let gatewayUrl = options.gatewayUrl;
  let dockerHost = options.dockerHost;
  let gatewaySource = '--gateway-url';
  if (!gatewayUrl) {
    try {
      const resolved = await build.resolveContext(options.context);
      gatewayUrl = resolved?.runtime?.gateway?.url;
      gatewaySource = `context "${options.context}"`;
      if (!dockerHost) dockerHost = resolved?.deployment?.docker?.host?.startsWith('ssh://') ? resolved.deployment.docker.host : 'local';
    } catch (error) {
      say(`Error: cannot resolve context "${options.context}": ${error.message}`);
      return EXIT.FAILED;
    }
    if (!gatewayUrl) {
      say(`Error: context "${options.context}" has no gateway URL. Pass --gateway-url.`);
      return EXIT.FAILED;
    }
  }

  say(`context:        ${options.context}`);
  say(`gateway:        ${printableUrl(gatewayUrl)} (from ${gatewaySource})`);
  say(`token:          from ${tokenSource}; not shown`);

  const client = build.createClient({ gatewayUrl, authToken: token, logger: quietLogger });
  // Builds older than Sprint 74 end the process on a connection error nobody listens to.
  if (typeof client.on === 'function') client.on('error', () => undefined);
  try {
    await client.connect();
  } catch (error) {
    say(`Error: cannot connect to the gateway: ${error.message}`);
    say('If the address is wrong (context host changed, or port discovery failed), pass --gateway-url.');
    return EXIT.FAILED;
  }

  const correlationId = newId();
  const sentAt = now();
  const sinceIso = new Date(sentAt - LOG_SINCE_MARGIN_MS).toISOString();
  say(`correlationId:  ${correlationId}`);
  say(`sent:           ${new Date(sentAt).toISOString()}`);
  say(`text:           ${options.text}`);

  let reply;
  try {
    const preset = build.apiPreset();
    reply = await client.sendMessage({
      type: 'chat.message.v1',
      payload: { text: options.text, connector: preset.connector, source: preset.source, identity: preset.identity, egress: preset.egress },
      metadata: { id: correlationId },
      waitForResponse: true,
      timeoutMs: options.timeoutMs,
    });
  } catch (error) {
    const timedOut = /timeout/i.test(error.message);
    say(`reply:          none after ${now() - sentAt} ms (${error.message})`);
    say(timedOut
      ? `RESULT: FAIL, no reply within ${options.timeoutMs} ms (exit ${EXIT.TIMEOUT})`
      : `RESULT: FAIL, the message was not answered (exit ${EXIT.FAILED})`);
    return timedOut ? EXIT.TIMEOUT : EXIT.FAILED;
  } finally {
    await Promise.resolve(client.disconnect()).catch(() => undefined);
  }
  if (!reply) {
    say(`reply:          none after ${now() - sentAt} ms`);
    say(`RESULT: FAIL, the message was not answered (exit ${EXIT.FAILED})`);
    return EXIT.FAILED;
  }

  const replyText = typeof reply.payload?.text === 'string' ? reply.payload.text : '';
  say(`reply:          arrived after ${now() - sentAt} ms (type ${reply.type}, source ${reply.metadata?.source ?? 'unknown'}, ${replyText.length} characters)`);
  if (options.textGiven) {
    say('reply names the counter: not checked (--text given)');
  } else {
    // Supporting evidence only: the model may phrase the reply without the name.
    say(`reply names the counter "${options.counter}": ${replyText.includes(options.counter) ? 'yes' : 'no'}`);
  }

  const query = logQuery({ context: options.context, dockerHost, correlationId, sinceIso });
  say();
  say(`Log query (read-only${query.where ? `, run ${query.where}` : ''}). It shows the argument names tool-orchestrator received:`);
  say(`  ${query.command}`);
  say(`  Loki: ${query.loki}`);
  say('  Expect a line with "toolArgsKeys":["name"] (the events are debug level).');

  if (!options.verifyLogs) {
    say();
    say(`RESULT: PASS, a reply arrived. Run the log query to see the arguments, or use --verify-logs (exit ${EXIT.OK})`);
    return EXIT.OK;
  }

  say();
  let calls;
  try {
    const logText = await (deps.readContainerLog || readContainerLog)({ ssh: query.ssh, container: query.container, sinceIso });
    calls = toolCallsInLog(logText, correlationId);
  } catch (error) {
    say(`Error: cannot read the log of ${query.container}: ${error.message}`);
    return EXIT.FAILED;
  }
  for (const call of calls) {
    say(`logged:         ${call.event} ${call.tool} toolArgsKeys ${JSON.stringify(call.toolArgsKeys)}`);
  }
  if (calls.some((call) => call.toolArgsKeys.length > 0)) {
    say(`RESULT: PASS, a reply arrived and a tool call received arguments (exit ${EXIT.OK})`);
    return EXIT.OK;
  }
  say(calls.length === 0
    ? 'logged:         no tool call with toolArgsKeys for this correlationId'
    : 'logged:         tool calls for this correlationId, all with an empty argument list');
  say('Possible causes: the model answered without a tool; tool-orchestrator is not at debug level');
  say('(brat fleet log tool-orchestrator --level debug); the deployed code is older than Sprint 74');
  say('(no correlationId on the event); or the arguments were lost on the way.');
  say(`RESULT: FAIL, no logged tool call with arguments (exit ${EXIT.NO_ARGUMENTS_LOGGED})`);
  return EXIT.NO_ARGUMENTS_LOGGED;
}

if (require.main === module) {
  run(process.argv.slice(2), {
    env: process.env,
    // STAGING_CHECK_ROOT: where dist/ is when the script runs outside a checkout (a container).
    root: process.env.STAGING_CHECK_ROOT || path.resolve(__dirname, '..', '..'),
    out: (line) => process.stdout.write(`${line}\n`),
  }).then(
    (code) => { process.exitCode = code; },
    () => { process.exitCode = EXIT.FAILED; }, // run() reports its own errors; this is a last resort
  );
}

module.exports = { EXIT, DEFAULTS, UsageError, usage, parseArgs, resolveToken, redact, printableUrl, logQuery, toolCallsInLog, run };
