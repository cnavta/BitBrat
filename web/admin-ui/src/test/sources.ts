import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The web package directory (`web/admin-ui`), found from this file so tests run from anywhere. */
export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface SourceFile {
  /** Path relative to the package, with `/` separators. */
  path: string;
  text: string;
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
}

/** Every text source the web package ships or tests: everything under `src` and `index.html`. */
export function readSources(): SourceFile[] {
  const files: string[] = [];
  walk(join(PACKAGE_DIR, 'src'), files);
  files.push(join(PACKAGE_DIR, 'index.html'));
  return files
    .filter((f) => /\.(ts|tsx|css|html|json)$/.test(f))
    .map((f) => ({ path: relative(PACKAGE_DIR, f).split('\\').join('/'), text: readFileSync(f, 'utf8') }));
}
