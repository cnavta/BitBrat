// BL-007 on staging. Runs inside the tool-orchestrator container: node - <base64 composition JSON>
// Registers version 2, gives a test user a note, generates one image as that user, then deletes the note.
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
const base = `http://localhost:${process.env.SERVICE_PORT || 3000}`;
const headers = { Authorization: `Bearer ${process.env.MCP_AUTH_TOKEN || 'x'}` };
const userId = 's384:notes-check';
const KEY = `user.fact.${userId}.notes`;
const _meta = { userId, userRoles: ['admin'], correlationId: `s384-bl007-${Date.now()}` };
async function on(path, fn) {
  const c = new Client({ name: 's384-check', version: '1.0.0' }, { capabilities: {} });
  await c.connect(new StreamableHTTPClientTransport(new URL(base + path), { requestInit: { headers } }));
  try { return await fn(c); } finally { await c.close(); }
}
const call = (path, name, args) => on(path, async (c) => {
  const r = await c.callTool({ name, arguments: args, _meta }, { timeout: 180000 });
  return { isError: !!r.isError, text: (r.content || []).map((x) => x.text).join(' ').replace(/\s+/g, ' ').slice(0, 420) };
}).catch((e) => ({ threw: e.message.slice(0, 300) }));
const show = (label, v) => console.log(`${new Date().toISOString()} ${label}: ${JSON.stringify(v)}`);
const read = async () => (await call('/mcp/data/state', 'state.get', { keys: [KEY] })).text;
const waitFor = async (test) => { for (let i = 0; i < 20; i++) { const t = await read(); if (test(t)) return t; await new Promise((r) => setTimeout(r, 500)); } return read(); };

(async () => {
  const def = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
  show('correlationId', _meta.correlationId);
  const reg = await call('/mcp/admin/compositions', 'composition.register', { definition: def });
  show('register', reg);
  if (reg.isError || reg.threw) return;
  try {
    show('set note', await call('/mcp/data/state', 'state.propose', { key: KEY, value: 'Everything is drawn in blue ink.', op: 'set', reason: 's384 BL-007 check' }));
    show('note stored', await waitFor((t) => t.includes('blue ink')));
    show('generate', await call('/mcp/chat/creative', def.metadata.name, { description: 'a sailing boat' }));
  } finally {
    show('delete note', await call('/mcp/data/state', 'state.propose', { key: KEY, op: 'delete', value: null, reason: 's384 BL-007 check cleanup' }));
    show('note after', await waitFor((t) => !t.includes('blue ink')));
  }
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
