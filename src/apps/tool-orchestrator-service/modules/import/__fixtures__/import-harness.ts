/**
 * Shared harness for import handler tests (Sprint 72, BL-007/BL-008/BL-009).
 *
 * Real pieces: the BL-005 fixture over HTTP, McpClientManager (connectAndDiscover, connectServer),
 * ToolRegistry over FakeDocumentStore, the import policy and row upsert.
 * Faked: DNS for the policy (the fixture runs on loopback, which D3 always denies, so requests name
 * `fixture.test` and the transport is pointed at 127.0.0.1), the bus (notification and reply capture),
 * and the record store (a Map with merge semantics like DocumentStoreMcpServerStore).
 */
import { McpClientManager } from '../../../../../common/mcp/client-manager';
import type { McpServerConfig } from '../../../../../common/mcp/types';
import { readAllowedHosts } from '../../../../../common/tool-lifecycle-config';
import { ToolRegistry } from '../../registry/tool-registry';
import { FakeDocumentStore } from '../../lifecycle/__fixtures__/fake-document-store';
import { TOOL_REGISTRY_COLLECTION } from '../../lifecycle/bit-lifecycle-coordinator';
import { McpImportHandler, type McpImportHandlerDeps, type ExternalServerRecord } from '../mcp-import-handler';
import type { InternalEventV2, McpImportRequestPayloadV1 } from '../../../../../types/events';
import { startFixtureServer, type FixtureServer, type FixtureOptions } from '../../../../../../tools/fixtures/external-mcp-server/server';

export const FIXTURE_HOST = 'fixture.test';
export const SECRET_VALUE = 'fixture-token-secret-value';
export const NOW = new Date('2026-12-04T15:00:00.000Z');

export interface Harness {
  fixture: FixtureServer;
  url: string;
  handler: McpImportHandler;
  deps: McpImportHandlerDeps;
  manager: McpClientManager;
  store: FakeDocumentStore;
  registry: ToolRegistry;
  records: Map<string, ExternalServerRecord>;
  replies: InternalEventV2[];
  notifications: Array<{ topic: string; event: InternalEventV2 }>;
  logs: Array<{ level: string; msg: string; ctx?: Record<string, unknown> }>;
  toolEvents: { publishRegistered: jest.Mock; publishFieldChanges: jest.Mock; publishRemoved: jest.Mock };
  rows: () => Promise<any[]>;
  pendingTimers: () => number;
  close: () => Promise<void>;
}

/** Points the transport at the loopback fixture while the request and record keep `fixture.test`. */
export function toLoopback(config: McpServerConfig, port: number): McpServerConfig {
  return config.url ? { ...config, url: config.url.replace(`//${FIXTURE_HOST}:${port}`, `//127.0.0.1:${port}`) } : config;
}

export async function createHarness(opts: {
  fixture?: FixtureOptions;
  deps?: Partial<McpImportHandlerDeps>;
  allowedHosts?: string;
  records?: Record<string, ExternalServerRecord>;
} = {}): Promise<Harness> {
  const fixture = await startFixtureServer({ port: 0, log: () => undefined, ...opts.fixture });
  // McpClientManager resolves ${EXTERNAL_MCP_*} references against process.env (as in production).
  const previousToken = process.env.EXTERNAL_MCP_FIXTURE_TOKEN;
  process.env.EXTERNAL_MCP_FIXTURE_TOKEN = SECRET_VALUE;
  const url = `http://${FIXTURE_HOST}:${fixture.port}/mcp`;
  const logs: Harness['logs'] = [];
  const logger = {
    info: (msg: string, ctx?: Record<string, unknown>) => logs.push({ level: 'info', msg, ctx }),
    warn: (msg: string, ctx?: Record<string, unknown>) => logs.push({ level: 'warn', msg, ctx }),
    debug: (msg: string, ctx?: Record<string, unknown>) => logs.push({ level: 'debug', msg, ctx }),
    error: (msg: string, ctx?: Record<string, unknown>) => logs.push({ level: 'error', msg, ctx }),
    trace: () => undefined,
  };
  const store = new FakeDocumentStore();
  const registry = new ToolRegistry(store as any, { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } as any);
  const managerRegistry = { registerTool: jest.fn(async () => undefined), unregisterTool: jest.fn(), registerResource: jest.fn(), unregisterResource: jest.fn(), registerPrompt: jest.fn(), unregisterPrompt: jest.fn() };
  const manager = new McpClientManager({ getLogger: () => logger } as any, managerRegistry as any);
  manager.setExternalConnectGuard(async () => ({ ok: true }));
  const records = new Map<string, ExternalServerRecord>(Object.entries(opts.records ?? {}));
  const replies: InternalEventV2[] = [];
  const notifications: Harness['notifications'] = [];
  const toolEvents = {
    publishRegistered: jest.fn(async (..._args: any[]) => true),
    publishFieldChanges: jest.fn(async (..._args: any[]) => true),
    publishRemoved: jest.fn(async (..._args: any[]) => true),
  };
  const dns: Record<string, string[]> = { [FIXTURE_HOST]: ['10.20.0.7'], 'llm-bot': ['172.18.0.9'] };

  const deps: McpImportHandlerDeps = {
    selfName: 'tool-orchestrator',
    logger,
    now: () => NOW,
    maxAgeMs: 300_000,
    timeoutMs: 5_000,
    maxTools: 25,
    env: { EXTERNAL_MCP_FIXTURE_TOKEN: SECRET_VALUE },
    connectTargetOptions: async () => ({
      allowedHosts: readAllowedHosts({ EXTERNAL_MCP_ALLOWED_HOSTS: opts.allowedHosts ?? `${FIXTURE_HOST}:${fixture.port},unreachable.test,llm-bot` }),
      deniedHosts: ['*.bitbrat.local', 'tool-orchestrator', 'llm-bot'],
      lookup: async (host: string) => {
        if (!dns[host]) throw new Error(`getaddrinfo ENOTFOUND ${host}`);
        return dns[host];
      },
    }),
    getServerRecord: async (name) => records.get(name) ?? null,
    putServerRecord: async (name, record) => { records.set(name, { ...(records.get(name) ?? {}), ...record }); },
    connectAndDiscover: (config, timeoutMs) => manager.connectAndDiscover(toLoopback(config, fixture.port), timeoutMs),
    connectServer: (config) => manager.connectServer(toLoopback(config, fixture.port)),
    disconnectServer: (name) => manager.disconnectServer(name),
    listExternalRows: async (name) => ((await store.getAll(TOOL_REGISTRY_COLLECTION)) as any[])
      .filter((row) => row.sourceMetadata?.mcpServer?.name === name && !!row.sourceMetadata?.external),
    registry,
    toolEvents,
    invalidateTools: jest.fn(),
    reloadTools: jest.fn(async () => undefined),
    publishNotification: async (topic, event) => { notifications.push({ topic, event }); },
    reply: async (event) => { replies.push(event); },
    ...opts.deps,
  };
  // As in production: deleteTool notifies the removal observer, which publishes tool.removed.v2.
  registry.setRemovalObserver((removed, ctx) => { void toolEvents.publishRemoved(removed, ctx); });
  const handler = new McpImportHandler(deps);
  return {
    fixture, url, handler, deps, manager, store, registry, records, replies, notifications, logs, toolEvents,
    rows: () => store.getAll(TOOL_REGISTRY_COLLECTION) as Promise<any[]>,
    pendingTimers: () => (manager as any).reconnectTimers.size,
    close: async () => {
      await manager.shutdown();
      await fixture.close();
      if (previousToken === undefined) delete process.env.EXTERNAL_MCP_FIXTURE_TOKEN;
      else process.env.EXTERNAL_MCP_FIXTURE_TOKEN = previousToken;
    },
  };
}

/** An import request as event-router delivers it on the step topic. */
export function importRequest(
  payload: Partial<McpImportRequestPayloadV1> & Record<string, unknown>,
  over: { correlationId?: string; ingressAt?: string; principal?: any; noPrincipal?: boolean } = {},
): InternalEventV2 {
  return {
    v: '2',
    correlationId: over.correlationId ?? 'corr-import-1',
    traceId: 'trace-1',
    type: 'mcp.import.requested.v1',
    ingress: {
      ingressAt: over.ingressAt ?? new Date(NOW.getTime() - 1_000).toISOString(),
      source: 'api-gateway',
      connector: 'api',
      ...(!over.noPrincipal && { principal: over.principal ?? { uid: 'importer', authenticated: true, permissions: ['mcp:import'], injected: false } }),
    },
    identity: { external: { id: 'brat-cli:import', platform: 'api-gateway' } },
    egress: { destination: 'internal.api.egress.v1.gw-1', type: 'chat', connector: 'api' },
    payload: payload as Record<string, any>,
    annotations: [],
    routing: {
      stage: 'reaction',
      slip: [{ id: 'tool-orchestrator', v: '2', status: 'PENDING', attempt: 0, maxAttempts: 1, nextTopic: 'internal.mcp.import.requested.v1' }],
      history: [],
    },
  };
}
