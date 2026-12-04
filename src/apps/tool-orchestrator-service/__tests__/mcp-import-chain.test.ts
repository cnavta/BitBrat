/**
 * In-process import chain (Sprint 72, BL-007):
 *   api-gateway IngressManager (plain frame, principal stamped)
 *   -> event-router RouterEngine with the full seeded rule set (mcp-import-request)
 *   -> tool-orchestrator McpImportHandler (real fixture over HTTP, real McpClientManager and ToolRegistry)
 *   -> next() fallback to egress -> api-gateway EgressManager -> WebSocket frame for the requester
 * then the imported tool executes through ToolGateway.execute with its arguments reaching the fixture,
 * and a metric with origin <server> is recorded when metrics are on.
 */
import { WebSocket } from 'ws';
import { IngressManager } from '../../../services/api-gateway/ingress';
import { EgressManager, EgressResult } from '../../../services/api-gateway/egress';
import { resolveConnection } from '../../../services/api-gateway/principal';
import { RouterEngine } from '../../../services/routing/router-engine';
import { DocumentStoreRuleLoader } from '../../../services/router/rule-loader';
import { ToolGateway } from '../modules/gateway/tool-gateway';
import { FakeDocumentStore } from '../modules/lifecycle/__fixtures__/fake-document-store';
import { features, FF_TOOL_EXECUTION_METRICS } from '../../../common/feature-flags';
import { isMcpImportCompletedPayloadV1, isMcpImportFailedPayloadV1, INTERNAL_INGRESS_V1, type InternalEventV2 } from '../../../types/events';
import { generateSeedData, routingRuleRowData } from '../../../../tools/brat/src/seeding/seed-data-definitions';
import { createHarness, SECRET_VALUE, type Harness } from '../modules/import/__fixtures__/import-harness';

const noopLogger: any = { info() {}, warn() {}, error() {}, debug() {} };

async function seededRules() {
  const store = new FakeDocumentStore();
  for (const rule of generateSeedData({ botName: 'BitBrat' }).routingRules as any[]) store.seed('routing_rules', rule.id, routingRuleRowData(rule));
  const loader = new DocumentStoreRuleLoader('routing_rules', 0);
  await loader.start(store);
  return loader.getRules();
}

/** base-server next() when the slip has no further step: mark the step OK, deliver to egress as egress.deliver.v1. */
function nextToEgress(event: InternalEventV2): InternalEventV2 {
  const slip = event.routing.slip.map((s) => (s.status === 'OK' || s.status === 'SKIP' ? s : { ...s, status: 'OK' as const, endedAt: new Date().toISOString() }));
  expect(slip.some((s) => s.status === 'PENDING')).toBe(false);
  return { ...event, type: 'egress.deliver.v1', routing: { ...event.routing, slip } };
}

describe('external MCP import, gateway to egress and execution (BL-007 chain)', () => {
  let h: Harness;
  const sentFrames: string[] = [];
  const ws: any = { readyState: WebSocket.OPEN, send: (m: string) => sentFrames.push(m) };

  beforeEach(async () => {
    sentFrames.length = 0;
    h = await createHarness({ fixture: { token: SECRET_VALUE } });
  });
  afterEach(async () => {
    features.reset();
    await h.close();
  });

  async function runChain(frame: Record<string, unknown>, principal: any) {
    // 1. api-gateway ingress
    const published: Array<{ topic: string; event: InternalEventV2 }> = [];
    const ingress = new IngressManager({ create: (topic: string) => ({ publishJson: async (e: any) => { published.push({ topic, event: e }); } }) } as any, noopLogger, 'internal.api.egress.v1.gw-1');
    await ingress.handleMessage('brat-cli:import', JSON.stringify(frame), principal);
    const ingressEvent = published.find((p) => p.topic === INTERNAL_INGRESS_V1)!.event;
    expect(ingressEvent.ingress.principal).toEqual(principal);

    // 2. event-router
    const { evtOut, decision } = await new RouterEngine().route(ingressEvent, await seededRules());
    expect(decision.ruleId).toBe('mcp-import-request');
    expect(evtOut.routing.slip[0].nextTopic).toBe('internal.mcp.import.requested.v1');

    // 3. tool-orchestrator handler (delivery on the step topic)
    await h.handler.handle(JSON.parse(JSON.stringify(evtOut)));
    expect(h.replies).toHaveLength(1);

    // 4. next() -> egress -> api-gateway EgressManager -> WebSocket frame of the requesting connection
    const egress = new EgressManager(new Map([['brat-cli:import', new Set([ws])]]), noopLogger);
    await expect(egress.handleEgressEvent(nextToEgress(h.replies[0]))).resolves.toBe(EgressResult.DELIVERED);
    expect(sentFrames).toHaveLength(1);
    return JSON.parse(sentFrames[0]);
  }

  const importFrame = (h2: Harness) => ({
    type: 'mcp.import.requested.v1',
    payload: {
      serverName: 'ext-fixture', transport: 'streamable-http', url: h2.url,
      auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_FIXTURE_TOKEN' },
      options: { toolFilter: ['echo', 'add'], requiredRoles: ['admin'] },
      client: { source: 'brat-cli' },
    },
    metadata: { id: 'corr-chain-1' },
  });

  it('a token with mcp:import gets a completed reply frame with the full result, then executes the imported tool', async () => {
    const principal = { uid: 'importer', authenticated: true, permissions: ['mcp:import'], injected: false };
    const frame = await runChain(importFrame(h), principal);

    expect(frame.metadata.id).toBe('corr-chain-1');
    expect(frame.type).toBe('chat.message.received');
    expect(isMcpImportCompletedPayloadV1(frame.payload)).toBe(true);
    expect(frame.payload).toMatchObject({
      action: 'import', serverName: 'ext-fixture',
      summary: { registered: 2, updated: 0, skipped: 1, removed: 0 },
      requestedBy: { principal: 'importer', connectionUserId: 'brat-cli:import', clientSource: 'brat-cli' },
    });
    expect(frame.payload.tools.map((t: any) => t.exposedName).filter(Boolean)).toEqual(['external.ext-fixture.echo', 'external.ext-fixture.add']);

    // 5. execution through ToolGateway with metrics on
    features.setOverride(FF_TOOL_EXECUTION_METRICS, 'true');
    const recorder = { recordExecution: jest.fn().mockResolvedValue(undefined) };
    const models = { getModel: jest.fn().mockResolvedValue({ id: 'gpt-test', status: 'active', roles: ['model'], tier: 'standard', toolPolicy: { allowedTools: [], deniedTools: [] }, capabilities: { toolCalling: true } }) };
    const gateway = new ToolGateway(h.registry as any, models as any, { defaultTimeoutMs: 5000 }, h.manager, noopLogger);
    gateway.setMetricsRecorder(recorder);
    const result = await gateway.execute('mcp:ext-fixture/echo', { text: 'hello from chain' }, {
      userRoles: ['admin'], userId: 'u1', modelId: 'gpt-test', correlationId: 'exec-1', sessionId: 's1',
    } as any);
    expect(result).toMatchObject({ content: [{ type: 'text', text: 'hello from chain' }] });
    expect(h.fixture.calls).toEqual([{ tool: 'echo', argKeys: ['text'] }]);
    expect(recorder.recordExecution).toHaveBeenCalledWith(expect.objectContaining({ toolId: 'mcp:ext-fixture/echo', origin: 'ext-fixture', outcome: 'success' }));
  });

  it('REQ-004 path: an anonymous connection with ?userId=brat-dev-mcp:x gets a FORBIDDEN reply frame and nothing is imported', async () => {
    const r = await resolveConnection({ requestedUserId: 'brat-dev-mcp:x', allowAnonymous: true, devAutoGrant: false, authenticate: async () => null });
    const frame = await runChain(importFrame(h), r!.principal);
    expect(isMcpImportFailedPayloadV1(frame.payload)).toBe(true);
    expect(frame.payload.error.code).toBe('FORBIDDEN');
    expect(frame.metadata.id).toBe('corr-chain-1');
    expect(await h.rows()).toEqual([]);
    expect(h.fixture.requestCount()).toBe(0);
  });
});
