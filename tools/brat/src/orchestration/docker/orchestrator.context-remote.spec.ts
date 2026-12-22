/**
 * Sprint 384: a deploy to a remote context sends that context's secrets (BL-005), keeps the ports of a bulk deploy
 * (BL-008) and fails when a container does not stay up (BL-003). Real context resolution; only commands are faked.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';

jest.mock('../exec', () => ({ execCmd: jest.fn() }));
import { execCmd } from '../exec';
import { DockerOrchestrator } from './orchestrator';

const exec = execCmd as jest.MockedFunction<typeof execCmd>;
const REMOTE = '/opt/BitBratPlatform';

describe('DockerOrchestrator on a remote context (Sprint 384)', () => {
  let repoRoot: string;
  let ps: object[];
  let synced: string[];
  let envFile: string;
  const write = (rel: string, content = 'x') => {
    fs.mkdirSync(path.dirname(path.join(repoRoot, rel)), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, rel), content);
  };
  const remoteCommands = () => exec.mock.calls.filter(([cmd]) => cmd === 'ssh').map(([, args]) => String(args![1]));

  beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'brat-context-remote-'));
    const service = { active: true, entry: 'src/apps/x.ts' };
    write('architecture.yaml', yaml.dump({
      name: 'test',
      services: { utility: service, 'admin-ui': service },
      executionContexts: {
        staging: {
          deployment: { type: 'docker-compose', docker: { host: 'ssh://root@staging.example', remoteDir: REMOTE } },
          runtime: { envOverlay: { path: 'env/staging', files: ['global.yaml'], secure: '.secure.staging' }, persistence: { driver: 'postgres', autoDiscover: true }, gateway: { fallbackPort: 3004 } },
        },
      },
    }));
    write('infrastructure/docker-compose/docker-compose.staging.yaml', 'services: {}\n');
    write('env/staging/global.yaml', 'LOG_LEVEL: info\n');
    write('.secure.staging/.env', 'KEY=staging\n');
    write('.secure.local/.env', 'KEY=local\n');
    ps = [{ Service: 'utility', State: 'running', Health: 'healthy' }, { Service: 'admin-ui', State: 'running', Health: 'healthy' }];
    synced = [];
    exec.mockReset();
    exec.mockImplementation((async (cmd: string, args: string[]) => {
      const line = args.join(' ');
      let stdout = '';
      let stderr = '';
      if (cmd === 'rsync') {
        synced = args;
        envFile = fs.readFileSync(path.join(repoRoot, '.env.brat'), 'utf8');
      }
      if (line.includes('{{.Names}}|{{.Ports}}')) stdout = 'bitbrat-staging-utility-1|0.0.0.0:3025->3000/tcp\nbitbrat-staging-admin-ui-1|0.0.0.0:3028->3000/tcp';
      else if (line.includes('{{.Ports}}')) stdout = '0.0.0.0:3025->3000/tcp\n0.0.0.0:3028->3000/tcp';
      if (line.includes(' ps --all --format json')) stdout = ps.map((r) => JSON.stringify(r)).join('\n');
      if (line.includes(' config --quiet')) stderr = 'WARN[0000] The "OBS_KEY" variable is not set. Defaulting to a blank string.';
      return { code: 0, stdout, stderr };
    }) as any);
    for (const m of ['log', 'warn'] as const) jest.spyOn(console, m).mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(repoRoot, { recursive: true, force: true });
  });

  const bulk = (): any => new DockerOrchestrator({
    repoRoot, context: 'staging', composeFile: `${REMOTE}/.docker-compose.merged.yaml`,
    servicesToStart: ['utility', 'admin-ui'], allServiceNames: ['utility', 'admin-ui'],
    startCheck: { observeMs: 0, deadlineMs: 0, pollMs: 1 },
  } as any);

  it('replaces and sends .secure.staging, and never touches .secure.local', async () => {
    await bulk().up();
    expect(synced).toContain('.secure.staging');
    expect(synced).not.toContain('.secure.local');
    const cleanup = remoteCommands().find((c) => c.includes('rm -rf'))!;
    expect(cleanup).toContain(`"${REMOTE}/.secure.staging"`);
    expect(cleanup).not.toContain('.secure.local');
  });

  it('keeps the remote secrets when there is no local copy to replace them', async () => {
    fs.rmSync(path.join(repoRoot, '.secure.staging'), { recursive: true });
    await bulk().up();
    expect(remoteCommands().find((c) => c.includes('rm -rf'))).not.toContain('.secure');
  });

  it.each(['down', 'ps', 'logs'] as const)('%s changes no file on the remote host', async (command) => {
    await new DockerOrchestrator({ repoRoot, context: 'staging' })[command]();
    expect(exec.mock.calls.filter(([cmd]) => cmd === 'rsync' || cmd === 'scp')).toEqual([]);
    expect(remoteCommands().filter((c) => /rm -rf|mkdir/.test(c))).toEqual([]);
    expect(remoteCommands().some((c) => c.includes(`docker compose`) && c.includes(command))).toBe(true);
  });

  it('a bulk deploy leaves each service on its current port', async () => {
    await bulk().up();
    expect(envFile).toContain('UTILITY_HOST_PORT=3025\n');
    expect(envFile).toContain('ADMIN_UI_HOST_PORT=3028\n');
  });

  it('succeeds with a warning that names the unset variables', async () => {
    const orchestrator = bulk();
    await orchestrator.up();
    expect(orchestrator.warnings).toEqual([expect.stringContaining('OBS_KEY')]);
  });

  it('fails and names the service whose container exited', async () => {
    ps[1] = { Service: 'admin-ui', State: 'exited', ExitCode: 1 };
    await expect(bulk().up()).rejects.toMatchObject({
      name: 'ContainerStartError', failures: [{ service: 'admin-ui', reason: 'exited with code 1' }],
    });
  });
});
