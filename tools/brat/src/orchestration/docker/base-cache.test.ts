/**
 * Sprint 75 (BL-020): the base image now contains the built admin-ui web application (Dockerfile.base), so its cache
 * key must change when anything under web/ changes, and must not change for what the image build recreates there.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { computeBaseCacheKey } from './base-cache';

describe('computeBaseCacheKey and web/', () => {
  let root: string;
  const savedCeiling = process.env.GIT_CEILING_DIRECTORIES;

  const write = (rel: string, content: string): void => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  };
  const commitAll = (message: string): void => {
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', message);
  };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brat-base-cache-')));
    // git must not find a repository above the temporary directory: the "without git" cases depend on it.
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(root);
    write('package.json', '{}\n');
    write('package-lock.json', '{}\n');
    write('Dockerfile.base', 'FROM scratch\n');
    write('src/a.ts', 'export const a = 1;\n');
    write('web/admin-ui/package.json', '{}\n');
    write('web/admin-ui/src/main.tsx', 'export {};\n');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    if (savedCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = savedCeiling;
  });

  describe('in a git repository (committed tree)', () => {
    beforeEach(() => {
      git('init', '-q');
      commitAll('one');
    });

    it('is stable while nothing is committed', () => {
      expect(computeBaseCacheKey(root)).toBe(computeBaseCacheKey(root));
    });

    it('changes when a committed file under web/ changes', () => {
      const before = computeBaseCacheKey(root);
      write('web/admin-ui/src/main.tsx', 'export const changed = true;\n');
      commitAll('two');
      expect(computeBaseCacheKey(root)).not.toBe(before);
    });

    it('changes when a file is added under web/', () => {
      const before = computeBaseCacheKey(root);
      write('web/admin-ui/src/new-view.tsx', 'export {};\n');
      commitAll('two');
      expect(computeBaseCacheKey(root)).not.toBe(before);
    });

    it('does not change for a commit that touches neither src/, web/ nor the build inputs', () => {
      const before = computeBaseCacheKey(root);
      write('README.md', 'notes\n');
      commitAll('two');
      expect(computeBaseCacheKey(root)).toBe(before);
    });

    it('does not change for untracked files (dependencies and built output are not tracked)', () => {
      write('.gitignore', 'node_modules/\ndist/\n');
      commitAll('ignore');
      const before = computeBaseCacheKey(root);
      write('web/admin-ui/node_modules/react/index.js', 'x\n');
      write('web/admin-ui/dist/index.html', '<html></html>\n');
      expect(computeBaseCacheKey(root)).toBe(before);
    });
  });

  describe('without git (the fallback hashes the files)', () => {
    it('changes when a file under web/ changes', () => {
      const before = computeBaseCacheKey(root);
      write('web/admin-ui/src/main.tsx', 'export const changed = true;\n');
      expect(computeBaseCacheKey(root)).not.toBe(before);
    });

    it('changes when a file under web/ is renamed, content unchanged', () => {
      const before = computeBaseCacheKey(root);
      fs.renameSync(path.join(root, 'web/admin-ui/src/main.tsx'), path.join(root, 'web/admin-ui/src/index.tsx'));
      expect(computeBaseCacheKey(root)).not.toBe(before);
    });

    it('does not change when dependencies or built output appear below web/', () => {
      const before = computeBaseCacheKey(root);
      write('web/admin-ui/node_modules/react/index.js', 'x\n');
      write('web/admin-ui/dist/index.html', '<html></html>\n');
      write('web/admin-ui/dist/assets/app.js', 'x\n');
      expect(computeBaseCacheKey(root)).toBe(before);
    });

    it('does not fail for a repository that has no web/ directory', () => {
      fs.rmSync(path.join(root, 'web'), { recursive: true });
      expect(() => computeBaseCacheKey(root)).not.toThrow();
    });
  });
});
