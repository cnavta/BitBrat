// Sends chat messages to a context and prints every frame that comes back, in order.
// Usage: node chat-frames.cjs <seconds> '<text>' ['<text>' ...]   (run from the worktree root, after npm run build)
const path = require('path'); const { randomUUID } = require('crypto');
const root = process.cwd();
const { resolveToken } = require(path.join(root, 'tools/staging-check/tool-args-check.js'));
const load = (p) => require(path.join(root, 'dist/tools/brat/src', p));
(async () => {
  const [secs, ...texts] = process.argv.slice(2);
  const { token } = resolveToken({ env: process.env, root });
  const ctx = await new (load('context/context-resolver').ContextResolver)(root).resolve('staging');
  const noop = () => undefined;
  const client = new (load('dev-mcp/api-gateway-client').ApiGatewayClient)({ gatewayUrl: ctx.runtime.gateway.url, authToken: token, logger: { debug: noop, info: noop, warn: noop, error: noop, trace: noop } });
  client.on('error', (e) => console.log('client error:', String(e.message).split(token).join('[token]')));
  await client.connect();
  const t0 = Date.now(); const at = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5) + 's';
  client.ws.on('message', (raw) => { let f; try { f = JSON.parse(String(raw)); } catch { return; }
    console.log(at(), '<-', f.type, 'id=' + (f.metadata?.id || f.correlationId || f.payload?.correlationId || '?'), JSON.stringify(f.payload?.text ?? f.payload ?? f).slice(0, 400)); });
  const p = load('dev-mcp/tools/messaging').buildPlatformPreset('api');
  for (const text of texts) {
    const id = randomUUID(); console.log(at(), '->', id, text);
    await client.sendMessage({ type: 'chat.message.v1', payload: { text, connector: p.connector, source: p.source, identity: p.identity, egress: p.egress }, metadata: { id }, waitForResponse: false });
  }
  setTimeout(async () => { await client.disconnect(); process.exit(0); }, Number(secs) * 1000);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
