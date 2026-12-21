/**
 * Sprint 381 BL-004: the pure namespace resolver.
 */
import { ToolNamespacesSchema } from '../contract';
import { createNamespaceResolver } from '../resolver';

const section = ToolNamespacesSchema.parse({
  chat: { kind: 'group', description: 'Audience-facing interaction' },
  'chat/bidding': { kind: 'capability', description: 'd', tools: ['utility:bid.*'] },
  'chat/creative': { kind: 'capability', description: 'd', tools: ['image-gen-mcp:image.*', 'composition:image.generate_with_notes'] },
  'data/state': { kind: 'capability', description: 'd', tools: ['state-engine:state.*'] },
  'chat/memory': { kind: 'view', description: 'd', tools: ['state-engine:state.get'] },
  'admin/diagnostics': { kind: 'view', description: 'd', tools: ['state-engine:state.get', 'tool-orchestrator:tool.trace'] },
  'admin/tools': { kind: 'capability', description: 'd', tools: ['tool-orchestrator:tool.*'] },
  'research/web': {
    kind: 'capability',
    description: 'd',
    tools: [{ match: 'tavily-web-search:tavily-search', as: 'web.search' }, { match: 'tavily-web-search:tavily-extract' }],
  },
  'automation/stream': { kind: 'capability', description: 'd', tools: ['obs-mcp:*'] },
  fleet: { kind: 'holding', description: 'd' },
});
const services = ['utility', 'image-gen-mcp', 'state-engine', 'tool-orchestrator', 'obs-mcp', 'auth'];
const resolver = createNamespaceResolver(section, { services });

describe('createNamespaceResolver', () => {
  it('bit.* goes only to fleet/<origin>, even when a capability glob would match', () => {
    expect(resolver.resolve({ originService: 'obs-mcp', canonicalName: 'bit.health', source: 'mcp' })).toEqual({
      namespaces: ['fleet/obs-mcp'],
      unassigned: false,
      reason: 'control-plane',
    });
    expect(resolver.resolve({ originService: 'tool-orchestrator', canonicalName: 'bit.info', source: 'internal' }).namespaces).toEqual([
      'fleet/tool-orchestrator',
    ]);
  });

  it('a functional tool resolves to its capability (glob match)', () => {
    expect(resolver.resolve({ originService: 'utility', canonicalName: 'bid.highest', source: 'mcp' })).toEqual({
      namespaces: ['chat/bidding'],
      unassigned: false,
      reason: 'mapped',
    });
  });

  it('capability first, then every matching view, sorted and de-duplicated', () => {
    expect(resolver.resolve({ originService: 'state-engine', canonicalName: 'state.get', source: 'mcp' }).namespaces).toEqual([
      'data/state',
      'admin/diagnostics',
      'chat/memory',
    ]);
    expect(resolver.resolve({ originService: 'state-engine', canonicalName: 'state.list', source: 'mcp' }).namespaces).toEqual(['data/state']);
  });

  it('tool-orchestrator own rows use origin tool-orchestrator', () => {
    expect(resolver.resolve({ originService: 'tool-orchestrator', canonicalName: 'tool.trace', source: 'internal' }).namespaces).toEqual([
      'admin/tools',
      'admin/diagnostics',
    ]);
  });

  it('compositions use origin composition whatever originService says', () => {
    expect(resolver.resolve({ originService: 'grockle', canonicalName: 'image.generate_with_notes', source: 'composition' }).namespaces).toEqual([
      'chat/creative',
    ]);
    expect(resolver.resolve({ originService: 'composition', canonicalName: 'other', source: 'composition' })).toMatchObject({
      namespaces: ['unassigned/composition'],
      unassigned: true,
    });
  });

  it('an external tool gets the as override; the origin display name is normalised', () => {
    expect(resolver.resolve({ originService: 'Tavily Web Search', canonicalName: 'tavily-search', source: 'mcp' })).toEqual({
      namespaces: ['research/web'],
      advertisedName: 'web.search',
      unassigned: false,
      reason: 'mapped',
    });
    expect(resolver.resolve({ originService: 'tavily-web-search', canonicalName: 'tavily-extract', source: 'mcp' })).toEqual({
      namespaces: ['research/web'],
      unassigned: false,
      reason: 'mapped',
    });
  });

  it('an unmapped external tool goes to external/<server>, not unassigned', () => {
    expect(resolver.resolve({ originService: 'ext-weather', canonicalName: 'forecast', source: 'mcp' })).toEqual({
      namespaces: ['external/ext-weather'],
      unassigned: false,
      reason: 'external',
    });
  });

  it('an unmapped platform tool fails closed to unassigned/<origin>', () => {
    expect(resolver.resolve({ originService: 'auth', canonicalName: 'user.ban', source: 'mcp' })).toEqual({
      namespaces: ['unassigned/auth'],
      unassigned: true,
      reason: 'no-match',
    });
    expect(resolver.resolve({ originService: 'tool-orchestrator', canonicalName: 'model.get', source: 'internal' }).namespaces).toEqual([
      'unassigned/tool-orchestrator',
    ]);
  });

  it('a match in two capabilities fails closed and names the conflict', () => {
    const ambiguous = createNamespaceResolver(
      ToolNamespacesSchema.parse({
        'a/x': { kind: 'capability', description: 'd', tools: ['utility:bid.*'] },
        'a/y': { kind: 'capability', description: 'd', tools: ['utility:bid.create'] },
      }),
      { services },
    );
    expect(ambiguous.resolve({ originService: 'utility', canonicalName: 'bid.create', source: 'mcp' })).toEqual({
      namespaces: ['unassigned/utility'],
      unassigned: true,
      reason: 'ambiguous',
      conflicts: ['a/x', 'a/y'],
    });
  });

  it('a view match without a capability fails closed', () => {
    const viewOnly = createNamespaceResolver(
      ToolNamespacesSchema.parse({ 'chat/moderation': { kind: 'view', description: 'd', tools: ['auth:user.ban'] } }),
      { services },
    );
    expect(viewOnly.resolve({ originService: 'auth', canonicalName: 'user.ban', source: 'mcp' }).namespaces).toEqual(['unassigned/auth']);
  });

  it('an absent section maps nothing', () => {
    const empty = createNamespaceResolver(undefined, { services });
    expect(empty.resolve({ originService: 'utility', canonicalName: 'bid.create', source: 'mcp' }).namespaces).toEqual(['unassigned/utility']);
    expect(empty.resolve({ originService: 'utility', canonicalName: 'bit.info', source: 'mcp' }).namespaces).toEqual(['fleet/utility']);
  });

  it('an origin with no usable characters becomes unknown', () => {
    expect(resolver.resolve({ originService: '***', canonicalName: 'x.y', source: 'internal' }).namespaces).toEqual(['unassigned/unknown']);
  });

  it('is deterministic: same input, same output, regardless of section key order', () => {
    const reversed = createNamespaceResolver(
      Object.fromEntries(Object.entries(section).reverse()) as typeof section,
      { services: [...services].reverse() },
    );
    const input = { originService: 'state-engine', canonicalName: 'state.get', source: 'mcp' as const };
    expect(reversed.resolve(input)).toEqual(resolver.resolve(input));
    expect(resolver.resolve(input)).toEqual(resolver.resolve(input));
  });
});
