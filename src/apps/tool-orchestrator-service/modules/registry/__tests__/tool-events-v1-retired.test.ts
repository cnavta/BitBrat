/**
 * Source guard (Sprint 72, BL-021, D18): nothing in src publishes the deprecated plain-JSON
 * internal.tool.*.v1 topics any more. The v1 constants, types, guard and schema stay in
 * src/types/events.ts for reference only.
 */
import * as fs from 'fs';
import * as path from 'path';

const srcRoot = path.resolve(__dirname, '../../../../..');
const EVENTS_TS = path.join(srcRoot, 'types', 'events.ts');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === '__fixtures__') continue;
      walk(full, out);
    } else if (/\.ts$/.test(entry.name) && !/\.(test|spec)\.ts$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('tool lifecycle v1 publishing is retired (BL-021)', () => {
  const files = walk(srcRoot).filter((f) => f !== EVENTS_TS);

  it('scans the source tree', () => {
    expect(srcRoot.endsWith(`${path.sep}src`)).toBe(true);
    expect(files.length).toBeGreaterThan(100);
  });

  it.each([
    ['v1 topic constants', /\bINTERNAL_TOOL_(REGISTERED|UPDATED|DEPRECATED|REMOVED)_V1\b/],
    ['the v1 topic map', /\bTOOL_LIFECYCLE_TOPICS\b(?!_V2)/],
    ['v1 topic literals', /['"`]internal\.tool\.(registered|updated|deprecated|removed)\.v1['"`]/],
    ['the v1 guard', /\bisToolLifecycleEventV1\b/],
  ])('no production file outside src/types/events.ts references %s', (_label, pattern) => {
    const offenders = files.filter((f) => pattern.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(srcRoot, f));
    expect(offenders).toEqual([]);
  });

  it('the publisher uses the v2 topic map and guard', () => {
    const publisher = fs.readFileSync(path.join(__dirname, '..', 'tool-event-publisher.ts'), 'utf8');
    expect(publisher).toMatch(/TOOL_LIFECYCLE_TOPICS_V2\[/);
    expect(publisher).toMatch(/isToolLifecycleEventV2\(/);
  });
});
