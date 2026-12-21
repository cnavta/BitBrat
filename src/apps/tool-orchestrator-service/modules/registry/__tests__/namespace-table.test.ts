/**
 * Sprint 381 BL-008: the namespace table planned from architecture.yaml.
 */
import { ToolNamespacesSchema } from '../../../../../common/tool-namespaces/contract';
import { displayNameOf, planNamespaceTable } from '../namespace-table';

const section = ToolNamespacesSchema.parse({
  chat: { kind: 'group', description: 'Audience-facing interaction', audience: ['chat'] },
  'chat/bidding': { kind: 'capability', description: 'Bidding', audience: ['chat'], tools: ['utility:bid.*'] },
  'chat/memory': { kind: 'view', description: 'Memory', audience: ['chat'], tools: ['utility:bid.list'] },
  'admin/tools': { kind: 'capability', description: 'Tools', audience: ['admin'], tools: ['tool-orchestrator:tool.*'] },
  fleet: { kind: 'holding', description: 'Control plane of one Bit', audience: ['ops'] },
  unassigned: { kind: 'holding', description: 'Unmapped', audience: ['admin'] },
});

const plan = (usedPaths: string[] = [], existingPaths: string[] = []) =>
  planNamespaceTable({ section, services: ['utility', 'tool-orchestrator'], usedPaths, existingPaths });

describe('planNamespaceTable', () => {
  it('one row per entry, with description, audience, kind, parent and display name; no tool count', () => {
    const rows = plan().upsert;
    expect(rows.find((r) => r.path === 'chat/bidding')).toEqual({
      path: 'chat/bidding', parent: 'chat', displayName: 'Chat / Bidding', description: 'Bidding', audience: ['chat'], kind: 'capability', source: 'architecture.yaml',
    });
    expect(rows.find((r) => r.path === 'chat/memory')).toMatchObject({ kind: 'view' });
    expect(rows.every((r) => !('toolCount' in r))).toBe(true);
  });

  it('adds fleet/<service> for every platform service, with the fleet audience', () => {
    expect(plan().upsert.find((r) => r.path === 'fleet/tool-orchestrator')).toMatchObject({
      parent: 'fleet', kind: 'holding-child', description: 'Control plane (bit.*) of tool-orchestrator', audience: ['ops'],
    });
  });

  it('adds implied parents without an entry as groups', () => {
    expect(plan().upsert.find((r) => r.path === 'admin')).toMatchObject({ kind: 'group', parent: null, description: 'Namespaces under admin' });
  });

  it('adds external/<server> and unassigned/<origin> children that rows use; external gets an implied holding parent', () => {
    const rows = plan(['external/ext-weather', 'unassigned/auth']).upsert;
    expect(rows.find((r) => r.path === 'external/ext-weather')).toMatchObject({ kind: 'holding-child', description: expect.stringContaining('ext-weather') });
    expect(rows.find((r) => r.path === 'external')).toMatchObject({ kind: 'holding' });
    expect(rows.find((r) => r.path === 'unassigned/auth')).toMatchObject({ kind: 'holding-child', audience: ['admin'] });
  });

  it('keeps a path a registry row still uses but the mapping does not name, as unlisted', () => {
    const p = plan(['domain/creative', 'chat/bidding'], ['domain/creative', 'platform/admin']);
    expect(p.unlisted).toEqual(['domain/creative']);
    expect(p.upsert.find((r) => r.path === 'domain/creative')).toMatchObject({ kind: 'unlisted' });
    expect(p.remove).toEqual(['platform/admin']);
  });

  it('deletes existing rows nothing wants or uses', () => {
    expect(plan([], ['monitoring', 'chat/bidding', 'platforms/obs']).remove).toEqual(['monitoring', 'platforms/obs']);
  });

  it('is sorted by path and deterministic', () => {
    const a = plan(['unassigned/auth']);
    expect(a.upsert.map((r) => r.path)).toEqual([...a.upsert.map((r) => r.path)].sort());
    expect(plan(['unassigned/auth'])).toEqual(a);
  });

  it('without a section: fleet rows and used paths only', () => {
    const p = planNamespaceTable({ section: undefined, services: ['utility'], usedPaths: ['unassigned/utility'], existingPaths: [] });
    expect(p.upsert.map((r) => r.path)).toEqual(['fleet', 'fleet/utility', 'unassigned', 'unassigned/utility']);
  });
});

describe('displayNameOf', () => {
  it('capitalises words and separates levels', () => {
    expect(displayNameOf('admin/tool-orchestrator')).toBe('Admin / Tool Orchestrator');
  });
});
