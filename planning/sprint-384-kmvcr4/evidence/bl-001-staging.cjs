// BL-001/BL-002 on staging. Runs inside the tool-orchestrator container: node - <base64 image composition JSON>
// Prints results only; the token stays in the container environment.
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
const base = `http://localhost:${process.env.SERVICE_PORT || 3000}`;
const auth = { Authorization: `Bearer ${process.env.MCP_AUTH_TOKEN || 'x'}` };
const user = { userId: 's384:rollout-check', userRoles: ['admin'], correlationId: `s384-bl001-${Date.now()}` };
const PROBE = 's384.registration_probe';

async function on(path, fn) {
  const c = new Client({ name: 's384-check', version: '1.0.0' }, { capabilities: {} });
  await c.connect(new StreamableHTTPClientTransport(new URL(base + path), { requestInit: { headers: auth } }));
  try { return await fn(c); } finally { await c.close(); }
}
async function call(path, name, args) {
  try {
    const r = await on(path, (c) => c.callTool({ name, arguments: args, _meta: user }, { timeout: 180000 }));
    return { isError: !!r.isError, text: (r.content || []).map((x) => x.text).join(' ').replace(/\s+/g, ' ').slice(0, 420) };
  } catch (e) { return { threw: e.message.slice(0, 300) }; }
}
const list = (path) => on(path, async (c) => (await c.listTools()).tools);
const show = (label, v) => console.log(`${new Date().toISOString()} ${label}: ${JSON.stringify(v)}`);
const probe = (description) => ({
  apiVersion: 'mcp-compose/v1', kind: 'Composition', metadata: { name: PROBE, description },
  spec: {
    inputSchema: { type: 'object', properties: {} },
    steps: [{ id: 'read', call: 'mcp:state.get', with: { keys: ['s384.probe'] } }],
    return: { reply: { $ref: { namespace: 'steps', pointer: '/read/text' } } },
  },
});

(async () => {
  const admin = '/mcp/admin/compositions';
  show('probe v1', await call(admin, 'composition.register', { definition: probe('first') }));
  show('probe v2', await call(admin, 'composition.register', { definition: probe('second') }));
  const un = (await list('/mcp/unassigned/composition')).filter((t) => t.name === PROBE);
  show('probe listed in unassigned/composition', un.map((t) => t.description));
  show('call probe (expect refusal)', await call('/mcp/unassigned/composition', PROBE, {}));
  const rest = await fetch(`${base}/v1/tools/${PROBE}`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json', 'x-roles': 'admin' }, body: '{"arguments":{}}' });
  show('call probe over REST (expect 403)', { status: rest.status, body: (await rest.text()).slice(0, 250) });
  show('delete v1', await call(admin, 'composition.delete', { name: PROBE, version: 1 }));
  show('get latest', (await call(admin, 'composition.get', { name: PROBE })).text.slice(0, 160));
  show('delete v2', await call(admin, 'composition.delete', { name: PROBE, version: 2 }));
  show('still listed', (await list('/mcp/unassigned/composition')).filter((t) => t.name === PROBE).length);

  // A temporary version of the mapped composition: same steps, different description.
  const def = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
  const name = def.metadata.name;
  delete def.metadata.version;
  def.metadata.description += ' (s384 temporary check)';
  const reg = await call(admin, 'composition.register', { definition: def });
  show('temporary version', reg);
  if (reg.isError || reg.threw) return;
  try {
    const seen = (await list('/mcp/chat/creative')).find((t) => t.name === name);
    show('chat/creative advertises', seen && seen.description);
    show('call through chat/creative', await call('/mcp/chat/creative', name, { description: 'a small red fox, simple drawing' }));
  } finally {
    show('delete temporary version', await call(admin, 'composition.delete', { name, version: 2 }));
    show('chat/creative advertises', ((await list('/mcp/chat/creative')).find((t) => t.name === name) || {}).description);
  }
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
