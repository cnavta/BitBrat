// Usage inside the tool-orchestrator container: node - <tool> <base64 JSON args> [path]
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
(async () => {
  const [tool, b64, p] = process.argv.slice(2);
  const args = JSON.parse(Buffer.from(b64 || 'e30=', 'base64').toString('utf8'));
  const url = new URL(`http://localhost:${process.env.SERVICE_PORT || 3000}${p || '/mcp'}`);
  const client = new Client({ name: 's381-rollout', version: '1.0.0' }, { capabilities: {} });
  const headers = process.env.MCP_AUTH_TOKEN ? { Authorization: `Bearer ${process.env.MCP_AUTH_TOKEN}` } : {};
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  if (tool === '--list') {
    const r = await client.listTools();
    console.log(JSON.stringify(r.tools.map((t) => t.name)));
  } else {
    const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 180000 });
    console.log(JSON.stringify({ isError: !!r.isError, text: (r.content || []).map((c) => c.text).join('\n').slice(0, 4000) }));
  }
  await client.close();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
