/**
 * Re-import refresh and removal of external servers (Sprint 72, BL-008, D9).
 */
import { isMcpImportCompletedEvent, isMcpImportFailedEvent } from '../../../../../types/events';
import { TOOL_REGISTRY_COLLECTION } from '../../lifecycle/bit-lifecycle-coordinator';
import { createHarness, importRequest, SECRET_VALUE, type Harness } from '../__fixtures__/import-harness';

const bitRow = (id: string, name: string) => ({
  id, canonicalName: name, description: 'bit tool', source: 'mcp', status: 'active', namespaces: ['utility'],
  sourceMetadata: { mcpServer: { name: 'utility' } }, rbac: { userRoles: { required: [], denied: [] } }, inputSchema: { type: 'object' },
});

describe('re-import and removal (BL-008)', () => {
  let h: Harness;
  let bitRowsBefore: string;

  beforeEach(async () => {
    h = await createHarness({
      fixture: { token: SECRET_VALUE, extraTools: 1 },
      records: {
        utility: { name: 'utility', transport: 'sse', url: 'http://utility.bitbrat.local:3000/mcp', discoverySource: 'internal.bit.started.v1' },
        'tool-orchestrator': { name: 'tool-orchestrator', transport: 'sse', url: 'http://tool-orchestrator:3000/mcp', discoverySource: 'internal.mcp.registration.v1' },
      },
    });
    h.store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:get_current_time', bitRow('mcp:get_current_time', 'get_current_time'));
    h.store.seed(TOOL_REGISTRY_COLLECTION, 'mcp:utility/bit.info', bitRow('mcp:utility/bit.info', 'bit.info'));
    bitRowsBefore = JSON.stringify(await bitRows());
  });
  afterEach(async () => {
    // Bit rows are never modified by any import or removal path.
    expect(JSON.stringify(await bitRows())).toBe(bitRowsBefore);
    await h.close();
  });

  async function bitRows() {
    return (await h.rows()).filter((r) => r.sourceMetadata?.mcpServer?.name === 'utility').sort((a, b) => a.id.localeCompare(b.id));
  }
  const externalIds = async () => (await h.rows()).filter((r) => r.sourceMetadata?.external).map((r) => r.id).sort();

  const request = (over: Record<string, unknown>, correlationId: string) => importRequest({
    serverName: 'ext-fixture', transport: 'streamable-http', url: h.url,
    auth: { type: 'bearer', secretRef: 'EXTERNAL_MCP_FIXTURE_TOKEN' }, ...over,
  } as any, { correlationId });

  it('a narrower filter deletes the excluded tools and refreshes changed ones', async () => {
    await h.handler.handle(request({ options: { toolFilter: ['echo', 'add', 'tool_1'], requiredRoles: [] } }, 'corr-1'));
    expect(await externalIds()).toEqual(['mcp:ext-fixture/add', 'mcp:ext-fixture/echo', 'mcp:ext-fixture/tool_1']);
    h.toolEvents.publishRemoved.mockClear();
    h.toolEvents.publishFieldChanges.mockClear();

    await h.handler.handle(request({ options: { toolFilter: ['echo'], requiredRoles: ['admin'] } }, 'corr-2'));
    expect(await externalIds()).toEqual(['mcp:ext-fixture/echo']);
    const reply = h.replies[1];
    expect(isMcpImportCompletedEvent(reply)).toBe(true);
    expect(reply.payload?.tools).toEqual(expect.arrayContaining([
      { name: 'echo', exposedName: 'external.ext-fixture.echo', status: 'updated', reason: 'changed: rbac.userRoles.required' },
      { name: 'add', status: 'removed', reason: 'excluded by the new toolFilter or no longer valid' },
      { name: 'tool_1', status: 'removed', reason: 'excluded by the new toolFilter or no longer valid' },
    ]));
    expect(reply.payload?.summary).toEqual({ registered: 0, updated: 1, skipped: 1, removed: 2 });
    // One entry per tool (a removed tool is not also listed as FILTERED; staging E2E S10)
    const names = reply.payload!.tools.map((t: { name: string }) => t.name);
    expect([...names].sort()).toEqual(['add', 'echo', 'fail', 'tool_1']);
    expect(reply.payload?.tools).toContainEqual({ name: 'fail', status: 'skipped', reason: 'FILTERED: not in toolFilter' });

    // tool.removed.v2 via the registry observer (trigger import, the re-import's correlationId)
    expect(h.toolEvents.publishRemoved).toHaveBeenCalledTimes(2);
    expect(h.toolEvents.publishRemoved).toHaveBeenCalledWith(
      { id: 'mcp:ext-fixture/add', origin: 'ext-fixture' },
      expect.objectContaining({ trigger: 'import', correlationId: 'corr-2', removedBy: 'tool-orchestrator' }),
    );
    // tool.updated.v2 for the changed row
    expect(h.toolEvents.publishFieldChanges).toHaveBeenCalledWith(
      { id: 'mcp:ext-fixture/echo', origin: 'ext-fixture' },
      [{ field: 'rbac.userRoles.required', oldValue: [], newValue: ['admin'] }],
      expect.objectContaining({ trigger: 'import', correlationId: 'corr-2' }),
    );
    expect(h.records.get('ext-fixture')).toMatchObject({ toolFilter: ['echo'], requestedToolFilter: ['echo'], requiredRoles: ['admin'], lastImport: { correlationId: 'corr-2' } });
  });

  it('a tool the server no longer offers is deleted on re-import', async () => {
    await h.handler.handle(request({}, 'corr-1'));
    expect(await externalIds()).toContain('mcp:ext-fixture/tool_1');
    const real = h.deps.connectAndDiscover;
    h.deps.connectAndDiscover = async (c, t) => (await real(c, t)).filter((tool) => tool.name !== 'tool_1');
    await h.handler.handle(request({}, 'corr-2'));
    expect(await externalIds()).not.toContain('mcp:ext-fixture/tool_1');
    expect(h.replies[1].payload?.tools).toContainEqual({ name: 'tool_1', status: 'removed', reason: 'no longer offered by the server' });
  });

  it('an unchanged re-import reports UNCHANGED and publishes nothing', async () => {
    await h.handler.handle(request({ options: { toolFilter: ['echo'] } }, 'corr-1'));
    h.toolEvents.publishRegistered.mockClear();
    await h.handler.handle(request({ options: { toolFilter: ['echo'] } }, 'corr-2'));
    expect(h.replies[1].payload?.tools).toContainEqual({ name: 'echo', exposedName: 'external.ext-fixture.echo', status: 'skipped', reason: 'UNCHANGED: already imported and up to date' });
    expect(h.toolEvents.publishRegistered).not.toHaveBeenCalled();
    expect(h.toolEvents.publishFieldChanges).not.toHaveBeenCalled();
    expect(h.toolEvents.publishRemoved).not.toHaveBeenCalled();
  });

  it('remove deletes all rows, disconnects, and marks the record inactive with removedAt', async () => {
    await h.handler.handle(request({}, 'corr-1'));
    expect(h.manager.getClient('ext-fixture')).toBeDefined();
    const rowCount = (await externalIds()).length;
    h.toolEvents.publishRemoved.mockClear();

    await h.handler.handle(importRequest({ action: 'remove', serverName: 'ext-fixture' }, { correlationId: 'corr-rm' }));
    expect(await externalIds()).toEqual([]);
    expect(h.manager.getClient('ext-fixture')).toBeUndefined();
    expect(h.records.get('ext-fixture')).toMatchObject({
      kind: 'external', status: 'inactive', removedAt: expect.any(String), lastImport: { correlationId: 'corr-rm', action: 'remove', outcome: 'completed' },
    });
    const reply = h.replies[1];
    expect(isMcpImportCompletedEvent(reply)).toBe(true);
    expect(reply.payload).toMatchObject({ action: 'remove', serverName: 'ext-fixture', summary: { registered: 0, updated: 0, skipped: 0, removed: rowCount } });
    expect(h.toolEvents.publishRemoved).toHaveBeenCalledTimes(rowCount);
    expect(h.toolEvents.publishRemoved).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ trigger: 'import', correlationId: 'corr-rm' }));
  });

  it('a re-import after removal reactivates the record', async () => {
    await h.handler.handle(request({}, 'corr-1'));
    await h.handler.handle(importRequest({ action: 'remove', serverName: 'ext-fixture' }, { correlationId: 'corr-rm' }));
    await h.handler.handle(request({ options: { toolFilter: ['echo'] } }, 'corr-2'));
    expect(h.records.get('ext-fixture')).toMatchObject({ status: 'active', removedAt: null, toolFilter: ['echo'] });
    expect(await externalIds()).toEqual(['mcp:ext-fixture/echo']);
  });

  it.each([
    ['NOT_FOUND for an unknown server', 'ext-unknown', 'NOT_FOUND'],
    ['NOT_EXTERNAL for a Bit record', 'utility', 'NOT_EXTERNAL'],
    ['NOT_EXTERNAL for tool-orchestrator itself', 'tool-orchestrator', 'NOT_EXTERNAL'],
  ])('remove: %s, nothing changes', async (_label, serverName, code) => {
    await h.handler.handle(request({ options: { toolFilter: ['echo'] } }, 'corr-1'));
    const rowsBefore = JSON.stringify(await h.rows());
    const recordsBefore = JSON.stringify([...h.records.entries()]);
    await h.handler.handle(importRequest({ action: 'remove', serverName }, { correlationId: 'corr-rm' }));
    expect(isMcpImportFailedEvent(h.replies[1])).toBe(true);
    expect(h.replies[1].payload?.error.code).toBe(code);
    expect(JSON.stringify(await h.rows())).toBe(rowsBefore);
    expect(JSON.stringify([...h.records.entries()])).toBe(recordsBefore);
  });

  it('removal needs the same authorization as import', async () => {
    await h.handler.handle(request({}, 'corr-1'));
    const before = await externalIds();
    await h.handler.handle(importRequest({ action: 'remove', serverName: 'ext-fixture' }, {
      correlationId: 'corr-rm', principal: { uid: 'u', authenticated: true, permissions: [], injected: false },
    }));
    expect(h.replies[1].payload?.error.code).toBe('FORBIDDEN');
    expect(await externalIds()).toEqual(before);
  });
});
