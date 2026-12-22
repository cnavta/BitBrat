/**
 * Sprint 74 (BL-004): the compose commands a single-service deploy runs on a remote host.
 *
 * The strategy hands the orchestrator the remote path of a minimal compose file and names the one
 * service (`servicesToStart`). These tests record the commands sent over ssh and check that only that
 * service is built and started, and that the base image is built from the same file.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { execCmd } from '../exec';
import { DockerOrchestrator } from './orchestrator';

jest.mock('../exec', () => ({ execCmd: jest.fn() }));
const execCmdMock = execCmd as jest.MockedFunction<typeof execCmd>;

const REMOTE_DIR = '/opt/bitbrat-staging';
const REMOTE_COMPOSE = `${REMOTE_DIR}/.docker-compose.utility.temp.yaml`;

describe('DockerOrchestrator single-service deploy on a remote host (Sprint 74 BL-004)', () => {
  let repoRoot: string;
  const target = { host: 'ssh://root@staging.example', remoteDir: REMOTE_DIR };

  /** The docker compose argument lists that were run on the remote host, in order, without the read-only checks after `up`. */
  function remoteComposeCommands(): string[] {
    return execCmdMock.mock.calls
      .filter(([cmd, args]) => cmd === 'ssh' && String(args[1]).includes('docker compose'))
      .map(([, args]) => {
        const m = /COMPOSE_PROJECT_NAME=\S+ docker compose (.*?) \|\| /.exec(String(args[1]));
        return m ? m[1] : String(args[1]);
      })
      .filter((c) => !/ (ps|config) /.test(c));
  }

  function makeOrchestrator(extra: Record<string, unknown> = {}): DockerOrchestrator {
    const orch = new DockerOrchestrator({
      repoRoot,
      context: 'staging',
      service: 'utility',
      composeFile: REMOTE_COMPOSE,
      servicesToStart: ['utility'],
      ...extra,
    } as any);
    const anyOrch = orch as any;
    anyOrch.prepare = async () => ({ arch: { services: {} }, targetConfig: target, envName: 'staging', contextName: 'staging' });
    anyOrch.writeEnvFile = async () => '.env.brat';
    anyOrch.cleanupEnvFile = () => undefined;
    anyOrch.ensureRemoteSynced = async () => undefined;
    anyOrch.ensureNetworkExists = async () => undefined;
    return orch;
  }

  beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'brat-single-remote-orch-'));
    fs.mkdirSync(path.join(repoRoot, 'infrastructure/docker-compose'), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, 'infrastructure/docker-compose/docker-compose.staging.yaml'), 'services: {}\n');
    fs.writeFileSync(path.join(repoRoot, 'architecture.yaml'), 'services: {}\n');
    execCmdMock.mockReset();
    execCmdMock.mockResolvedValue({ code: 0, stdout: '', stderr: '' } as any);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(repoRoot, { recursive: true, force: true });
  });

  it('builds the base image, builds only the service and starts only the service', async () => {
    await makeOrchestrator().up();

    const prefix = `-p bitbrat-staging -f ${REMOTE_COMPOSE} --env-file .env.brat`;
    expect(remoteComposeCommands()).toEqual([
      `${prefix} --profile build-only build bitbrat-base`,
      `${prefix} build --pull utility`,
      `${prefix} up -d --no-build utility`,
    ]);
  });

  it('runs every compose command inside remoteDir, where the file and the build context are', async () => {
    await makeOrchestrator().up();

    const ssh = execCmdMock.mock.calls.filter(([cmd, args]) => cmd === 'ssh' && String(args[1]).includes('docker compose'));
    expect(ssh).toHaveLength(5); // base image, build, up, and the two checks after it (Sprint 384)
    for (const [, args] of ssh) {
      expect(args[0]).toBe('root@staging.example');
      expect(String(args[1])).toContain(`cd "${REMOTE_DIR}" && `);
    }
  });

  it('never names another service or an infrastructure service', async () => {
    await makeOrchestrator().up();

    for (const command of remoteComposeCommands()) {
      const afterVerb = command.split(/ (?:build|up) /).pop()!;
      const named = afterVerb.split(' ').filter((w) => !w.startsWith('-'));
      expect(['bitbrat-base', 'utility']).toEqual(expect.arrayContaining(named));
    }
    expect(remoteComposeCommands().join(' ')).not.toMatch(/\b(nats|postgres|redis|down|stop)\b/);
  });

  it('with --force-recreate stops and removes only the service first', async () => {
    await makeOrchestrator({ forceRecreate: true }).up();

    const prefix = `-p bitbrat-staging -f ${REMOTE_COMPOSE} --env-file .env.brat`;
    expect(remoteComposeCommands()).toEqual([
      `${prefix} --profile build-only build bitbrat-base`,
      `${prefix} build --pull utility`,
      `${prefix} stop utility`,
      `${prefix} rm -f utility`,
      `${prefix} up -d --no-build --force-recreate utility`,
    ]);
  });

  it('without servicesToStart cannot tell what to build from a remote path (the pre-sprint call)', async () => {
    // Documents why the strategy names the service: the orchestrator reads the compose file locally to
    // find buildable services, and a remote path does not exist on this machine.
    await makeOrchestrator({ servicesToStart: undefined }).up();

    const commands = remoteComposeCommands();
    expect(commands.some((c) => / build --pull utility$/.test(c))).toBe(false);
  });
});
