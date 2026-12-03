#!/usr/bin/env node
/**
 * Sprint 71 (BL-016, scenario 8): one chat round trip against an execution context, the same way the
 * dev MCP `message_send` tool does it (compiled ApiGatewayClient + the `api` platform preset), for
 * sessions where the bitbrat-dev MCP server is not connected.
 *
 * The gateway URL comes from the context (ContextResolver). The token comes from DEV_MCP_AUTH_TOKEN
 * (or BITBRAT_AUTH_TOKEN) and is never printed. Only the correlationId, timing and the reply's
 * source/type are printed; read the reply text from llm-bot's `llm_bot.llm_call.finish` log.
 *
 * Usage: npm run build && DEV_MCP_AUTH_TOKEN=... node planning/sprint-71-ygjyxw/staging-chat-check.js \
 *          --context staging --text '@BitBrat what tools can you use?' [--timeout-ms 120000]
 */
'use strict';
const path = require('path');
const { randomUUID } = require('crypto');

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const contextName = arg('--context', 'staging');
const text = arg('--text', '');
const timeoutMs = Number(arg('--timeout-ms', '120000'));
if (!text.includes('@BitBrat')) {
  console.error('--text must mention @BitBrat, or event-router sends it to internal.router.dlq.v1');
  process.exit(2);
}
const token = process.env.DEV_MCP_AUTH_TOKEN || process.env.BITBRAT_AUTH_TOKEN;
if (!token) { console.error('Set DEV_MCP_AUTH_TOKEN'); process.exit(2); }

const repoRoot = path.resolve(__dirname, '../..');
const dist = (p) => require(path.join(repoRoot, 'dist/tools/brat/src', p));
const { ContextResolver } = dist('context/context-resolver');
const { ApiGatewayClient } = dist('dev-mcp/api-gateway-client');
const { buildPlatformPreset } = dist('dev-mcp/tools/messaging');

const quiet = { debug() {}, info() {}, warn() {}, error() {}, child() { return quiet; } };

(async () => {
  const ctx = await new ContextResolver(repoRoot).resolve(contextName);
  const gatewayUrl = ctx.runtime.gateway.url;
  const client = new ApiGatewayClient({ gatewayUrl, authToken: token, logger: quiet });
  await client.connect();
  const preset = buildPlatformPreset('api');
  const correlationId = randomUUID();
  const started = Date.now();
  console.log(JSON.stringify({ context: contextName, gatewayUrl, correlationId, sentAt: new Date(started).toISOString() }));
  try {
    const reply = await client.sendMessage({
      type: 'chat.message.v1',
      payload: { text, connector: preset.connector, source: preset.source, identity: preset.identity, egress: preset.egress },
      metadata: { id: correlationId },
      waitForResponse: true,
      timeoutMs,
    });
    console.log(JSON.stringify({
      ok: !!reply, elapsedMs: Date.now() - started, replyType: reply?.type, replySource: reply?.source,
      replyCorrelationId: reply?.correlationId,
    }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, elapsedMs: Date.now() - started, error: e.message }));
    process.exitCode = 1;
  } finally {
    await client.disconnect();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
