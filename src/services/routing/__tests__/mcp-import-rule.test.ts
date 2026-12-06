/**
 * Sprint 72 (BL-020, D19): the seeded `mcp-import-request` rule routes import requests straight to
 * tool-orchestrator and leaves chat routing unchanged. Uses the full seeded rule set through the real
 * DocumentStoreRuleLoader (validation + priority sort) and RouterEngine.
 */
import { RouterEngine } from '../router-engine';
import { DocumentStoreRuleLoader, type RuleDoc } from '../../router/rule-loader';
import type { InternalEventV2 } from '../../../types/events';
import { FakeDocumentStore } from '../../../apps/tool-orchestrator-service/modules/lifecycle/__fixtures__/fake-document-store';
import {
  generateSeedData,
  getMcpImportRequestRule,
  mcpImportRuleUpsertSql,
  routingRuleRowData,
  MCP_IMPORT_REQUEST_RULE_ID,
} from '../../../../tools/brat/src/seeding/seed-data-definitions';

async function seededRules(): Promise<ReadonlyArray<RuleDoc>> {
  const store = new FakeDocumentStore();
  for (const rule of generateSeedData({ botName: 'BitBrat' }).routingRules as any[]) {
    store.seed('routing_rules', rule.id, routingRuleRowData(rule));
  }
  const loader = new DocumentStoreRuleLoader('routing_rules', 0);
  await loader.start(store);
  return loader.getRules();
}

const event = (type: string, over: Partial<InternalEventV2> = {}): InternalEventV2 => ({
  v: '2',
  correlationId: 'corr-1',
  type,
  ingress: { ingressAt: '2026-12-04T15:00:00.000Z', source: 'api-gateway', connector: 'api', principal: { uid: 'u1', authenticated: true, permissions: ['mcp:import'], injected: false } },
  identity: { external: { id: 'brat-cli:import', platform: 'api-gateway' } },
  egress: { destination: 'internal.api.egress.v1.gw-1', type: 'chat', connector: 'api' },
  payload: { serverName: 'ext-fixture', transport: 'streamable-http', url: 'http://fixture:8080/mcp' },
  routing: { stage: 'initial', slip: [], history: [] },
  ...over,
});

describe('mcp-import-request routing rule (D19)', () => {
  it('is seeded with priority 5, below every other seeded rule', async () => {
    const rules = await seededRules();
    expect(rules[0].id).toBe(MCP_IMPORT_REQUEST_RULE_ID);
    expect(rules[0].priority).toBe(5);
    expect(rules.slice(1).every((r) => r.priority > 5)).toBe(true);
  });

  it('routes an initial mcp.import.requested.v1 to tool-orchestrator on the step topic (not initial-contextualization)', async () => {
    const engine = new RouterEngine();
    const { slip, decision, evtOut } = await engine.route(event('mcp.import.requested.v1'), await seededRules());
    expect(decision).toMatchObject({ matched: true, ruleId: MCP_IMPORT_REQUEST_RULE_ID, selectedTopic: 'internal.mcp.import.requested.v1' });
    expect(slip).toHaveLength(1);
    expect(slip[0]).toMatchObject({ id: 'tool-orchestrator', nextTopic: 'internal.mcp.import.requested.v1', status: 'PENDING', maxAttempts: 1 });
    expect(evtOut.routing.stage).toBe('reaction');
    expect(evtOut.payload).toEqual(event('mcp.import.requested.v1').payload);
    expect(evtOut.ingress.principal).toEqual(event('mcp.import.requested.v1').ingress.principal);
  });

  it('leaves chat routing unchanged', async () => {
    const engine = new RouterEngine();
    const rules = await seededRules();
    const plain = event('chat.message.v1', { message: { id: 'm1', role: 'user', text: 'hello' }, payload: undefined });
    const routed = await engine.route(plain, rules);
    expect(routed.decision.ruleId).toBe('initial-contextualization');
    expect(routed.slip.map((s) => s.nextTopic)).toEqual(['internal.auth.v1', 'internal.reflex.v1', 'internal.query.analysis.v1', 'internal.enriched.v1']);
    // The seeded mention rule (priority 10, any stage) still wins for a bot mention.
    const mention = event('chat.message.v1', { message: { id: 'm2', role: 'user', text: '@BitBrat hello' }, payload: undefined });
    expect((await engine.route(mention, rules)).decision.ruleId).toBe('contextualization-reaction-bot');
  });

  it('an import request mentioning the bot in its payload still goes to tool-orchestrator', async () => {
    const engine = new RouterEngine();
    const evt = event('mcp.import.requested.v1', { payload: { serverName: 'ext-fixture', text: '@BitBrat' } });
    expect((await engine.route(evt, await seededRules())).decision.ruleId).toBe(MCP_IMPORT_REQUEST_RULE_ID);
  });

  it('does not match an import event outside the initial stage', async () => {
    const engine = new RouterEngine();
    const { decision } = await engine.route(event('mcp.import.requested.v1', { routing: { stage: 'contextualization', slip: [], history: [] } }), await seededRules());
    expect(decision.ruleId).not.toBe(MCP_IMPORT_REQUEST_RULE_ID);
  });
});

describe('mcpImportRuleUpsertSql (existing environments)', () => {
  it('upserts exactly the seeded row data for this rule only, and can remove it', () => {
    const { upsert, remove } = mcpImportRuleUpsertSql();
    expect(upsert).toMatch(/^INSERT INTO routing_rules \(id, data, created_at, updated_at\) VALUES \('mcp-import-request', '/);
    expect(upsert).toMatch(/ON CONFLICT \(id\) DO UPDATE SET data = EXCLUDED\.data, updated_at = NOW\(\);$/);
    const json = upsert.match(/VALUES \('mcp-import-request', '(.*)'::jsonb/)![1].replace(/''/g, "'");
    expect(JSON.parse(json)).toEqual(routingRuleRowData(getMcpImportRequestRule()));
    expect(remove).toBe("DELETE FROM routing_rules WHERE id = 'mcp-import-request';");
    expect((upsert.match(/INSERT INTO/g) || []).length).toBe(1);
  });
});
