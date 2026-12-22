/**
 * Sprint 381 BL-005 golden test: the toolNamespaces section in architecture.yaml, applied to every row of the
 * staging registry (BL-001 fixture) after the TA §4.1 renames, gives exactly the TA §4 assignments.
 *
 * The expected table below is written from technical-architecture.md §4.1/§4.2 by hand, independently of the YAML,
 * so a YAML edit that moves a tool fails here until the TA (and this table) agree.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { ToolNamespacesSchema, validateToolNamespaces } from '../contract';
import { createNamespaceResolver, originSegment } from '../resolver';

const repoRoot = path.resolve(__dirname, '../../../..');
const FIXTURE = path.join(__dirname, 'fixtures/staging-registry-2026-12-19.tsv');

/** TA §4.1 source renames: `<origin>:<old canonicalName>` → new canonicalName. */
const RENAMES: Record<string, string> = {
  'image-gen-mcp:generate_image': 'image.generate',
  'composition:grockle': 'image.generate_with_notes',
  'story-engine-mcp:start_story': 'story.start',
  'story-engine-mcp:get_current_scene': 'story.get_scene',
  'story-engine-mcp:process_action': 'story.take_action',
  'story-engine-mcp:commit_scene': 'story.save_scene',
  'story-engine-mcp:update_world_state': 'story.update_world',
  'utility:bid.getMax': 'bid.highest',
  'utility:bid.getMin': 'bid.lowest',
  'utility:bid.getClosest': 'bid.closest',
  'state-engine:get_state': 'state.get',
  'state-engine:get_state_prefix': 'state.list',
  'state-engine:propose_mutation': 'state.propose',
  'scheduler:create_schedule': 'schedule.create',
  'scheduler:get_schedule': 'schedule.get',
  'scheduler:list_schedules': 'schedule.list',
  'scheduler:update_schedule': 'schedule.update',
  'scheduler:delete_schedule': 'schedule.delete',
  'event-router:create_rule': 'rule.create',
  'event-router:get_rule': 'rule.get',
  'event-router:list_rules': 'rule.list',
  'event-stream-analyzer:event_stream_analyzer.observer.create': 'observer.create',
  'event-stream-analyzer:event_stream_analyzer.observer.update': 'observer.update',
  'event-stream-analyzer:event_stream_analyzer.observer.remove': 'observer.remove',
  'event-stream-analyzer:event_stream_analyzer.observer.list': 'observer.list',
  'event-stream-analyzer:event_stream_analyzer.observer.status': 'observer.status',
  'event-stream-analyzer:event_stream_analyzer.metrics.get': 'observer.metrics',
  'tool-orchestrator:tool.trace_request': 'tool.trace',
  'tool-orchestrator:tool.get_health': 'tool.health',
  'tool-orchestrator:tool.get_metrics': 'tool.invocations',
  'tool-orchestrator:tool.update_config': 'tool.configure',
  'tool-orchestrator:tool.advertisement.explain': 'tool.explain',
  'tool-orchestrator:model.get_metrics': 'model.metrics',
  'auth:ban_user': 'user.ban',
  'auth:update_user': 'user.update',
  'auth:create_api_token': 'token.create',
};

/** TA §4.1 registry-level names for external tools (`as:`). */
const AS_NAMES: Record<string, string> = {
  'tavily-web-search:tavily-search': 'web.search',
  'tavily-web-search:tavily-extract': 'web.extract',
};

const D = 'admin/diagnostics';
/** TA §4.1: functional tool (new name) → namespaces, capability first then views sorted. */
const EXPECTED: Record<string, string[]> = {
  'image.generate': ['chat/creative'],
  'image.generate_with_notes': ['chat/creative'],
  ...Object.fromEntries(['start', 'get_scene', 'take_action', 'save_scene', 'update_world'].map((v) => [`story.${v}`, ['chat/story']])),
  ...Object.fromEntries(
    ['create', 'submit', 'list', 'close', 'results', 'highest', 'lowest', 'closest'].map((v) => [`bid.${v}`, ['chat/bidding']]),
  ),
  ...Object.fromEntries(['create', 'get', 'increment', 'list', 'snapshot', 'delete'].map((v) => [`counter.${v}`, ['chat/counters']])),
  'tavily-search': ['research/web'],
  'tavily-extract': ['research/web'],
  'state.get': ['data/state', 'chat/memory'],
  'state.list': ['data/state'],
  'state.propose': ['data/state'],
  'claim.event.retrieve': ['data/claims', D],
  'claim.event.status': ['data/claims', D],
  'claim.event.exists': ['data/claims'],
  'claim.blob.store': ['data/claims'],
  'claim.blob.retrieve': ['data/claims'],
  'claim.blob.exists': ['data/claims'],
  ...Object.fromEntries(['create', 'get', 'list', 'update', 'delete'].map((v) => [`schedule.${v}`, ['automation/schedules']])),
  'reflex.stats': ['automation/reflexes', D],
  ...Object.fromEntries(['create', 'update', 'delete', 'list', 'test'].map((v) => [`reflex.${v}`, ['automation/reflexes']])),
  ...Object.fromEntries(['create', 'get', 'list'].map((v) => [`rule.${v}`, ['automation/routing']])),
  'observer.metrics': ['automation/observers', D],
  ...Object.fromEntries(['create', 'update', 'remove', 'list', 'status'].map((v) => [`observer.${v}`, ['automation/observers']])),
  'tool.trace': ['admin/tools', D],
  'tool.health': ['admin/tools', D],
  'tool.metrics': ['admin/tools', D],
  'tool.invocations': ['admin/tools', D],
  ...Object.fromEntries(['list', 'get', 'refresh_health', 'configure', 'explain'].map((v) => [`tool.${v}`, ['admin/tools']])),
  ...Object.fromEntries(
    ['register', 'get', 'list', 'list_tools', 'stats', 'delete'].map((v) => [`composition.${v}`, ['admin/compositions']]),
  ),
  'model.metrics': ['admin/models', D],
  ...Object.fromEntries(['register', 'get', 'list'].map((v) => [`model.${v}`, ['admin/models']])),
  'user.ban': ['admin/identity', 'chat/moderation'],
  'user.update': ['admin/identity'],
  'token.create': ['admin/identity'],
};

interface Row {
  id: string;
  canonicalName: string;
  source: string;
  origin: string;
}

function loadFixture(): Row[] {
  return fs
    .readFileSync(FIXTURE, 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const [id, canonicalName, source, origin] = l.split('\t');
      return { id, canonicalName, source, origin };
    });
}

describe('golden: architecture.yaml toolNamespaces × staging registry (TA §4)', () => {
  const arch = yaml.load(fs.readFileSync(path.join(repoRoot, 'architecture.yaml'), 'utf8')) as any;
  const section = ToolNamespacesSchema.parse(arch.toolNamespaces);
  const services = Object.keys(arch.services);
  const resolver = createNamespaceResolver(section, { services });
  const rows = loadFixture();

  const resolved = rows.map((row) => {
    const origin = row.source === 'composition' ? 'composition' : originSegment(row.origin);
    const canonicalName = RENAMES[`${origin}:${row.canonicalName}`] ?? row.canonicalName;
    const result = resolver.resolve({ originService: origin, canonicalName, source: row.source });
    const advertised = canonicalName.startsWith('bit.') ? `${origin}.${canonicalName}` : (result.advertisedName ?? canonicalName);
    return { row, origin, canonicalName, result, advertised };
  });

  it('the fixture is the 289-row staging export and every rename applies to exactly one row', () => {
    expect(rows).toHaveLength(289);
    const keys = new Set(resolved.map((r) => `${r.origin}:${r.row.canonicalName}`));
    expect(Object.keys(RENAMES).filter((k) => !keys.has(k))).toEqual([]);
    expect(Object.keys(RENAMES)).toHaveLength(36); // 35 source renames + grockle; plus 2 `as:` names = TA's 38
  });

  it('the section passes validateToolNamespaces', () => {
    expect(validateToolNamespaces(section, { services })).toEqual([]);
  });

  it('declares the 16 capabilities of TA §3 plus chat/progress (Sprint 384), 3 views, 5 groups and 3 holdings', () => {
    const byKind = (k: string) => Object.keys(section).filter((p) => section[p].kind === k).sort();
    expect(byKind('capability')).toHaveLength(17);
    expect(byKind('capability')).toContain('chat/progress');
    expect(byKind('capability')).toContain('automation/stream');
    expect(byKind('view')).toEqual(['admin/diagnostics', 'chat/memory', 'chat/moderation']);
    expect(byKind('group')).toEqual(['admin', 'automation', 'chat', 'data', 'research']);
    expect(byKind('holding')).toEqual(['external', 'fleet', 'unassigned']);
  });

  it('the progress tool lands only in chat/progress (Sprint 384; not in the fixture, which predates it)', () => {
    const result = resolver.resolve({ originService: 'utility', canonicalName: 'agent.sendProgressUpdate', source: 'mcp' });
    expect(result).toMatchObject({ namespaces: ['chat/progress'], reason: 'mapped' });
  });

  it('nothing is unassigned or external', () => {
    expect(resolved.filter((r) => r.result.reason !== 'mapped' && r.result.reason !== 'control-plane').map((r) => r.row.id)).toEqual([]);
  });

  it('every bit.* row (215) lands only in fleet/<service>', () => {
    const bits = resolved.filter((r) => r.canonicalName.startsWith('bit.'));
    expect(bits).toHaveLength(215);
    for (const r of bits) expect(r.result.namespaces).toEqual([`fleet/${r.origin}`]);
    expect(new Set(bits.map((r) => r.origin)).size).toBe(19);
  });

  it('every functional row (74) gets exactly its TA §4.1 namespaces', () => {
    const functional = resolved.filter((r) => !r.canonicalName.startsWith('bit.'));
    expect(functional).toHaveLength(74);
    const actual = Object.fromEntries(functional.map((r) => [r.canonicalName, r.result.namespaces]));
    expect(actual).toEqual(EXPECTED);
  });

  it('external tools get their TA names through as:', () => {
    const external = resolved.filter((r) => r.origin === 'tavily-web-search');
    expect(Object.fromEntries(external.map((r) => [`${r.origin}:${r.canonicalName}`, r.advertised]))).toEqual(AS_NAMES);
  });

  it('every advertised name is unique and fits the 128-character limit', () => {
    const names = resolved.map((r) => r.advertised);
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    expect(dupes).toEqual([]);
    expect(names.filter((n) => n.length > 128)).toEqual([]);
  });
});
