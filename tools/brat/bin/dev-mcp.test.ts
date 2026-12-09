/**
 * Sprint 74 (BL-005): the dev MCP launcher (tools/brat/bin/dev-mcp.js).
 *
 * Each case copies the launcher into a real temporary git repository (with a
 * real linked worktree where needed), puts a stand-in build where the case
 * needs one, and runs the launcher with node as an MCP client would.
 */

import { spawn, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const LAUNCHER_SOURCE = path.resolve(__dirname, 'dev-mcp.js');
const LAUNCHER_RELATIVE = path.join('tools', 'brat', 'bin', 'dev-mcp.js');
const ENTRY_RELATIVE = path.join('dist', 'tools', 'brat', 'src', 'oclif-entry.js');
const SECRET = 'launcher-test-secret-51c9e2';

/**
 * Stand-in for the compiled brat entry point. It reports how it was started in
 * one JSON-RPC line, writes one log line to stdout (as builds before Sprint 74
 * do), echoes stdin lines back as JSON-RPC, and exits with the code in
 * FAKE_EXIT_CODE when stdin closes.
 */
const FAKE_ENTRY = `
// Installed before the first output: a test sends SIGTERM as soon as it sees "fake/started".
process.on('SIGTERM', () => { require('fs').writeSync(2, 'fake server got SIGTERM\\n'); process.exit(0); });
const report = { jsonrpc: '2.0', method: 'fake/started', params: { entry: __filename, argv: process.argv.slice(2), cwd: process.cwd() } };
process.stdout.write(JSON.stringify(report) + '\\n');
process.stdout.write('{"level":30,"msg":"a log line on stdout"}\\n');
process.stdout.write('plain text on stdout\\n');
process.stderr.write('fake server stderr line\\n');
let buffered = '';
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  let newline;
  while ((newline = buffered.indexOf('\\n')) >= 0) {
    const line = buffered.slice(0, newline);
    buffered = buffered.slice(newline + 1);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { echoed: line } }) + '\\n');
  }
});
process.stdin.on('end', () => process.exit(Number(process.env.FAKE_EXIT_CODE || 0)));
`;

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function git(cwd: string, ...args: string[]): void {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  execFileSync('git', ['-c', 'user.name=Launcher Test', '-c', 'user.email=launcher-test@example.invalid', ...args], {
    cwd,
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

function installLauncher(root: string): string {
  const target = path.join(root, LAUNCHER_RELATIVE);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(LAUNCHER_SOURCE, target);
  return target;
}

function installFakeBuild(root: string): string {
  const entry = path.join(root, ENTRY_RELATIVE);
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, FAKE_ENTRY);
  return entry;
}

function runLauncher(
  root: string,
  args: string[],
  options: { stdin?: string; env?: NodeJS.ProcessEnv; signalAfterStart?: NodeJS.Signals } = {}
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, LAUNCHER_RELATIVE), ...args], {
      cwd: root,
      env: { ...process.env, MCP_DEV_TOKEN: SECRET, DEV_MCP_AUTH_TOKEN: SECRET, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`launcher still running after 20 s\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 20_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (options.signalAfterStart && stdout.includes('fake/started')) {
        child.kill(options.signalAfterStart);
        options.signalAfterStart = undefined;
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    if (!options.signalAfterStart) {
      child.stdin.end(options.stdin ?? '');
    }
  });
}

function lines(text: string): string[] {
  return text.split('\n').filter((line) => line.length > 0);
}

function launcherNotes(stderr: string): string[] {
  return lines(stderr).filter((line) => line.startsWith('[bitbrat-dev-mcp]'));
}

// Above runLauncher()'s own 20 s limit, so a stuck launcher is killed and reported by it.
jest.setTimeout(30_000);

describe('dev MCP launcher (tools/brat/bin/dev-mcp.js)', () => {
  let tmp: string;
  let mainRoot: string;
  let worktreeRoot: string;

  beforeEach(() => {
    // realpath: on macOS os.tmpdir() is a symlink and git reports resolved paths.
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-mcp-launcher-')));
    mainRoot = path.join(tmp, 'main');
    worktreeRoot = path.join(tmp, 'worktrees', 'sprint-x');
    fs.mkdirSync(mainRoot, { recursive: true });
    git(mainRoot, 'init', '-q');
    installLauncher(mainRoot);
    fs.writeFileSync(path.join(mainRoot, '.gitignore'), 'dist/\n');
    git(mainRoot, 'add', '-A');
    git(mainRoot, 'commit', '-q', '-m', 'launcher');
    git(mainRoot, 'worktree', 'add', '-q', worktreeRoot, '-b', 'sprint-x');
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('is tracked in the worktree without a build step (the fresh-worktree starting point)', () => {
    expect(fs.existsSync(path.join(worktreeRoot, LAUNCHER_RELATIVE))).toBe(true);
    expect(fs.existsSync(path.join(worktreeRoot, 'dist'))).toBe(false);
  });

  describe('with a build in the checkout it lives in', () => {
    it('starts that build with node, as "dev-mcp start" plus its own arguments, and prints nothing itself', async () => {
      const entry = installFakeBuild(worktreeRoot);
      installFakeBuild(mainRoot);

      const result = await runLauncher(worktreeRoot, ['--context', 'staging', '--log-level', 'debug']);

      expect(result.code).toBe(0);
      const started = JSON.parse(lines(result.stdout)[0]);
      expect(started.params.entry).toBe(entry);
      expect(started.params.argv).toEqual(['dev-mcp', 'start', '--context', 'staging', '--log-level', 'debug']);
      expect(started.params.cwd).toBe(worktreeRoot);
      expect(launcherNotes(result.stderr)).toEqual([]);
    });

    it('passes stdin to the server and the server\'s protocol lines to stdout', async () => {
      installFakeBuild(worktreeRoot);

      const result = await runLauncher(worktreeRoot, [], { stdin: 'hello\n' });

      const out = lines(result.stdout).map((line) => JSON.parse(line));
      expect(out).toHaveLength(2);
      expect(out[1]).toEqual({ jsonrpc: '2.0', id: 1, result: { echoed: 'hello' } });
    });

    it('moves lines that are not JSON-RPC from the server\'s stdout to stderr', async () => {
      installFakeBuild(worktreeRoot);

      const result = await runLauncher(worktreeRoot, []);

      for (const line of lines(result.stdout)) {
        expect(JSON.parse(line).jsonrpc).toBe('2.0');
      }
      expect(result.stdout).not.toContain('a log line on stdout');
      expect(result.stdout).not.toContain('plain text on stdout');
      expect(result.stderr).toContain('{"level":30,"msg":"a log line on stdout"}');
      expect(result.stderr).toContain('plain text on stdout');
      expect(result.stderr).toContain('fake server stderr line');
    });

    it('exits with the server\'s exit code', async () => {
      installFakeBuild(worktreeRoot);

      const result = await runLauncher(worktreeRoot, [], { env: { FAKE_EXIT_CODE: '7' } });

      expect(result.code).toBe(7);
    });

    it('forwards SIGTERM to the server and exits with its code', async () => {
      installFakeBuild(worktreeRoot);

      const result = await runLauncher(worktreeRoot, [], { signalAfterStart: 'SIGTERM' });

      expect(result.stderr).toContain('fake server got SIGTERM');
      expect(result.code).toBe(0);
    });
  });

  describe('with no build in a linked worktree', () => {
    it('uses the main checkout\'s build and names it in one stderr line', async () => {
      const mainEntry = installFakeBuild(mainRoot);

      const result = await runLauncher(worktreeRoot, ['--context', 'staging']);

      expect(result.code).toBe(0);
      const started = JSON.parse(lines(result.stdout)[0]);
      expect(started.params.entry).toBe(mainEntry);
      expect(started.params.argv).toEqual(['dev-mcp', 'start', '--context', 'staging']);
      // The server still runs in the directory the client started the launcher in.
      expect(started.params.cwd).toBe(worktreeRoot);

      const notes = launcherNotes(result.stderr);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain(`No build in ${worktreeRoot}`);
      expect(notes[0]).toContain(`using the build in ${mainRoot}`);
      expect(notes[0]).toContain('npm run build');
    });

    it('keeps stdout to protocol lines on the fallback path as well', async () => {
      installFakeBuild(mainRoot);

      const result = await runLauncher(worktreeRoot, []);

      expect(lines(result.stdout)).toHaveLength(1);
      expect(JSON.parse(lines(result.stdout)[0]).method).toBe('fake/started');
    });
  });

  describe('with no build anywhere', () => {
    it('exits 1 from a worktree with one stderr line that names both places and the fix', async () => {
      const result = await runLauncher(worktreeRoot, ['--context', 'staging']);

      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(lines(result.stderr)).toHaveLength(1);
      const [note] = launcherNotes(result.stderr);
      expect(note).toContain('No brat build found');
      expect(note).toContain(worktreeRoot);
      expect(note).toContain(mainRoot);
      expect(note).toContain(`Run "npm install && npm run build" in ${worktreeRoot}`);
    });

    it('exits 1 from the main checkout with one stderr line', async () => {
      const result = await runLauncher(mainRoot, []);

      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(lines(result.stderr)).toHaveLength(1);
      expect(launcherNotes(result.stderr)[0]).toContain(`Run "npm install && npm run build" in ${mainRoot}`);
    });

    it('exits 1 with one stderr line outside a git repository', async () => {
      const plainRoot = path.join(tmp, 'plain');
      installLauncher(plainRoot);

      const result = await runLauncher(plainRoot, [], { env: { GIT_CEILING_DIRECTORIES: tmp } });

      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(lines(result.stderr)).toHaveLength(1);
      expect(launcherNotes(result.stderr)[0]).toContain(`is missing in ${plainRoot})`);
    });
  });

  it('never prints environment values', async () => {
    installFakeBuild(mainRoot);
    const fallback = await runLauncher(worktreeRoot, ['--context', 'staging']);
    fs.rmSync(path.join(mainRoot, 'dist'), { recursive: true, force: true });
    const missing = await runLauncher(worktreeRoot, ['--context', 'staging']);
    installFakeBuild(worktreeRoot);
    const local = await runLauncher(worktreeRoot, ['--context', 'staging']);

    for (const result of [fallback, missing, local]) {
      expect(result.stdout).not.toContain(SECRET);
      expect(result.stderr).not.toContain(SECRET);
    }
  });

  it('has no dependency outside Node.js', () => {
    const source = fs.readFileSync(LAUNCHER_SOURCE, 'utf8');
    const required = [...source.matchAll(/require\('([^']+)'\)/g)].map((match) => match[1]);
    expect(required.sort()).toEqual(['child_process', 'fs', 'path', 'readline']);
  });
});
