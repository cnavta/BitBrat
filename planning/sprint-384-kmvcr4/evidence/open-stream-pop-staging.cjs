// REQ-010 on staging. Runs inside the tool-orchestrator container.
// Version 2 (registry tool IDs) is stored. Runs it, deletes it and at once runs version 1 as llm-bot wrote it (bare
// tool names, and proof that the cached tool row is dropped), then stores version 2 again.
// If OBS is connected, the item's visibility is restored.
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
const base = `http://localhost:${process.env.SERVICE_PORT || 3000}`;
const headers = { Authorization: `Bearer ${process.env.MCP_AUTH_TOKEN || 'x'}` };
const _meta = { userId: 's384:pop-check', userRoles: ['admin'], correlationId: `s384-pop-${Date.now()}` };
const NAME = 'open-stream-pop';
const STREAM = '/mcp/automation/stream';
const ADMIN = '/mcp/admin/compositions';
async function on(path, fn) {
  const c = new Client({ name: 's384-check', version: '1.0.0' }, { capabilities: {} });
  await c.connect(new StreamableHTTPClientTransport(new URL(base + path), { requestInit: { headers } }));
  try { return await fn(c); } finally { await c.close(); }
}
const call = (path, name, args) => on(path, async (c) => {
  const r = await c.callTool({ name, arguments: args, _meta }, { timeout: 30000 });
  return { isError: !!r.isError, text: (r.content || []).map((x) => x.text).join(' ') };
}).catch((e) => ({ isError: true, text: 'threw: ' + e.message }));
const show = (label, v) => console.log(`${new Date().toISOString()} ${label}: ${(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 420)}`);

(async () => {
  show('correlationId', _meta.correlationId);
  const names = await on(STREAM, async (c) => (await c.listTools()).tools.map((t) => t.name));
  show('automation/stream', `${names.length} tools, ${NAME} listed: ${names.includes(NAME)}`);
  const stored = JSON.parse((await call(ADMIN, 'composition.get', { name: NAME, version: 1 })).text);
  const definition = JSON.parse(JSON.stringify({
    apiVersion: 'mcp-compose/v1', kind: 'Composition',
    metadata: { name: NAME, description: stored.metadata.description }, spec: stored.spec,
  }));
  for (const step of definition.spec.steps) if (!step.call.startsWith('mcp:')) step.call = `mcp:${step.call}`;
  show('version 2 will have steps', definition.spec.steps.map((s) => s.call));
  const item = await call(STREAM, 'obs-get-scene-item-id', { sceneName: 'Pops', sourceName: 'wat' });
  show('OBS item', item);
  const id = item.isError ? undefined : JSON.parse(item.text).sceneItemId;
  const before = id === undefined ? undefined : await call(STREAM, 'obs-get-scene-item-enabled', { sceneName: 'Pops', sceneItemId: id });
  if (before) show('visible before', before);
  show('run version 2', await call(STREAM, NAME, { pop: 'wat' }));
  show('delete version 2', (await call(ADMIN, 'composition.delete', { name: NAME, version: 2 })).isError ? 'failed' : 'ok');
  show('run version 1 as written', await call(STREAM, NAME, { pop: 'wat' }));
  show('register version 2', (await call(ADMIN, 'composition.register', { definition })).text.replace(/\s+/g, ' '));
  if (before && !before.isError) {
    show('visible after', await call(STREAM, 'obs-get-scene-item-enabled', { sceneName: 'Pops', sceneItemId: id }));
    if (/false/.test(before.text)) {
      await new Promise((r) => setTimeout(r, 5000));
      show('restore hidden', await call(STREAM, 'obs-set-scene-item-enabled', { sceneName: 'Pops', sceneItemId: id, enabled: false }));
    }
  }
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
