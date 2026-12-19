/**
 * External tool rows (Sprint 72, BL-006, D5): identity, refresh, and never touching another origin's
 * rows. Uses the real ToolRegistry over the fake document store.
 */
import { ToolRegistry } from '../../registry/tool-registry';
import { FakeDocumentStore } from '../../lifecycle/__fixtures__/fake-document-store';
import { TOOL_REGISTRY_COLLECTION } from '../../lifecycle/bit-lifecycle-coordinator';
import { upsertExternalToolRow, buildExternalToolRow, type ExternalToolRowInput } from '../external-tool-rows';

const logger: any = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const NOW = new Date('2026-12-04T15:00:00.000Z');

const input = (over: Partial<ExternalToolRowInput> = {}): ExternalToolRowInput => ({
  serverName: 'ext-fixture',
  remoteName: 'echo',
  description: 'Returns the given text unchanged.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  requiredRoles: ['admin'],
  provenance: {
    importedVia: 'internal.mcp.import.requested.v1',
    importedAt: NOW.toISOString(),
    correlationId: 'req-1',
    requestedBy: { principal: 'u1', connectionUserId: 'brat-cli:import', clientSource: 'brat-cli' },
  },
  ...over,
});

describe('upsertExternalToolRow', () => {
  let store: FakeDocumentStore;
  let registry: ToolRegistry;

  beforeEach(() => {
    store = new FakeDocumentStore();
    registry = new ToolRegistry(store as any, logger);
  });

  it('registers a new row with the D5 identity (namespaces from the resolver: external/<server>)', async () => {
    const outcome = await upsertExternalToolRow(registry, input(), NOW);
    expect(outcome.status).toBe('registered');
    const row = store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo');
    expect(row).toMatchObject({
      id: 'mcp:ext-fixture/echo',
      canonicalName: 'ext-fixture.echo',
      namespaces: ['external/ext-fixture'],
      source: 'mcp',
      status: 'active',
      sourceMetadata: {
        mcpServer: { name: 'ext-fixture' },
        external: {
          remoteName: 'echo', importedVia: 'internal.mcp.import.requested.v1', importedAt: NOW.toISOString(), correlationId: 'req-1',
          requestedBy: { principal: 'u1', connectionUserId: 'brat-cli:import', clientSource: 'brat-cli' },
        },
      },
      rbac: { userRoles: { required: ['admin'], denied: [] } },
      inputSchema: input().inputSchema,
    });
    expect(logger.debug).not.toHaveBeenCalledWith(expect.anything(), 'tool_registry.namespaces_auto_assigned');
  });

  it('reports unchanged for an identical re-discovery and writes nothing', async () => {
    await upsertExternalToolRow(registry, input(), NOW);
    const before = JSON.stringify(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo'));
    const outcome = await upsertExternalToolRow(registry, input({ requiredRoles: ['admin'], provenance: { importedVia: 'discovery', importedAt: 'later' } }), NOW);
    expect(outcome.status).toBe('unchanged');
    expect(JSON.stringify(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo'))).toBe(before);
  });

  it('reports unchanged when the stored schema only differs in key order (PostgreSQL JSONB order)', async () => {
    await upsertExternalToolRow(registry, input(), NOW);
    // JSONB returns shorter keys first: type, required, properties.
    await store.set(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo', {
      inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
    }, true);
    const outcome = await upsertExternalToolRow(registry, input({ provenance: { importedVia: 'discovery', importedAt: 'later' } }), NOW);
    expect(outcome.status).toBe('unchanged');
    expect(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo')?.sourceMetadata?.external?.importedVia).toBe('internal.mcp.import.requested.v1');
  });

  it('still reports a reordered array (required) as a schema change', async () => {
    const schema = { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] };
    await upsertExternalToolRow(registry, input({ inputSchema: schema }), NOW);
    const outcome = await upsertExternalToolRow(registry, input({ inputSchema: { ...schema, required: ['b', 'a'] } }), NOW);
    expect(outcome.status === 'updated' && outcome.changes.map((c) => c.field)).toEqual(['inputSchema']);
  });

  it('persists a changed description, schema and roles, keeps status and lifecycle', async () => {
    await upsertExternalToolRow(registry, input(), NOW);
    await store.set(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo', { status: 'degraded', lifecycle: { degradedBy: 'external.unreachable' } }, true);
    const schema = { type: 'object', properties: { text: { type: 'string' }, upper: { type: 'boolean' } } };
    const outcome = await upsertExternalToolRow(registry, input({
      description: 'Echoes text.', inputSchema: schema, requiredRoles: ['admin', 'mod'],
      provenance: { importedVia: 'internal.mcp.import.requested.v1', importedAt: 'later', correlationId: 'req-2' },
    }), NOW);
    expect(outcome.status).toBe('updated');
    expect(outcome.status === 'updated' && outcome.changes.map((c) => c.field)).toEqual(['description', 'inputSchema', 'rbac.userRoles.required']);
    const row = store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo');
    expect(row).toMatchObject({
      description: 'Echoes text.', inputSchema: schema, rbac: { userRoles: { required: ['admin', 'mod'] } },
      status: 'degraded', lifecycle: { degradedBy: 'external.unreachable' },
      sourceMetadata: { mcpServer: { name: 'ext-fixture' }, external: { remoteName: 'echo', correlationId: 'req-2' } },
    });
  });

  it('never adopts or overwrites a row of another origin (same id), and leaves it byte-identical', async () => {
    const bitRow = { ...buildExternalToolRow(input(), NOW), sourceMetadata: { mcpServer: { name: 'utility' } }, description: 'bit tool' };
    store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo', bitRow);
    const before = JSON.stringify(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo'));
    const outcome = await upsertExternalToolRow(registry, input(), NOW);
    expect(outcome).toEqual({ status: 'conflict', id: 'mcp:ext-fixture/echo', reason: expect.stringMatching(/belongs to utility/) });
    expect(JSON.stringify(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo'))).toBe(before);
  });

  it('never claims a same-origin row that was not written by an import (no external provenance)', async () => {
    store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo', { ...buildExternalToolRow(input(), NOW), sourceMetadata: { mcpServer: { name: 'ext-fixture' } } });
    expect((await upsertExternalToolRow(registry, input(), NOW)).status).toBe('conflict');
  });

  it('reports a canonical-name clash with another row as a conflict', async () => {
    store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:other', { id: 'mcp:other', canonicalName: 'ext-fixture.echo', sourceMetadata: { mcpServer: { name: 'utility' } } });
    const outcome = await upsertExternalToolRow(registry, input(), NOW);
    expect(outcome.status).toBe('conflict');
    expect(store.peek(TOOL_REGISTRY_COLLECTION, 'mcp:ext-fixture/echo')).toBeUndefined();
  });
});
