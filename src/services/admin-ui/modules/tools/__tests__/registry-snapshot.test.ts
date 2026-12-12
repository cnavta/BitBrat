import { OrchestratorError } from '../orchestrator-client';
import { parseToolList, RegistrySnapshotService } from '../registry-snapshot';

const WHO = { uid: 'twitch:1' };
const tool = (id: string, over: Record<string, unknown> = {}) => ({
  id, canonicalName: id.split(':')[1], description: `about ${id}`, source: 'mcp', status: 'active', namespaces: ['utility'], inputSchema: { big: 'x' }, provenance: {}, ...over,
});

describe('parseToolList', () => {
  it('keeps the catalog fields and drops the rest of a registry row', () => {
    const parsed = parseToolList({ tools: [tool('mcp:a')], count: 1 });
    expect(parsed).toEqual({ rows: [{ id: 'mcp:a', canonicalName: 'a', description: 'about mcp:a', source: 'mcp', status: 'active', namespaces: ['utility'] }], dropped: 0 });
  });

  it('treats missing optional fields as empty rather than inventing values', () => {
    const parsed = parseToolList({ tools: [{ id: 'mcp:b' }] });
    expect(parsed?.rows).toEqual([{ id: 'mcp:b', canonicalName: '', source: '', status: '', namespaces: [] }]);
    expect('description' in (parsed?.rows[0] ?? {})).toBe(false);
  });

  it('ignores non-string namespaces and drops rows without a string ID', () => {
    const parsed = parseToolList({ tools: [tool('mcp:c', { namespaces: ['ok', 7, null, 'also'] }), { canonicalName: 'x' }, null, 'str', { id: '' }, { id: 5 }] });
    expect(parsed?.rows.map((r) => r.id)).toEqual(['mcp:c']);
    expect(parsed?.rows[0].namespaces).toEqual(['ok', 'also']);
    expect(parsed?.dropped).toBe(5);
  });

  it('is null for a payload without a tools array', () => {
    for (const bad of [null, undefined, [], 'x', {}, { tools: null }, { tools: {} }]) expect(parseToolList(bad)).toBeNull();
  });
});

describe('RegistrySnapshotService', () => {
  const make = (call: jest.Mock, ttlMs = 15000) => {
    let clock = 1_000_000;
    const warn = jest.fn();
    const service = new RegistrySnapshotService({ client: { callTool: call }, ttlMs, now: () => clock, logger: { warn } });
    return { service, warn, advance: (ms: number) => { clock += ms; } };
  };

  it('reads tool.list with no filter, as the caller, and returns rows, IDs and the snapshot time', async () => {
    const call = jest.fn(async () => ({ tools: [tool('mcp:a'), tool('mcp:b')] }));
    const { service } = make(call);
    const snap = await service.get(WHO);
    expect(call).toHaveBeenCalledWith('tool.list', {}, WHO);
    expect(snap).toMatchObject({ available: true, snapshotAt: '1970-01-01T00:16:40.000Z' });
    if (snap.available) {
      expect(snap.rows.map((r) => r.id)).toEqual(['mcp:a', 'mcp:b']);
      expect(snap.ids).toEqual(new Set(['mcp:a', 'mcp:b']));
    }
  });

  it('reuses a snapshot for the TTL, then reads again', async () => {
    const call = jest.fn(async () => ({ tools: [tool('mcp:a')] }));
    const { service, advance } = make(call);
    await service.get(WHO);
    advance(14_999);
    await service.get(WHO);
    expect(call).toHaveBeenCalledTimes(1);
    advance(2);
    await service.get(WHO);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('refresh bypasses and replaces the snapshot', async () => {
    const call = jest.fn().mockResolvedValueOnce({ tools: [tool('mcp:old')] }).mockResolvedValue({ tools: [tool('mcp:new')] });
    const { service } = make(call);
    await service.get(WHO);
    const refreshed = await service.get(WHO, true);
    expect(refreshed.available && refreshed.rows[0].id).toBe('mcp:new');
    const after = await service.get(WHO);
    expect(after.available && after.rows[0].id).toBe('mcp:new');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('shares one read between concurrent callers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const call = jest.fn(async () => { await gate; return { tools: [tool('mcp:a')] }; });
    const { service } = make(call);
    const both = Promise.all([service.get(WHO), service.get(WHO)]);
    release();
    await both;
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('a failed read is unavailable with the error code, is not cached, and logs the code without the message', async () => {
    const call = jest.fn()
      .mockRejectedValueOnce(new OrchestratorError('timeout', 'The endpoint did not answer within 10000 ms'))
      .mockResolvedValue({ tools: [tool('mcp:a')] });
    const { service, warn } = make(call);
    const failed = await service.get(WHO);
    expect(failed).toEqual({ available: false, error: { code: 'timeout', message: 'The endpoint did not answer within 10000 ms' } });
    expect(warn).toHaveBeenCalledWith('admin_ui.registry_unavailable', { code: 'timeout', status: undefined });
    expect((await service.get(WHO)).available).toBe(true); // retried at once
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('an unexpected payload or a non-orchestrator error is unavailable with code protocol', async () => {
    const { service } = make(jest.fn(async () => ({ nope: true })));
    expect(await service.get(WHO)).toMatchObject({ available: false, error: { code: 'protocol' } });
    const { service: thrown } = make(jest.fn(async () => { throw new Error('secret detail from somewhere'); }));
    const result = await thrown.get(WHO);
    expect(result).toMatchObject({ available: false, error: { code: 'protocol' } });
    expect(JSON.stringify(result)).not.toContain('secret detail');
  });

  it('logs how many rows were dropped', async () => {
    const { service, warn } = make(jest.fn(async () => ({ tools: [tool('mcp:a'), { nope: 1 }] })));
    await service.get(WHO);
    expect(warn).toHaveBeenCalledWith('admin_ui.registry_rows_dropped', { dropped: 1 });
  });
});
