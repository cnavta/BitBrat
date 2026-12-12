/**
 * Sprint 73 (BL-002): namespace list parsing (D4) and endpoint URL building (D6).
 */
import cases from './fixtures/namespace-normalization-cases.json';
import {
  isNamespaceListSet,
  NAMESPACE_PATTERN,
  namespaceEndpointUrl,
  namespaceServerName,
  normalizeNamespaceList,
  normalizeNamespacePath,
  orchestratorBase,
  parseNamespaceList,
  toNamespaceSegment,
} from '../namespace-endpoints';

describe('isNamespaceListSet', () => {
  it.each([
    [undefined, false],
    [null, false],
    ['', false],
    ['   ', false],
    [',,', true],
    ['platform', true],
  ])('%p -> %p', (raw, expected) => {
    expect(isNamespaceListSet(raw as any)).toBe(expected);
  });
});

describe('parseNamespaceList', () => {
  it('returns nothing for an unset or blank value', () => {
    expect(parseNamespaceList(undefined)).toEqual({ namespaces: [], rejected: [], collapsed: [], duplicates: [] });
    expect(parseNamespaceList('  ')).toEqual({ namespaces: [], rejected: [], collapsed: [], duplicates: [] });
  });

  it('applies the plan example: trims, lowercases, drops empty entries, collapses covered descendants', () => {
    const parsed = parseNamespaceList('platform, Domain/Creative ,,platform/admin');
    expect(parsed.namespaces).toEqual(['platform', 'domain/creative']);
    expect(parsed.collapsed).toEqual([{ namespace: 'platform/admin', coveredBy: 'platform' }]);
    expect(parsed.rejected).toEqual([]);
    expect(parsed.duplicates).toEqual([]);
  });

  it.each([
    ['/platform/', ['platform']],
    ['//domain/creative//', ['domain/creative']],
    ['EXTERNAL', ['external']],
    ['a-b,c1/d-2', ['a-b', 'c1/d-2']],
  ])('normalizes %p', (raw, expected) => {
    expect(parseNamespaceList(raw).namespaces).toEqual(expected);
  });

  it('de-duplicates after normalization and reports each duplicate once', () => {
    const parsed = parseNamespaceList('platform,PLATFORM,/platform/,domain');
    expect(parsed.namespaces).toEqual(['platform', 'domain']);
    expect(parsed.duplicates).toEqual(['platform']);
  });

  it.each([
    ['bad ns!'],
    ['a//b'],
    ['under_score'],
    ['dot.ted'],
    ['ünïcode'],
  ])('rejects %p with a reason', (entry) => {
    const parsed = parseNamespaceList(`platform,${entry}`);
    expect(parsed.namespaces).toEqual(['platform']);
    expect(parsed.rejected).toEqual([{ entry, reason: expect.any(String) }]);
  });

  it('rejects an entry that is only slashes', () => {
    expect(parseNamespaceList('/,//').rejected).toEqual([
      { entry: '/', reason: 'empty after removing slashes' },
      { entry: '//', reason: 'empty after removing slashes' },
    ]);
  });

  it('yields no namespaces when every entry is invalid or empty', () => {
    expect(parseNamespaceList('bad ns!,,').namespaces).toEqual([]);
    expect(parseNamespaceList(',,').namespaces).toEqual([]);
  });

  it('collapses on segment boundaries only (platforms is not under platform)', () => {
    const parsed = parseNamespaceList('platform,platforms/obs,platform/admin/config');
    expect(parsed.namespaces).toEqual(['platform', 'platforms/obs']);
    expect(parsed.collapsed).toEqual([{ namespace: 'platform/admin/config', coveredBy: 'platform' }]);
  });

  it('collapses a descendant listed before its ancestor', () => {
    const parsed = parseNamespaceList('domain/creative,domain');
    expect(parsed.namespaces).toEqual(['domain']);
    expect(parsed.collapsed).toEqual([{ namespace: 'domain/creative', coveredBy: 'domain' }]);
  });
});

describe('orchestratorBase / namespaceEndpointUrl', () => {
  it.each([
    'http://h:3030',
    'http://h:3030/',
    'http://h:3030/mcp',
    'http://h:3030/mcp/',
  ])('%s gives http://h:3030/mcp/<ns> and http://h:3030/mcp for legacy', (url) => {
    expect(orchestratorBase(url)).toEqual({ base: 'http://h:3030', suffix: '' });
    expect(namespaceEndpointUrl(url, 'domain/creative')).toBe('http://h:3030/mcp/domain/creative');
    expect(namespaceEndpointUrl(url)).toBe('http://h:3030/mcp');
  });

  it('drops and reports a path below /mcp, so /mcp never nests', () => {
    expect(orchestratorBase('http://h:3030/mcp/platform')).toEqual({ base: 'http://h:3030', suffix: '', droppedPath: 'platform' });
    expect(orchestratorBase('http://h:3030/mcp/platform/mcp/')).toEqual({ base: 'http://h:3030', suffix: '', droppedPath: 'platform/mcp' });
    expect(namespaceEndpointUrl('http://h:3030/mcp/platform', 'external')).toBe('http://h:3030/mcp/external');
    expect(namespaceEndpointUrl('http://h:3030/mcp/platform')).toBe('http://h:3030/mcp');
  });

  it('keeps a base path before /mcp (reverse proxy prefix)', () => {
    expect(namespaceEndpointUrl('https://gw.example.com/orchestrator/mcp', 'platform')).toBe('https://gw.example.com/orchestrator/mcp/platform');
    expect(namespaceEndpointUrl('https://gw.example.com/orchestrator/', 'platform')).toBe('https://gw.example.com/orchestrator/mcp/platform');
  });

  it('does not treat a segment that only contains "mcp" as the /mcp segment', () => {
    expect(namespaceEndpointUrl('http://mcp-host:3000/mcp-proxy', 'platform')).toBe('http://mcp-host:3000/mcp-proxy/mcp/platform');
  });

  it('keeps a query string on every endpoint', () => {
    expect(namespaceEndpointUrl('http://h:3030/mcp?x=1', 'platform')).toBe('http://h:3030/mcp/platform?x=1');
  });

  it('keeps the current default URL unchanged in legacy mode', () => {
    expect(namespaceEndpointUrl('http://tool-orchestrator:3000/mcp')).toBe('http://tool-orchestrator:3000/mcp');
    expect(namespaceEndpointUrl('http://tool-orchestrator:3030/mcp')).toBe('http://tool-orchestrator:3030/mcp');
  });

  it.each(['http://h:3030', 'http://h:3030/', 'http://h:3030/mcp', 'http://h:3030/mcp/', 'http://h:3030/mcp/platform', 'http://h:3030/mcp/platform/mcp'])(
    'never builds a URL with /mcp twice from %s',
    (url) => {
      for (const ns of [undefined, 'platform', 'domain/creative']) {
        expect(namespaceEndpointUrl(url, ns)).not.toMatch(/\/mcp\/.*\/mcp/);
      }
    },
  );
});

describe('namespaceServerName', () => {
  it('prefixes the namespace', () => {
    expect(namespaceServerName('domain/creative')).toBe('tool-orchestrator:domain/creative');
  });
});

describe('toNamespaceSegment (Sprint 75, BL-028)', () => {
  it.each(cases.segments as Array<[string, string | null]>)('%j gives %j', (input, expected) => {
    expect(toNamespaceSegment(input)).toBe(expected);
  });

  it('gives tavily-web-search for the name staging has', () => {
    expect(toNamespaceSegment('Tavily Web Search')).toBe('tavily-web-search');
  });

  it('does not transliterate: letters outside a-z become a hyphen and are stripped at the ends', () => {
    expect(toNamespaceSegment('ünï')).toBe('n');
    expect(toNamespaceSegment('café')).toBe('caf');
    expect(toNamespaceSegment('日本語')).toBeNull();
  });

  it('gives null for anything that is not a string', () => {
    for (const value of [undefined, null, 5, {}, ['a']]) expect(toNamespaceSegment(value as unknown as string)).toBeNull();
  });
});

describe('normalizeNamespacePath (Sprint 75, BL-028)', () => {
  it.each(cases.paths as Array<[string, string | null]>)('%j gives %j', (input, expected) => {
    expect(normalizeNamespacePath(input)).toBe(expected);
  });

  it('gives null for anything that is not a string', () => {
    for (const value of [undefined, null, 5, {}, ['a']]) expect(normalizeNamespacePath(value as unknown as string)).toBeNull();
  });

  it('always gives a path the pattern accepts, and is idempotent (3000 generated inputs)', () => {
    const alphabet = ['a', 'B', 'z', '0', '9', ' ', '-', '_', '/', '.', '!', '\t', 'é', 'Z', '--', '//'];
    let seed = 12345;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    let usable = 0;
    for (let i = 0; i < 3000; i++) {
      const length = next(12);
      let input = '';
      for (let j = 0; j < length; j++) input += alphabet[next(alphabet.length)];
      const once = normalizeNamespacePath(input);
      // Nothing is left exactly when the input has no ASCII letter or digit.
      expect(once === null).toBe(!/[a-z0-9]/i.test(input));
      if (once === null) continue;
      usable++;
      expect(NAMESPACE_PATTERN.test(once)).toBe(true);
      expect(normalizeNamespacePath(once)).toBe(once);
    }
    expect(usable).toBeGreaterThan(1000);
  });

  it('leaves a path that is already valid alone', () => {
    for (const valid of ['platform', 'platform/admin', 'ai/models', 'domain/creative', 'a-b/c-d', 'x1/y2/z3']) {
      expect(normalizeNamespacePath(valid)).toBe(valid);
    }
  });
});

describe('normalizeNamespaceList (Sprint 75, BL-028)', () => {
  it('normalises, drops the unusable, removes duplicates and keeps the first-seen order', () => {
    expect(normalizeNamespaceList(['Tavily Web Search', 'tavily-web-search', '!!!', 'B', 'a', 'b', ''])).toEqual(['tavily-web-search', 'b', 'a']);
  });

  it('gives an empty list for an empty list or for entries that are all unusable', () => {
    expect(normalizeNamespaceList([])).toEqual([]);
    expect(normalizeNamespaceList(['', '///', '!!!'])).toEqual([]);
  });

  it('leaves valid namespaces unchanged and in order', () => {
    const valid = ['platform/admin', 'platform', 'admin', 'ai/models'];
    expect(normalizeNamespaceList(valid)).toEqual(valid);
  });

  it('does not change the list it is given', () => {
    const input = ['B', 'b'];
    normalizeNamespaceList(input);
    expect(input).toEqual(['B', 'b']);
  });
});
