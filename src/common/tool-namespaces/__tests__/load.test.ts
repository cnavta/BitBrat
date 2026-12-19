/**
 * Sprint 381 BL-007: loading the resolver from architecture.yaml, failing closed.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { loadToolNamespaces } from '../load';

const input = { originService: 'utility', canonicalName: 'bid.create', source: 'mcp' };

describe('loadToolNamespaces', () => {
  it('loads the repository architecture.yaml', () => {
    const arch = yaml.load(fs.readFileSync(path.resolve(__dirname, '../../../../architecture.yaml'), 'utf8'));
    const loaded = loadToolNamespaces(arch);
    expect(loaded.status).toBe('ok');
    expect(loaded.issues).toEqual([]);
    expect(loaded.resolver.resolve(input).namespaces).toEqual(['chat/bidding']);
  });

  it('missing section: maps nothing (fail closed to unassigned/<service>)', () => {
    const loaded = loadToolNamespaces({ services: { utility: {} } });
    expect(loaded.status).toBe('missing');
    expect(loaded.resolver.resolve(input).namespaces).toEqual(['unassigned/utility']);
  });

  it('missing document: no service is known, so an MCP origin is held as external/<server> (also in no profile)', () => {
    for (const doc of [null, undefined, {}]) {
      const loaded = loadToolNamespaces(doc);
      expect(loaded.status).toBe('missing');
      expect(loaded.resolver.resolve(input).namespaces).toEqual(['external/utility']);
      expect(loaded.resolver.resolve({ ...input, source: 'internal' }).namespaces).toEqual(['unassigned/utility']);
    }
  });

  it('structurally invalid section: status invalid with issue paths, maps nothing', () => {
    const loaded = loadToolNamespaces({ services: { utility: {} }, toolNamespaces: { 'chat/bidding': { kind: 'capability', tools: ['utility:bid.*'] } } });
    expect(loaded.status).toBe('invalid');
    expect(loaded.issues[0].path).toBe('toolNamespaces.chat/bidding.description');
    expect(loaded.resolver.resolve(input).namespaces).toEqual(['unassigned/utility']);
  });

  it('semantically invalid section: status invalid, maps nothing', () => {
    const loaded = loadToolNamespaces({
      services: { utility: {} },
      toolNamespaces: { 'chat/bidding': { kind: 'capability', description: 'd', tools: ['utilty:bid.*'] } },
    });
    expect(loaded.status).toBe('invalid');
    expect(loaded.issues[0].message).toContain("unknown service 'utilty'");
    expect(loaded.resolver.resolve(input).namespaces).toEqual(['unassigned/utility']);
  });
});
