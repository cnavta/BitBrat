import { readFileSync } from 'fs';
import path from 'path';
import { NAMESPACE_PATTERN } from '../../common/mcp/namespace-endpoints';
import {
  apiErrorSchema,
  comparisonSchema,
  endpointObservationSchema,
  inquirySchema,
  inspectionSchema,
  NAMESPACE_PATH_PATTERN,
  resolvedConfigurationSchema,
  sessionSchema,
} from '../tool-workbench';

describe('tool-workbench contracts', () => {
  it('imports nothing but zod, so the web application can use the file through an alias', () => {
    const source = readFileSync(path.join(__dirname, '..', 'tool-workbench.ts'), 'utf8');
    const imports = [...source.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gms)].map((m) => m[1]);
    const dynamic = [...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    const requires = [...source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    expect(imports).toEqual(['zod']);
    expect(dynamic).toEqual([]);
    expect(requires).toEqual([]);
  });

  it('keeps the namespace rule equal to the one tool-orchestrator clients use', () => {
    expect(NAMESPACE_PATH_PATTERN.source).toBe(NAMESPACE_PATTERN.source);
  });

  it('accepts a complete configuration with a consumer and a notice', () => {
    expect(
      resolvedConfigurationSchema.safeParse({
        ref: 'consumer:llm-bot',
        label: 'llm-bot as deployed',
        source: 'consumer',
        endpoints: ['ns:utility', 'root'],
        resolvedAt: '2026-12-11T00:00:00Z',
        notes: { rejected: [], collapsed: [], duplicates: [] },
        consumer: { id: 'llm-bot', connections: [{ serverName: 'tool-orchestrator:utility', endpoint: 'ns:utility', status: 'connected' }] },
      }).success,
    ).toBe(true);
  });

  it('rejects a configuration whose endpoint is a URL', () => {
    expect(
      resolvedConfigurationSchema.safeParse({
        ref: 'root', label: 'Root', source: 'inline', endpoints: ['http://x/mcp'], resolvedAt: 'now',
        notes: { rejected: [], collapsed: [], duplicates: [] },
      }).success,
    ).toBe(false);
  });

  it('validates an observation, including a failed one with an error and no advertisements', () => {
    const base = { endpoint: 'ns:utility', path: '/mcp/utility', startedAt: 't', capturedAt: 't', durationMs: 5, pages: 0, count: 0, fromCache: false, advertisements: [] };
    expect(endpointObservationSchema.safeParse({ ...base, state: 'failed', error: { code: 'timeout', message: 'x' } }).success).toBe(true);
    expect(endpointObservationSchema.safeParse({ ...base, state: 'complete' }).success).toBe(true);
    expect(endpointObservationSchema.safeParse({ ...base, state: 'weird' }).success).toBe(false);
    expect(endpointObservationSchema.safeParse({ ...base, state: 'complete', path: 'http://h/mcp' }).success).toBe(false);
  });

  it('separates asserted from unresolved identity', () => {
    const adv = (identity: unknown) => ({ endpoint: 'root', path: '/mcp', startedAt: 't', capturedAt: 't', durationMs: 1, state: 'complete', pages: 1, count: 1, fromCache: false, advertisements: [{ endpoint: 'root', name: 'n', identity }] });
    expect(endpointObservationSchema.safeParse(adv({ kind: 'endpoint-asserted', toolId: 'mcp:x', derivation: 'bare', registryRecord: 'found' })).success).toBe(true);
    expect(endpointObservationSchema.safeParse(adv({ kind: 'unresolved', reason: 'no-assertion' })).success).toBe(true);
    expect(endpointObservationSchema.safeParse(adv({ kind: 'endpoint-asserted', derivation: 'bare' })).success).toBe(false);
    expect(endpointObservationSchema.safeParse(adv({ kind: 'guess', toolId: 'x' })).success).toBe(false);
  });

  it('parses inquiry parameters from URL strings and drops nothing it knows', () => {
    const r = inquirySchema.parse({ env: 'staging', q: 'grockle', a: 'root', b: 'consumer:llm-bot', diff: '1', sel: 'tool:mcp:get_state', refresh: '1' });
    expect(r).toMatchObject({ env: 'staging', q: 'grockle', diff: true, refresh: true });
    expect(inquirySchema.safeParse({ source: 'file' }).success).toBe(false);
    expect(inquirySchema.safeParse({ a: 'http://x' }).success).toBe(false);
    expect(inquirySchema.safeParse({ sel: 'adv:http://x|n' }).success).toBe(false);
  });

  it('describes the error envelope, the session and an empty comparison and inspection', () => {
    expect(apiErrorSchema.safeParse({ error: { code: 'forbidden', message: 'no', details: { uid: 'twitch:1' } } }).success).toBe(true);
    expect(apiErrorSchema.safeParse({ error: { code: 'teapot', message: 'no' } }).success).toBe(false);
    expect(sessionSchema.safeParse({ authenticated: false, permissions: [], environment: 'staging', loginMethods: ['token'], modules: [] }).success).toBe(true);
    const cfg = { ref: 'root', label: 'Root', source: 'inline', endpoints: ['root'], resolvedAt: 't', notes: { rejected: [], collapsed: [], duplicates: [] } };
    expect(comparisonSchema.safeParse({ environment: 'e', generatedAt: 't', sides: { a: { configuration: cfg, observations: [] }, b: { configuration: cfg, observations: [] } }, rows: [], summary: { same: 0, spelling: 0, onlyA: 0, onlyB: 0, indeterminate: 0, unresolved: 0 }, registry: { available: true } }).success).toBe(true);
    expect(inspectionSchema.safeParse({ selection: 'tool:x', resolution: 'not-found', fields: {}, advertisements: [], observations: [], missing: ['registry-record'] }).success).toBe(true);
  });
});
