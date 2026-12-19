/**
 * Sprint 381 BL-003: tool namespace contract rules. Each rule has one passing and one failing case.
 */
import {
  ToolNamespacesSchema,
  globToRegExp,
  parseToolEntry,
  validateToolNamespaces,
  type ToolNamespaces,
} from '../contract';

const services = ['utility', 'auth', 'state-engine', 'image-gen-mcp', 'obs-mcp'];

function parse(raw: unknown): ToolNamespaces {
  return ToolNamespacesSchema.parse(raw);
}

function issuesFor(raw: unknown): string[] {
  return validateToolNamespaces(parse(raw), { services }).map((i) => `${i.path}: ${i.message}`);
}

const cap = (tools: unknown[], extra: Record<string, unknown> = {}) => ({ kind: 'capability', description: 'd', tools, ...extra });
const view = (tools: unknown[], extra: Record<string, unknown> = {}) => ({ kind: 'view', description: 'd', tools, ...extra });

describe('ToolNamespacesSchema (structure)', () => {
  it('accepts every entry form and defaults audience and tools', () => {
    const s = parse({
      chat: { kind: 'group', description: 'Audience-facing interaction' },
      'chat/bidding': cap(['utility:bid.*'], { audience: ['chat'] }),
      'research/web': cap([{ match: 'tavily-web-search:tavily-search', as: 'web.search' }]),
      fleet: { kind: 'holding', description: 'Control plane of one Bit' },
    });
    expect(s.chat).toEqual({ kind: 'group', description: 'Audience-facing interaction', audience: [], tools: [] });
    expect(s['chat/bidding'].audience).toEqual(['chat']);
  });

  it('rejects a view without a description', () => {
    expect(ToolNamespacesSchema.safeParse({ 'chat/memory': { kind: 'view', tools: ['state-engine:state.get'] } }).success).toBe(false);
    expect(ToolNamespacesSchema.safeParse({ 'chat/memory': { kind: 'view', description: '  ', tools: ['state-engine:state.get'] } }).success).toBe(false);
  });

  it('rejects an unknown kind and unknown keys', () => {
    expect(ToolNamespacesSchema.safeParse({ a: { kind: 'bucket', description: 'd' } }).success).toBe(false);
    expect(ToolNamespacesSchema.safeParse({ a: { kind: 'capability', description: 'd', tools: [], extra: 1 } }).success).toBe(false);
    expect(ToolNamespacesSchema.safeParse({ a: cap([{ match: 'x:y', alias: 'z' }]) }).success).toBe(false);
  });
});

describe('validateToolNamespaces', () => {
  it('accepts a valid section (TA §5.2 example)', () => {
    expect(
      issuesFor({
        chat: { kind: 'group', description: 'Audience-facing interaction' },
        'chat/bidding': cap(['utility:bid.*']),
        'admin/identity': cap(['auth:user.*', 'auth:token.create']),
        'chat/moderation': view(['auth:user.ban']),
        'research/web': cap([
          { match: 'tavily-web-search:tavily-search', as: 'web.search' },
          { match: 'tavily-web-search:tavily-extract', as: 'web.extract' },
        ]),
        'chat/creative': cap(['image-gen-mcp:image.*', 'composition:image.generate_with_notes']),
        'automation/stream': cap(['obs-mcp:*']),
        fleet: { kind: 'holding', description: 'd' },
        external: { kind: 'holding', description: 'd' },
        unassigned: { kind: 'holding', description: 'd' },
      }),
    ).toEqual([]);
  });

  describe('namespace path (NAMESPACE_PATTERN)', () => {
    it('accepts lowercase segments', () => expect(issuesFor({ 'data/state': cap(['state-engine:state.*']) })).toEqual([]));
    it('rejects an invalid path', () => {
      expect(issuesFor({ 'Data/State': cap(['state-engine:state.*']) })).toEqual([expect.stringContaining("invalid namespace path 'Data/State'")]);
      expect(issuesFor({ 'data//state': cap(['state-engine:state.*']) })).toEqual([expect.stringContaining('invalid namespace path')]);
    });
    it('rejects a capability deeper than 2 levels', () => {
      expect(issuesFor({ 'a/b/c': cap(['utility:x.y']) })).toEqual([expect.stringContaining('deeper than 2 levels')]);
    });
    it('rejects a capability under a generated holding namespace', () => {
      expect(issuesFor({ 'fleet/utility': cap(['utility:x.y']) })).toEqual([expect.stringContaining("reserved 'fleet' namespace")]);
    });
  });

  describe('holding and group entries', () => {
    it('rejects a holding entry at another path', () => {
      expect(issuesFor({ parking: { kind: 'holding', description: 'd' } })).toEqual([expect.stringContaining('must be one of fleet, external, unassigned')]);
    });
    it('rejects a nested group and tools on a group or holding entry', () => {
      expect(issuesFor({ 'chat/x': { kind: 'group', description: 'd' } })).toEqual([expect.stringContaining('single top-level segment')]);
      expect(issuesFor({ chat: { kind: 'group', description: 'd', tools: ['utility:bid.*'] } })).toEqual([expect.stringContaining('must not list tools')]);
    });
    it('rejects a capability or view with no tools', () => {
      expect(issuesFor({ 'chat/x': cap([]) })).toEqual([expect.stringContaining('lists no tools')]);
    });
  });

  describe('unknown service', () => {
    it('accepts platform services and compositions in the string form', () => {
      expect(issuesFor({ 'chat/creative': cap(['image-gen-mcp:image.generate', 'composition:image.generate_with_notes']) })).toEqual([]);
    });
    it('rejects an unknown service in the string form, naming the entry', () => {
      expect(issuesFor({ 'chat/bidding': cap(['utilty:bid.*']) })).toEqual([
        expect.stringMatching(/^toolNamespaces\.chat\/bidding\.tools\[0\]: unknown service 'utilty'/),
      ]);
    });
    it('accepts an external server in the object form, with or without as', () => {
      expect(issuesFor({ 'research/web': cap([{ match: 'ext-weather:forecast' }, { match: 'tavily-web-search:tavily-search', as: 'web.search' }]) })).toEqual([]);
    });
    it('rejects a malformed pattern', () => {
      expect(issuesFor({ 'chat/bidding': cap(['bid.*']) })).toEqual([expect.stringContaining("invalid tool pattern 'bid.*'")]);
    });
  });

  describe('bit.* patterns', () => {
    it('accepts a leading wildcard (bit.* rows are resolved to fleet first)', () => {
      expect(issuesFor({ 'automation/stream': cap(['obs-mcp:*']) })).toEqual([]);
    });
    it.each(['utility:bit.health', 'utility:bit.*', 'utility:bi*'])('rejects %s', (pattern) => {
      expect(issuesFor({ 'chat/x': cap([pattern]) })).toEqual([expect.stringContaining('bit.* control-plane tools')]);
    });
  });

  describe('as (advertised-name override)', () => {
    it('rejects as on a platform service', () => {
      expect(issuesFor({ 'chat/creative': cap([{ match: 'image-gen-mcp:generate_image', as: 'image.generate' }]) })).toEqual([
        expect.stringContaining("only allowed for external servers; rename 'image-gen-mcp:generate_image' in its source"),
      ]);
    });
    it('rejects as on a glob, a badly formed as and a reused as', () => {
      expect(issuesFor({ 'research/web': cap([{ match: 'ext-a:*', as: 'web.search' }]) })).toEqual([expect.stringContaining('is a glob')]);
      expect(issuesFor({ 'research/web': cap([{ match: 'ext-a:search', as: 'Web-Search' }]) })).toEqual([expect.stringContaining('<noun>.<verb>')]);
      expect(
        issuesFor({ 'research/web': cap([{ match: 'ext-a:search', as: 'web.search' }, { match: 'ext-b:search', as: 'web.search' }]) }),
      ).toEqual([expect.stringContaining("'as: web.search' is already used in research/web")]);
    });
  });

  describe('one capability per tool', () => {
    it('accepts the same tool in a capability and a view', () => {
      expect(issuesFor({ 'admin/identity': cap(['auth:user.ban']), 'chat/moderation': view(['auth:user.ban']) })).toEqual([]);
    });
    it('rejects the same pattern in two capability entries', () => {
      expect(issuesFor({ 'admin/identity': cap(['auth:user.ban']), 'chat/moderation': cap(['auth:user.ban']) })).toEqual([
        expect.stringContaining("'auth:user.ban' is in two capability namespaces ('admin/identity' and 'chat/moderation')"),
      ]);
    });
  });

  describe('views', () => {
    it('accepts a view tool covered by a capability glob', () => {
      expect(issuesFor({ 'data/state': cap(['state-engine:state.*']), 'chat/memory': view(['state-engine:state.get']) })).toEqual([]);
    });
    it('rejects a view tool that no capability covers', () => {
      expect(issuesFor({ 'data/state': cap(['state-engine:state.*']), 'chat/memory': view(['auth:user.ban']) })).toEqual([
        expect.stringMatching(/^toolNamespaces\.chat\/memory\.tools\[0\]: view tool 'auth:user\.ban' matches no capability entry/),
      ]);
    });
    it('rejects as on a view entry', () => {
      expect(
        issuesFor({ 'research/web': cap([{ match: 'ext-a:search', as: 'web.search' }]), 'chat/x': view([{ match: 'ext-a:search', as: 'web.find' }]) }),
      ).toEqual([expect.stringContaining("'as' belongs on the capability entry")]);
    });
  });
});

describe('helpers', () => {
  it('globToRegExp: * spans dots, ? is one character, other characters are literal', () => {
    expect(globToRegExp('bid.*').test('bid.highest')).toBe(true);
    expect(globToRegExp('*').test('a.b.c')).toBe(true);
    expect(globToRegExp('state.ge?').test('state.get')).toBe(true);
    expect(globToRegExp('state.get').test('stateXget')).toBe(false);
  });

  it('parseToolEntry splits both forms', () => {
    expect(parseToolEntry('utility:bid.*')).toEqual({ service: 'utility', glob: 'bid.*', objectForm: false });
    expect(parseToolEntry({ match: 'ext-a:search', as: 'web.search' })).toEqual({ service: 'ext-a', glob: 'search', objectForm: true, as: 'web.search' });
    expect(parseToolEntry('no-colon')).toBeNull();
  });
});
