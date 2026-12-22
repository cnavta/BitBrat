/**
 * Sprint 74 (BL-006): DockerOrchestrator with dryRun on a remote host.
 *
 * Before this sprint a dry run still deleted the deployment files on the remote host (ssh rm -rf),
 * synced the repository (rsync, with an scp fallback) and copied the GCP key (scp). Only the compose
 * commands were skipped. These tests run the real sync code and record every external command.
 */

import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { execCmd } from '../exec';
import { DockerOrchestrator } from './orchestrator';

jest.mock('../exec', () => ({ execCmd: jest.fn() }));
const execCmdMock = execCmd as jest.MockedFunction<typeof execCmd>;

const SSH_HOST = 'root@staging.example';
const REMOTE_DIR = '/opt/bitbrat-staging';
const KEY_CONTENT = 'gcp-key-content-must-never-be-printed-77aa';

describe('DockerOrchestrator dry run on a remote host (Sprint 74 BL-006)', () => {
  let repoRoot: string;
  let logSpy: jest.SpyInstance;
  const target = { host: `ssh://${SSH_HOST}`, remoteDir: REMOTE_DIR, additionalSyncPaths: ['.brat/hooks'] };

  const commands = (): string[] => execCmdMock.mock.calls.map(([cmd, args]) => `${cmd} ${(args || []).join(' ')}`);
  const logged = (): string => logSpy.mock.calls.map((args) => args.join(' ')).join('\n');

  function makeOrchestrator(extra: Record<string, unknown> = {}): DockerOrchestrator {
    const orch = new DockerOrchestrator({
      repoRoot,
      context: 'staging',
      // The sync code takes the name of the .secure.<env> directory from `env`.
      env: 'staging',
      composeFile: `${REMOTE_DIR}/.docker-compose.merged.yaml`,
      servicesToStart: ['nats', 'utility'],
      dryRun: true,
      ...extra,
    } as any);
    const anyOrch = orch as any;
    // The context and the env file come from the repository's own configuration, which this
    // temporary directory does not have. Everything after them is the real code.
    anyOrch.prepare = async () => ({ arch: { services: {} }, targetConfig: target, envName: 'staging', contextName: 'staging' });
    anyOrch.writeEnvFile = async () => '.env.brat';
    anyOrch.cleanupEnvFile = () => undefined;
    return orch;
  }

  beforeEach(() => {
    repoRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brat-dry-run-orch-')));
    fs.mkdirSync(path.join(repoRoot, 'infrastructure/docker-compose'), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, 'infrastructure/docker-compose/docker-compose.staging.yaml'), 'services: {}\n');
    fs.writeFileSync(path.join(repoRoot, 'architecture.yaml'), 'services: {}\n');
    fs.writeFileSync(path.join(repoRoot, 'package.json'), '{}\n');
    fs.mkdirSync(path.join(repoRoot, 'src'));
    // Sprint 75: the admin-ui web application, with what a local build leaves behind, and the root dist (compiled code).
    fs.mkdirSync(path.join(repoRoot, 'web/admin-ui/src'), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, 'web/admin-ui/node_modules/react'), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, 'web/admin-ui/dist/assets'), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, 'web/admin-ui/package.json'), '{}\n');
    fs.writeFileSync(path.join(repoRoot, 'web/admin-ui/src/main.tsx'), 'export {};\n');
    fs.writeFileSync(path.join(repoRoot, 'web/admin-ui/node_modules/react/index.js'), 'x\n');
    fs.writeFileSync(path.join(repoRoot, 'web/admin-ui/dist/index.html'), '<html></html>\n');
    fs.writeFileSync(path.join(repoRoot, 'web/admin-ui/dist/assets/app.js'), 'x\n');
    fs.mkdirSync(path.join(repoRoot, 'dist'));
    fs.writeFileSync(path.join(repoRoot, 'dist/service.js'), 'x\n');
    fs.mkdirSync(path.join(repoRoot, '.brat/hooks'), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, '.secure.staging'));
    fs.writeFileSync(path.join(repoRoot, '.secure.staging/gcp-credentials.json'), KEY_CONTENT);
    execCmdMock.mockReset();
    execCmdMock.mockResolvedValue({ code: 0, stdout: '', stderr: '' } as any);
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(repoRoot, { recursive: true, force: true });
  });

  it('up() runs no external command at all', async () => {
    await makeOrchestrator().up();

    expect(commands()).toEqual([]);
  });

  it('up() prints what it would remove, what it would sync and each compose command', async () => {
    await makeOrchestrator().up();

    const out = logged();
    expect(out).toContain(`[dry-run] Would remove on ${SSH_HOST}:${REMOTE_DIR} before syncing: src, dist, infrastructure/docker-compose, tools, architecture.yaml`);
    const syncLine = out.split('\n').find((line) => line.startsWith('[dry-run] Would sync '))!;
    expect(syncLine).toContain(`to ${SSH_HOST}:${REMOTE_DIR}: `);
    for (const name of ['infrastructure/docker-compose', 'architecture.yaml', 'src', 'package.json', '.secure.staging', '.brat/hooks', '.env.brat']) {
      expect(syncLine.split(': ')[1].split(', ')).toContain(name);
    }
    // Paths that do not exist locally are not listed.
    expect(syncLine).not.toContain('firebase.json');

    const compose = out.split('\n').filter((line) => line.startsWith('[brat:docker] Executing remotely: '));
    // Remote builds run one service per batch, so each service has its own build command.
    expect(compose).toHaveLength(4);
    expect(compose[0]).toContain('--profile build-only build bitbrat-base');
    expect(compose[1]).toContain('build --pull nats');
    expect(compose[2]).toContain('build --pull utility');
    expect(compose[3]).toContain('up -d --no-build nats utility');
  });

  it('up() names the GCP key it would copy, and prints neither the key nor any file content', async () => {
    await makeOrchestrator().up();

    const out = logged();
    expect(out).toContain(
      `[dry-run] Would copy the GCP ADC key ${repoRoot}/.secure.staging/gcp-credentials.json to ${SSH_HOST}:${REMOTE_DIR}/`
    );
    expect(out).not.toContain(KEY_CONTENT);
  });

  it('up() does not claim that files were cleaned up or synced', async () => {
    await makeOrchestrator().up();

    expect(logged()).not.toMatch(/Cleaning up stale deployment files|Cleaned up \d+|Syncing deployment files|Syncing GCP ADC key/);
  });

  it('down(), ps() and logs() run no external command either', async () => {
    await makeOrchestrator({ composeFile: undefined, servicesToStart: undefined }).down();
    await makeOrchestrator({ composeFile: undefined, servicesToStart: undefined }).ps();
    await makeOrchestrator({ composeFile: undefined, servicesToStart: undefined }).logs();

    expect(commands()).toEqual([]);
  });

  it('without dryRun the same call removes, syncs, copies the key and runs compose (the recorder sees it)', async () => {
    await makeOrchestrator({ dryRun: false }).up();

    const run = commands();
    expect(run.some((c) => c.startsWith(`ssh ${SSH_HOST} cd "${REMOTE_DIR}" && rm -rf `))).toBe(true);
    expect(run.some((c) => c.startsWith('rsync -azR ') && c.endsWith(`${SSH_HOST}:${REMOTE_DIR}`))).toBe(true);
    expect(run.some((c) => c.startsWith('scp ') && c.includes('gcp-credentials.json'))).toBe(true);
    expect(run.filter((c) => c.includes('docker compose'))).toHaveLength(6); // the last two are the read-only checks after `up` (Sprint 384)
    expect(logged()).not.toContain('[dry-run]');
  });
  describe('the admin-ui web application (Sprint 75, BL-020)', () => {
    const rsyncCall = (): string[] => {
      const call = execCmdMock.mock.calls.find(([cmd]) => cmd === 'rsync');
      expect(call).toBeDefined();
      return call![1] as string[];
    };

    it('a dry run lists web in the sync and the cleanup, names what it leaves out, and transfers nothing', async () => {
      await makeOrchestrator().up();

      const out = logged();
      const syncLine = out.split('\n').find((line) => line.startsWith('[dry-run] Would sync '))!;
      expect(syncLine.split(': ')[1].split(', ')).toEqual(expect.arrayContaining(['web', 'src', 'dist']));
      expect(out).toContain('[dry-run] Would leave out of the sync: web/**/node_modules, web/**/dist');
      const removeLine = out.split('\n').find((line) => line.startsWith('[dry-run] Would remove on '))!;
      expect(removeLine.split(': ')[1].split(', ')).toContain('web');
      expect(commands()).toEqual([]);
    });

    it('rsync gets the excludes right after -azR and before the paths, and web among the paths', async () => {
      await makeOrchestrator({ dryRun: false }).up();

      const args = rsyncCall();
      expect(args.slice(0, 3)).toEqual(['-azR', '--exclude=web/**/node_modules', '--exclude=web/**/dist']);
      expect(args).toContain('web');
      expect(args.indexOf('web')).toBeGreaterThan(args.indexOf('--exclude=web/**/dist'));
      expect(args[args.length - 1]).toBe(`${SSH_HOST}:${REMOTE_DIR}`);
    });

    it('the stale copy of web is removed on the remote host before the sync', async () => {
      await makeOrchestrator({ dryRun: false }).up();

      const rm = commands().find((c) => c.startsWith(`ssh ${SSH_HOST} cd "${REMOTE_DIR}" && rm -rf `))!;
      expect(rm).toContain(`"${REMOTE_DIR}/web"`);
    });

    // The arguments the orchestrator built, run through the real rsync of this machine against a local folder:
    // web/ arrives as source, its node_modules and dist do not, and the root dist (compiled code) still does.
    const hasRsync = spawnSync('rsync', ['--version'], { stdio: 'ignore' }).status === 0;
    (hasRsync ? it : it.skip)('with the real rsync: web arrives without node_modules and dist; the root dist still arrives', async () => {
      await makeOrchestrator({ dryRun: false }).up();
      const args = rsyncCall().slice(0, -1); // everything except the remote destination
      const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'brat-rsync-dest-'));
      try {
        execFileSync('rsync', [...args, `${dest}/`], { cwd: repoRoot, stdio: 'ignore' });
        const files = (dir: string): string[] =>
          fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)).map((f) => path.join(e.name, f)) : [e.name]));
        const arrived = files(dest);
        expect(arrived).toEqual(expect.arrayContaining(['web/admin-ui/package.json', 'web/admin-ui/src/main.tsx', 'dist/service.js']));
        expect(arrived.filter((f) => f.includes('node_modules'))).toEqual([]);
        expect(arrived.filter((f) => f.startsWith('web/') && f.includes('/dist/'))).toEqual([]);
      } finally {
        fs.rmSync(dest, { recursive: true, force: true });
      }
    });

    it('when rsync fails, the scp fallback copies web file by file, never node_modules or dist', async () => {
      execCmdMock.mockImplementation(async (cmd: string) => ({ code: cmd === 'rsync' ? 1 : 0, stdout: '', stderr: '' }) as any);
      await makeOrchestrator({ dryRun: false }).up();

      const scp = commands().filter((c) => c.startsWith('scp '));
      const webCopies = scp.filter((c) => c.includes('/web/'));
      expect(webCopies.some((c) => c.includes('web/admin-ui/package.json'))).toBe(true);
      expect(webCopies.some((c) => c.includes('web/admin-ui/src/main.tsx'))).toBe(true);
      expect(scp.some((c) => c.includes('node_modules'))).toBe(false);
      expect(scp.some((c) => c.includes('web/admin-ui/dist'))).toBe(false);
      // no recursive copy of the whole web directory
      expect(scp.some((c) => c.startsWith('scp -r ') && /\/web( |$)/.test(c))).toBe(false);
      // each remote directory is created before its file
      expect(commands().some((c) => c === `ssh ${SSH_HOST} mkdir -p ${REMOTE_DIR}/web/admin-ui/src`)).toBe(true);
    });
  });
});
