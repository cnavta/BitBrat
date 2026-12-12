import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACKAGE_DIR, readSources } from './sources';

/**
 * The types of technical-architecture.md section 4 exist once, in `src/types/tool-workbench.ts`, and reach this
 * package only through the `@contracts` alias. A copy would drift from what the server sends.
 */
const CONTRACT_FILE = resolve(PACKAGE_DIR, '..', '..', 'src', 'types', 'tool-workbench.ts');

/** The reference types of section 4.1 to 4.3: parsed on the server (references.ts), shipped to the page as plain strings. */
const REFERENCE_TYPES = ['EndpointRef', 'ConfigRef', 'SelectionRef'];

const contractNames = (): string[] =>
  [...readFileSync(CONTRACT_FILE, 'utf8').matchAll(/^export (?:const|type|interface|function|class|enum) (\w+)/gm)].map((m) => m[1] as string);

/** Module specifiers of the static imports, re-exports and dynamic imports in a source text. */
const importSpecifiers = (text: string): string[] =>
  [...text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
    (m) => (m[1] ?? m[2] ?? m[3]) as string,
  );

const DECLARATION = (name: string): RegExp =>
  new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(?:const|let|var|type|interface|class|enum|function)\\s+${name}\\b`);

describe('the shared contracts', () => {
  it('are read from the real contract file (a long list, with the names the pages rely on)', () => {
    const names = contractNames();
    expect(names.length).toBeGreaterThan(60);
    expect(names).toEqual(expect.arrayContaining(['Session', 'sessionSchema', 'Inquiry', 'inquirySchema', 'Comparison', 'Inspection', 'Explanation', 'apiErrorSchema']));
  });

  it('are not declared again anywhere under web/admin-ui/src', () => {
    const names = [...contractNames(), ...REFERENCE_TYPES];
    const offences: string[] = [];
    for (const file of readSources().filter((f) => /\.(ts|tsx)$/.test(f.path))) {
      file.text.split('\n').forEach((line, i) => {
        for (const name of names) if (DECLARATION(name).test(line)) offences.push(`${file.path}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offences).toEqual([]);
  });

  it('are imported only through @contracts, and no import climbs out of the package', () => {
    const offences: string[] = [];
    let seen = 0;
    for (const file of readSources().filter((f) => /\.(ts|tsx)$/.test(f.path))) {
      for (const spec of importSpecifiers(file.text)) {
        seen++;
        if (/tool-workbench|\/src\/(?:types|common|services)\//.test(spec)) offences.push(`${file.path}: ${spec}`);
        if (spec.startsWith('.') && !resolve(dirname(resolve(PACKAGE_DIR, file.path)), spec).startsWith(PACKAGE_DIR)) offences.push(`${file.path}: ${spec}`);
      }
    }
    expect(seen).toBeGreaterThan(50);
    expect(offences).toEqual([]);
  });

  it('finds a declaration and an import it should forbid (the scan itself works)', () => {
    expect(DECLARATION('Session').test('export type Session = { a: 1 };')).toBe(true);
    expect(DECLARATION('Session').test('  interface Session {')).toBe(true);
    expect(DECLARATION('sessionSchema').test('const sessionSchema = z.object({});')).toBe(true);
    expect(DECLARATION('Session').test('import type { Session } from "@contracts";')).toBe(false);
    expect(DECLARATION('Session').test('type SessionView = Session;')).toBe(false);
    expect(
      importSpecifiers(
        ["import { a } from '@contracts';", "import type { B,", '  C } from "../../../../src/types/tool-workbench";', "export * from './x';", "import './side-effect';", "const m = await import('./lazy');", "// import { z } from 'nope';"].join('\n'),
      ),
    ).toEqual(['@contracts', '../../../../src/types/tool-workbench', './x', './side-effect', './lazy']);
  });
});
