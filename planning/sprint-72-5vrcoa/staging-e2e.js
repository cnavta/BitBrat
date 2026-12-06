#!/usr/bin/env node
/**
 * Sprint 72 (BL-017): staging end-to-end helper. Uses the compiled entry-point code (the shared
 * import-request helper and ApiGatewayClient), so the requests are exactly what `brat tool import` and
 * dev MCP `mcp.import` send. Tokens are read from files and never printed.
 *
 * Usage (after `npm run build`):
 *   node planning/sprint-72-5vrcoa/staging-e2e.js import --server ext-fixture --url http://ext-fixture:8080/mcp \
 *        [--filter a,b] [--roles r] [--secret-ref EXTERNAL_MCP_X] [--remove] [--transport stdio] \
 *        [--token-file f | --anonymous] [--user-id brat-dev-mcp:x] [--timeout 60000]
 *   node planning/sprint-72-5vrcoa/staging-e2e.js inject --token-file f | --anonymous [--user-id brat-dev-mcp:x]
 *   node planning/sprint-72-5vrcoa/staging-e2e.js chat --text '@BitBrat ...' [--timeout 120000]
 *   node planning/sprint-72-5vrcoa/staging-e2e.js raw --payload '<McpImportRequestPayloadV1 JSON>'   (no client-side
 *        validation, to test tool-orchestrator's own checks) [--token-file f | --anonymous]
 *   node planning/sprint-72-5vrcoa/staging-e2e.js devmcp --server s --url u [--filter a,b] [--secret-ref X] [--remove]
 *        (the dev MCP mcp.import handler; --gateway-url is handed to its resolver hook; token from BITBRAT_API_TOKEN)
 *   node planning/sprint-72-5vrcoa/staging-e2e.js exec --tool mcp:ext-fixture/echo --args '{"text":"hi"}'
 *        [--orchestrator-url http://tool-orchestrator:3000] [--model reflex] [--roles r]
 * Common: [--context staging] [--gateway-url ws://host:port/ws/v1]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const [command, ...rest] = process.argv.slice(2);
const has = (name) => rest.includes(name);
const arg = (name, def) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : def; };
// E2E_ROOT: run inside a staging container with the compiled dist mounted (the workstation's node cannot
// reach LAN hosts, REQ-028); default: this repository.
const repoRoot = process.env.E2E_ROOT || path.resolve(__dirname, '../..');
const dist = (p) => require(path.join(repoRoot, 'dist/tools/brat/src', p));
const { ApiGatewayClient } = dist('dev-mcp/api-gateway-client');
const helper = dist('business/mcp-import-request');
const quiet = { debug() {}, info() {}, warn() {}, error() {}, child() { return quiet; } };

async function gatewayUrl() {
  if (arg('--gateway-url')) return arg('--gateway-url');
  let last;
  for (let i = 0; i < 3; i++) {
    const { ContextResolver } = dist('context/context-resolver');
    const url = (await new ContextResolver(repoRoot).resolve(arg('--context', 'staging'))).runtime.gateway.url;
    if (url && !url.includes(':3004/')) return url; // 3004 is the fallback when discovery failed
    last = url;
  }
  return last;
}

function token() {
  if (has('--anonymous')) return undefined;
  if (process.env.E2E_API_TOKEN) return process.env.E2E_API_TOKEN;
  const file = arg('--token-file');
  if (!file) { console.error('--token-file, E2E_API_TOKEN or --anonymous required'); process.exit(2); }
  return fs.readFileSync(file, 'utf8').trim();
}

(async () => {
  const url = await gatewayUrl();
  console.log(JSON.stringify({ gatewayUrl: url, authenticated: !has('--anonymous') }));
  const createClient = (o) => new ApiGatewayClient({ ...o, ...(arg('--user-id') && { userId: arg('--user-id') }), logger: quiet });

  if (command === 'import') {
    const payload = arg('--transport') === 'stdio'
      ? { action: 'import', serverName: arg('--server'), transport: 'stdio', url: arg('--url'), client: { source: 'brat-cli' } }
      : helper.buildImportPayload({
        serverName: arg('--server'),
        url: arg('--url'),
        toolFilter: helper.splitList(arg('--filter')),
        requiredRoles: helper.splitList(arg('--roles')),
        secretRef: arg('--secret-ref'),
        remove: has('--remove'),
        clientSource: 'brat-cli',
      });
    const result = await helper.sendMcpImportRequest({
      gatewayUrl: url, authToken: token(), payload, createClient, timeoutMs: Number(arg('--timeout', '60000')),
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'inject') {
    const client = createClient({ gatewayUrl: url, authToken: token() });
    await client.connect();
    const correlationId = randomUUID();
    try {
      const reply = await client.sendEvent({
        event: {
          correlationId,
          type: 'mcp.import.requested.v1',
          payload: { serverName: 'ext-injected', transport: 'streamable-http', url: 'http://ext-fixture:8080/mcp' },
          identity: { external: { id: 'someone-else', platform: 'twitch' } },
        },
        waitForResponse: true,
        timeoutMs: Number(arg('--timeout', '20000')),
      });
      console.log(JSON.stringify({ correlationId, status: 'reply', type: reply?.type, payload: reply?.payload }, null, 2));
    } catch (err) {
      console.log(JSON.stringify({ correlationId, status: 'rejected', message: err.message }, null, 2));
    } finally {
      await client.disconnect().catch(() => undefined);
    }
    return;
  }

  if (command === 'raw') {
    const result = await helper.sendMcpImportRequest({
      gatewayUrl: url, authToken: token(), payload: JSON.parse(arg('--payload')), createClient,
      timeoutMs: Number(arg('--timeout', '60000')),
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'devmcp') {
    const messaging = dist('dev-mcp/tools/messaging');
    const { mcpImportTool } = dist('dev-mcp/tools/mcp-import');
    // Only the address lookup is replaced (the container cannot run ContextResolver's SSH discovery);
    // the URL itself comes from ContextResolver on the workstation (see the request log).
    messaging.setGatewayUrlResolver(async () => url);
    const result = await mcpImportTool.handler({
      context: arg('--context', 'staging'),
      action: has('--remove') ? 'remove' : 'import',
      serverName: arg('--server'),
      url: arg('--url'),
      toolFilter: helper.splitList(arg('--filter')),
      secretRef: arg('--secret-ref'),
      timeoutMs: Number(arg('--timeout', '60000')),
    }, undefined);
    console.log(JSON.stringify({ isError: !!result.isError, text: result.content.map((c) => c.text) }, null, 2));
    return;
  }

  if (command === 'exec') {
    const tool = arg('--tool');
    const base = arg('--orchestrator-url', 'http://tool-orchestrator:3000');
    const started = Date.now();
    const res = await fetch(`${base}/v1/tools/${encodeURIComponent(tool)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer s72-e2e', // the endpoint checks the scheme only
        'x-model-id': arg('--model', 'reflex'),
        'x-user-id': 'sprint72-e2e',
        ...(arg('--roles') && { 'x-roles': arg('--roles') }),
      },
      body: JSON.stringify({ arguments: JSON.parse(arg('--args', '{}')) }),
    });
    console.log(JSON.stringify({ tool, httpStatus: res.status, ms: Date.now() - started, body: await res.json().catch(() => null) }, null, 2));
    return;
  }

  if (command === 'chat') {
    const text = arg('--text', '');
    if (!text.includes('@BitBrat')) { console.error('--text must mention @BitBrat'); process.exit(2); }
    const client = new ApiGatewayClient({ gatewayUrl: url, userId: 'brat-chat:s72-e2e', logger: quiet });
    await client.connect();
    const correlationId = randomUUID();
    const started = Date.now();
    try {
      const reply = await client.sendMessage({
        type: 'chat.message.send', payload: { text }, metadata: { id: correlationId },
        waitForResponse: true, timeoutMs: Number(arg('--timeout', '120000')),
      });
      console.log(JSON.stringify({ correlationId, ms: Date.now() - started, type: reply?.type, source: reply?.metadata?.source }, null, 2));
    } catch (err) {
      console.log(JSON.stringify({ correlationId, status: 'error', message: err.message }, null, 2));
    } finally {
      await client.disconnect().catch(() => undefined);
    }
    return;
  }

  console.error('command must be import, raw, devmcp, exec, inject or chat');
  process.exit(2);
})().catch((err) => { console.error(err.message); process.exit(1); });
