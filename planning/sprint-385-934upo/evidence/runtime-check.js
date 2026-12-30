// Driver for runtime-check.sh: event.send (through ToolRouter) -> api-gateway -> bus -> persistence.
const assert = require('assert');
const path = require('path');
const root = process.cwd();
const req = require('module').createRequire(path.join(root, 'package.json'));
const { connect } = req('nats');
const { Client } = req('pg');
const { ToolRouter } = require(path.join(root, 'dist/tools/brat/src/dev-mcp/tool-router.js'));
const { eventSendTool } = require(path.join(root, 'dist/tools/brat/src/dev-mcp/tools/messaging.js'));

const event = {
  v: '99', // gateway-owned: must be replaced
  type: 'system.twitch.follow',
  ingress: { connector: 'twitch', source: 'ingress.twitch.eventsub', channel: '#bitbrat', shard: 's-7', ingressAt: '2026-12-29T00:00:00.000Z',
    principal: { uid: 'root', authenticated: true, permissions: ['mcp:import'], injected: false } }, // must be replaced
  identity: { external: { id: '42', platform: 'twitch', displayName: 'Viewer', roles: ['vip'], metadata: { login: 'viewer' } } },
  egress: { destination: 'twitch', connector: 'twitch', type: 'event', channel: '#bitbrat', metadata: { format: 'json' } },
  externalEvent: { id: 'evt-1', source: 'twitch.eventsub', kind: 'channel.follow', version: '2', createdAt: '2026-12-29T00:00:00.000Z',
    metadata: { userId: '42', userLogin: 'viewer' }, rawPayload: { user_id: '42', nested: { deep: [1, { two: null }] } } },
  message: { id: 'm-1', role: 'user', text: 'hello', language: 'en', rawPlatformPayload: { badges: ['vip'] } },
  qos: { persistenceTtlSec: 3600 },
  metadata: { tenant: 'x' },
  errors: [{ source: 'upstream', message: 'earlier', at: '2026-12-29T00:00:00.000Z' }],
  customTopLevel: { keep: true },
  routing: { stage: 'reaction', slip: [{ id: 'evil', status: 'PENDING' }], history: [] }, // must be replaced
};
// Separate events that services derive from the injected one (auth: system.user.first_message).
const isNotice = (s) => s.subject.endsWith('internal.system.events.v1');
const RETAINED = ['type', 'egress', 'externalEvent', 'message', 'qos', 'metadata', 'errors', 'customTopLevel'];

(async () => {
  const seen = [];
  const nc = await connect({ servers: process.env.NATS });
  const sub = nc.subscribe('s385.>');
  (async () => { for await (const m of sub) { try { seen.push({ subject: m.subject, body: JSON.parse(m.string()) }); } catch { /* not JSON */ } } })();
  await nc.flush();

  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const router = new ToolRouter({}, log);
  router.registerTool(eventSendTool);
  const connection = { name: 'local', gateway: { url: process.env.GATEWAY_WS, authToken: 'runtime-check' } };
  let failed = 0;
  const check = (name, fn) => { try { fn(); console.log(`PASS  ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n${e.message}`); } };

  for (const [label, correlationId, input] of [['object', 's385-obj', (e) => e], ['JSON string', 's385-str', (e) => JSON.stringify(e)]]) {
    const sent = { ...event, correlationId };
    const res = await router.callTool('event.send', { event: input(sent), waitForResponse: false }, connection);
    check(`${label}: event.send accepted`, () => assert(!res.isError, JSON.stringify(res.content)));
    const own = () => seen.filter((s) => (s.body.event?.correlationId || s.body.correlationId) === correlationId);
    // Until auth's output is on the bus (max 15 s), then 2 s for persistence to store snapshots.
    for (let i = 0; i < 60 && !own().some((s) => s.body.identity?.auth && !isNotice(s)); i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 2000));
    const mine = own();
    console.log(`      subjects: ${[...new Set(mine.map((s) => s.subject))].join(', ')}`);

    const bus = mine.find((s) => s.subject === 's385.internal.ingress.v1')?.body;
    check(`${label}: ingress event equals the sent event except gateway-owned fields`, () => {
      const { traceId, ...rest } = bus;
      assert.ok(traceId);
      assert.deepStrictEqual(rest, { ...sent, v: '2',
        ingress: { ...sent.ingress, principal: { uid: 'anonymous', authenticated: false, permissions: ['event:inject'], injected: true } },
        annotations: [], routing: { stage: 'initial', slip: [], history: [] } });
    });
    const initial = mine.find((s) => s.subject.endsWith('internal.persistence.snapshot.v1') && s.body.kind === 'initial' && s.body.sourceService === 'api-gateway')?.body;
    check(`${label}: initial snapshot carries the same event`, () => assert.deepStrictEqual(initial.event, bus));

    const later = mine.filter((s) => s.subject !== 's385.internal.ingress.v1' && !s.subject.includes('persistence') && !isNotice(s));
    check(`${label}: ${later.length} downstream event(s) keep the raw properties`, () => {
      assert.ok(later.length > 0, 'no downstream event seen');
      for (const { subject, body } of later) for (const k of RETAINED.filter((f) => f !== 'type')) {
        // Services may add metadata (the router adds chosenRuleId/matchedRuleIds); what the client sent must stay.
        const got = k === 'metadata' ? Object.fromEntries(Object.keys(sent[k]).map((m) => [m, body[k]?.[m]])) : body[k];
        assert.deepStrictEqual(got, sent[k], `${subject}: ${k}`);
      }
    });
    check(`${label}: auth enriched the event with the raw properties intact`, () => {
      const enriched = later.find((s) => s.body.identity?.auth)?.body;
      assert.ok(enriched, 'no auth-enriched event seen');
      assert.deepStrictEqual(enriched.externalEvent, sent.externalEvent);
    });
    const pg = new Client({ connectionString: process.env.PG });
    await pg.connect();
    const tables = (await pg.query("select table_name from information_schema.columns where table_schema='public' and column_name='data' and table_name ~ '(event|snapshot)'")).rows.map((r) => r.table_name);
    let stored = 0;
    for (const t of new Set(tables)) stored += (await pg.query(`select count(*)::int n from "${t}" where data::text like $1 and data::text like '%"rawPayload"%'`, [`%${correlationId}%`])).rows[0].n;
    await pg.end();
    check(`${label}: PostgreSQL holds the raw payload (${stored} row(s))`, () => assert.ok(stored > 0, `tables: ${tables}`));
  }
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
