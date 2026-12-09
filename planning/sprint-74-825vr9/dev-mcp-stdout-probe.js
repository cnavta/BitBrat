#!/usr/bin/env node
/**
 * Sprint 74 (BL-005, BL-017): stdout probe for the dev MCP server.
 *
 * Starts the server the way an MCP client does (`node tools/brat/bin/dev-mcp.js --context local`,
 * real stdio), runs initialize and tools/list, stops it with SIGTERM, and fails when any stdout
 * line is not a JSON-RPC message. An MCP client reads stdout as the protocol: one log line there
 * ends the session ("Connection closed").
 *
 * It needs a build (`npm run build`), no network and no real token (a dummy is set).
 *
 * Usage: node planning/sprint-74-825vr9/dev-mcp-stdout-probe.js [repo root]
 * Exit code 0: only protocol lines on stdout. 1: anything else, with the offending lines.
 */
'use strict';
const path = require('path');
const { spawn } = require('child_process');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const TIMEOUT_MS = 60000;

const child = spawn(process.execPath, ['tools/brat/bin/dev-mcp.js', '--context', 'local'], {
  cwd: root,
  env: { ...process.env, MCP_DEV_TOKEN: 'probe-dummy-token', DEV_MCP_AUTH_TOKEN: 'probe-dummy-token' },
  stdio: ['pipe', 'pipe', 'pipe'],
});

const lines = [];
const waiting = new Map();
let buffer = '';
let stderrText = '';
let finished = false;

const isProtocol = (line) => {
  try { return JSON.parse(line)?.jsonrpc === '2.0'; } catch { return false; }
};

child.stdout.on('data', (data) => {
  buffer += data;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    lines.push(line);
    if (!isProtocol(line)) continue;
    const message = JSON.parse(line);
    if (waiting.has(message.id)) { waiting.get(message.id)(message); waiting.delete(message.id); }
  }
});
child.stderr.on('data', (data) => { stderrText += data; });

function fail(reason) {
  if (finished) return;
  finished = true;
  console.log(`dev-mcp stdout probe: FAIL, ${reason}`);
  const tail = stderrText.split('\n').filter(Boolean).slice(-6);
  if (tail.length) console.log(`  stderr (last lines):\n${tail.map((l) => `    ${l.slice(0, 200)}`).join('\n')}`);
  child.kill('SIGKILL');
  process.exitCode = 1;
}

const timer = setTimeout(() => fail(`no answer within ${TIMEOUT_MS} ms`), TIMEOUT_MS);
child.on('error', (error) => fail(`cannot start the server: ${error.message}`));
child.on('exit', (code, signal) => { if (!finished && waiting.size > 0) fail(`the server ended early (exit ${code ?? signal})`); });

const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
const request = (id, method, params) => new Promise((resolve) => { waiting.set(id, resolve); send({ jsonrpc: '2.0', id, method, params }); });

(async () => {
  const init = await request(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'sprint-74-probe', version: '0' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const list = await request(2, 'tools/list', {});
  child.kill('SIGTERM');
  const exit = await new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal)));
  clearTimeout(timer);
  if (finished) return;
  finished = true;
  if (buffer.length > 0) lines.push(buffer);

  const noise = lines.filter((line) => !isProtocol(line));
  const tools = list.result?.tools?.length ?? 0;
  console.log(JSON.stringify({
    server: init.result?.serverInfo?.name, tools, exit, stdoutLines: lines.length, nonProtocolLines: noise.length,
  }));
  for (const line of noise.slice(0, 10)) console.log(`  NOT PROTOCOL: ${line.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 160)}`);
  if (noise.length > 0 || tools === 0 || !init.result) {
    console.log('dev-mcp stdout probe: FAIL');
    process.exitCode = 1;
  } else {
    console.log('dev-mcp stdout probe: PASS');
  }
})().catch((error) => fail(error.message));
