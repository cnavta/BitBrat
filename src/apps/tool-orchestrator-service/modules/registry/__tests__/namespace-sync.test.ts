/**
 * Sprint 381 BL-007: namespace assignment for new rows and the off/report/apply sync for existing rows.
 */
import { ToolNamespacesSchema } from '../../../../../common/tool-namespaces/contract';
import { createNamespaceResolver } from '../../../../../common/tool-namespaces/resolver';
import type { ToolRegistryDocument } from '../../types';
import {
  applyAssignment,
  driftOf,
  parseNamespaceSyncMode,
  syncNamespaces,
} from '../namespace-sync';

const resolver = createNamespaceResolver(
  ToolNamespacesSchema.parse({
    'chat/bidding': { kind: 'capability', description: 'd', tools: ['utility:bid.*'] },
    'data/state': { kind: 'capability', description: 'd', tools: ['state-engine:state.*'] },
    'chat/memory': { kind: 'view', description: 'd', tools: ['state-engine:state.get'] },
    'research/web': { kind: 'capability', description: 'd', tools: [{ match: 'tavily-web-search:tavily-search', as: 'web.search' }] },
  }),
  { services: ['utility', 'state-engine', 'auth'] },
);

const row = (id: string, canonicalName: string, server: string, over: Partial<ToolRegistryDocument> = {}): ToolRegistryDocument =>
  ({ id, canonicalName, source: 'mcp', sourceMetadata: { mcpServer: { name: server } }, status: 'active', ...over }) as ToolRegistryDocument;

const logger = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });

describe('parseNamespaceSyncMode', () => {
  it('defaults to report, accepts the three modes in any case, and flags anything else', () => {
    expect(parseNamespaceSyncMode(undefined)).toEqual({ mode: 'report' });
    expect(parseNamespaceSyncMode('')).toEqual({ mode: 'report' });
    expect(parseNamespaceSyncMode('APPLY')).toEqual({ mode: 'apply' });
    expect(parseNamespaceSyncMode(' off ')).toEqual({ mode: 'off' });
    expect(parseNamespaceSyncMode('yes')).toEqual({ mode: 'report', invalid: 'yes' });
  });
});

describe('applyAssignment (new rows)', () => {
  it('sets namespaces from the resolver, replacing whatever the writer put there', () => {
    const r = applyAssignment(resolver, row('mcp:state.get', 'state.get', 'state-engine', { namespaces: ['state-engine'] }), logger());
    expect(r.namespaces).toEqual(['data/state', 'chat/memory']);
    expect(r.advertisedName).toBeUndefined();
  });

  it('sets the advertised-name override of an external tool', () => {
    const r = applyAssignment(resolver, row('mcp:tavily-search', 'tavily-search', 'Tavily Web Search'), logger());
    expect(r).toMatchObject({ namespaces: ['research/web'], advertisedName: 'web.search' });
  });

  it('writes an unmapped tool to unassigned/<origin> and logs namespace_unassigned at warn', () => {
    const log = logger();
    const r = applyAssignment(resolver, row('mcp:user.ban', 'user.ban', 'auth'), log);
    expect(r.namespaces).toEqual(['unassigned/auth']);
    expect(log.warn).toHaveBeenCalledWith('tool_registry.namespace_unassigned', expect.objectContaining({ toolId: 'mcp:user.ban', reason: 'no-match' }));
  });

  it('keeps the namespaces of a manually assigned row', () => {
    const r = applyAssignment(resolver, row('mcp:bid.create', 'bid.create', 'utility', { namespaces: ['x/y'], namespaceAssignment: 'manual' }), logger());
    expect(r.namespaces).toEqual(['x/y']);
  });
});

describe('driftOf', () => {
  it('none when the namespaces match as a set and the name agrees', () => {
    expect(driftOf(resolver, row('a', 'state.get', 'state-engine', { namespaces: ['chat/memory', 'data/state'] }))).toBeNull();
    expect(driftOf(resolver, row('t', 'tavily-search', 'tavily-web-search', { namespaces: ['research/web'], advertisedName: 'web.search' }))).toBeNull();
  });

  it('a null override counts as none', () => {
    expect(driftOf(resolver, row('b', 'bid.create', 'utility', { namespaces: ['chat/bidding'], advertisedName: null }))).toBeNull();
  });

  it('reports actual and expected namespaces and names', () => {
    expect(driftOf(resolver, row('b', 'bid.create', 'utility', { namespaces: ['utility'] }))).toEqual({
      toolId: 'b',
      actual: { namespaces: ['utility'] },
      expected: { namespaces: ['chat/bidding'] },
      manual: false,
    });
    expect(driftOf(resolver, row('t', 'tavily-search', 'tavily-web-search', { namespaces: ['research/web'] }))).toMatchObject({
      expected: { namespaces: ['research/web'], advertisedName: 'web.search' },
    });
  });
});

describe('syncNamespaces', () => {
  const rows = () => [
    row('ok', 'state.list', 'state-engine', { namespaces: ['data/state'] }),
    row('drift', 'bid.create', 'utility', { namespaces: ['utility'] }),
    row('manual', 'bid.close', 'utility', { namespaces: ['mine'], namespaceAssignment: 'manual' }),
    row('stale-override', 'state.propose', 'state-engine', { namespaces: ['data/state'], advertisedName: 'old.name' }),
  ];

  it('off: checks nothing and writes nothing', async () => {
    const write = jest.fn();
    const log = logger();
    expect(await syncNamespaces({ mode: 'off', rows: rows(), resolver, write, logger: log })).toEqual({
      mode: 'off', checked: 0, drifted: 0, applied: 0, skippedManual: 0, failed: 0,
    });
    expect(write).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });

  it('report: logs each drift with actual and expected, writes nothing', async () => {
    const write = jest.fn();
    const log = logger();
    const r = await syncNamespaces({ mode: 'report', rows: rows(), resolver, write, logger: log });
    expect(r).toEqual({ mode: 'report', checked: 4, drifted: 3, applied: 0, skippedManual: 1, failed: 0 });
    expect(write).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith('tool_registry.namespace_drift', expect.objectContaining({
      toolId: 'drift', actual: { namespaces: ['utility'] }, expected: { namespaces: ['chat/bidding'] },
    }));
  });

  it('apply: rewrites drifted rows (clearing a stale override with null), skips manual ones, logs each change', async () => {
    const write = jest.fn().mockResolvedValue(undefined);
    const log = logger();
    const r = await syncNamespaces({ mode: 'apply', rows: rows(), resolver, write, logger: log });
    expect(r).toEqual({ mode: 'apply', checked: 4, drifted: 3, applied: 2, skippedManual: 1, failed: 0 });
    expect(write.mock.calls).toEqual([
      ['drift', { namespaces: ['chat/bidding'], advertisedName: null }],
      ['stale-override', { namespaces: ['data/state'], advertisedName: null }],
    ]);
    expect(log.info).toHaveBeenCalledWith('tool_registry.namespace_synced', expect.objectContaining({ toolId: 'drift' }));
    expect(log.info).toHaveBeenCalledWith('tool_registry.namespace_drift', expect.objectContaining({ toolId: 'manual', manual: true }));
  });

  it('apply: a failed write is counted and logged, and the sync continues', async () => {
    const write = jest.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue(undefined);
    const log = logger();
    const r = await syncNamespaces({ mode: 'apply', rows: rows(), resolver, write, logger: log });
    expect(r).toMatchObject({ applied: 1, failed: 1 });
    expect(log.error).toHaveBeenCalledWith('tool_registry.namespace_sync_failed', { toolId: 'drift', error: 'db down' });
  });
});
