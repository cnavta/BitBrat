import { describe, expect, it } from 'vitest';
import { readSources } from './sources';

/**
 * The address bar is the only store of inquiry state, and the session lives in a server-set cookie the page cannot
 * read (technical-architecture.md 8.2, D-16). So nothing under `src` may use browser storage. The names are built from
 * pieces so this file does not contain what it forbids.
 */
const FORBIDDEN = ['local' + 'Storage', 'session' + 'Storage', 'indexed' + 'DB'];

/**
 * Tests may prove that nothing was stored: they may empty the stores and read their length, nothing more. Each allowed
 * line is listed in full, so any other use of storage in any file fails here.
 */
const ALLOWED: Record<string, string[]> = {
  'src/test/setup.ts': ['window.' + 'local' + 'Storage.clear();', 'window.' + 'session' + 'Storage.clear();'],
  'src/app/login.test.tsx': ['expect(window.' + 'local' + 'Storage.length).toBe(0);', 'expect(window.' + 'session' + 'Storage.length).toBe(0);'],
};

describe('browser storage', () => {
  it('is not used by any file under web/admin-ui/src, except tests that prove nothing was stored', () => {
    const offences: string[] = [];
    for (const file of readSources()) {
      const allowed = new Set(ALLOWED[file.path] ?? []);
      file.text.split('\n').forEach((line, i) => {
        if (FORBIDDEN.some((word) => line.includes(word)) && !allowed.has(line.trim())) offences.push(`${file.path}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offences).toEqual([]);
  });

  it('also covers index.html and reads a real set of files', () => {
    const paths = readSources().map((f) => f.path);
    expect(paths).toContain('index.html');
    expect(paths).toContain('src/lib/inquiry.ts');
    expect(paths.length).toBeGreaterThan(20);
  });

  it('keeps every allowed line real: an allowance for a line that is gone must be removed', () => {
    const files = new Map(readSources().map((f) => [f.path, f.text.split('\n').map((l) => l.trim())]));
    for (const [path, lines] of Object.entries(ALLOWED)) {
      for (const line of lines) expect(files.get(path), path).toContain(line);
    }
  });
});
