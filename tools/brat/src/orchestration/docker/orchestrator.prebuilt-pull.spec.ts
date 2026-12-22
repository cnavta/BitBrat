/**
 * Sprint 382: prebuilt-image Bits (architecture.yaml `image:` without `entry`, e.g. obs-mcp) are pulled
 * before `docker compose up`. `up` only pulls missing images, so a host that already had
 * `obs-mcp:latest` kept the old build (56b3cb75) after a new one (f8d0ed32) was pushed.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { execCmd } from '../exec';
import { DockerOrchestrator, prebuiltImageServices } from './orchestrator';

jest.mock('../exec', () => ({ execCmd: jest.fn() }));
const execCmdMock = execCmd as jest.MockedFunction<typeof execCmd>;

const ARCH = {
  services: {
    'obs-mcp': { image: 'us-central1-docker.pkg.dev/bitbrat-local/obs-mcp/obs-mcp:latest', active: true },
    utility: { entry: 'src/apps/utility-service.ts', active: true },
    'built-with-image': { entry: 'src/apps/x.ts', image: 'registry/x:latest', active: true },
    'blank-image': { image: '  ', active: true },
  },
};

describe('prebuiltImageServices', () => {
  it('returns only named services with an image and no entry', () => {
    expect(prebuiltImageServices(ARCH, ['obs-mcp', 'utility', 'built-with-image', 'blank-image'])).toEqual(['obs-mcp']);
  });

  it('ignores infrastructure services that are not in architecture.yaml services', () => {
    expect(prebuiltImageServices(ARCH, ['postgres', 'nats', 'redis'])).toEqual([]);
  });

  it('de-duplicates names and handles a missing services section', () => {
    expect(prebuiltImageServices(ARCH, ['obs-mcp', 'obs-mcp'])).toEqual(['obs-mcp']);
    expect(prebuiltImageServices({}, ['obs-mcp'])).toEqual([]);
  });
});

describe('DockerOrchestrator pulls prebuilt images before up on a remote host', () => {
  const REMOTE_DIR = '/opt/bitbrat-staging';
  const REMOTE_COMPOSE = `${REMOTE_DIR}/.docker-compose.merged.yaml`;
  const target = { host: 'ssh://root@staging.example', remoteDir: REMOTE_DIR };
  const prefix = `-p bitbrat-staging -f ${REMOTE_COMPOSE} --env-file .env.brat`;
  let repoRoot: string;

  function remoteComposeCommands(): string[] {
    return execCmdMock.mock.calls
      .filter(([cmd, args]) => cmd === 'ssh' && String(args[1]).includes('docker compose'))
      .map(([, args]) => {
        const m = /COMPOSE_PROJECT_NAME=\S+ docker compose (.*?) \|\| /.exec(String(args[1]));
        return m ? m[1] : String(args[1]);
      });
  }

  function makeOrchestrator(extra: Record<string, unknown>): DockerOrchestrator {
    const orch = new DockerOrchestrator({ repoRoot, context: 'staging', composeFile: REMOTE_COMPOSE, ...extra } as any);
    const anyOrch = orch as any;
    anyOrch.prepare = async () => ({ arch: ARCH, targetConfig: target, envName: 'staging', contextName: 'staging' });
    anyOrch.writeEnvFile = async () => '.env.brat';
    anyOrch.cleanupEnvFile = () => undefined;
    anyOrch.ensureRemoteSynced = async () => undefined;
    anyOrch.ensureNetworkExists = async () => undefined;
    return orch;
  }

  beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'brat-prebuilt-pull-'));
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

  it('single-service obs-mcp deploy pulls obs-mcp between build and up', async () => {
    await makeOrchestrator({ service: 'obs-mcp', servicesToStart: ['obs-mcp'] }).up();

    expect(remoteComposeCommands()).toEqual([
      `${prefix} --profile build-only build bitbrat-base`,
      `${prefix} build --pull obs-mcp`,
      `${prefix} pull obs-mcp`,
      `${prefix} up -d --no-build obs-mcp`,
      // Sprint 384: the read-only checks after `up`
      `${prefix} config --quiet`,
      `${prefix} ps --all --format json`,
    ]);
  });

  it('bulk deploy pulls only the prebuilt Bit, not built Bits or infrastructure', async () => {
    await makeOrchestrator({ servicesToStart: ['postgres', 'nats', 'utility', 'obs-mcp'] }).up();

    const commands = remoteComposeCommands();
    const pulls = commands.filter((c) => / pull /.test(c));
    expect(pulls).toEqual([`${prefix} pull obs-mcp`]);
    expect(commands.indexOf(pulls[0])).toBe(commands.findIndex((c) => / up -d /.test(c)) - 1);
  });

  it('a deploy without prebuilt Bits runs no pull', async () => {
    await makeOrchestrator({ service: 'utility', servicesToStart: ['utility'] }).up();

    expect(remoteComposeCommands().some((c) => / pull /.test(c))).toBe(false);
  });

  it('a failed pull fails the deploy before up', async () => {
    execCmdMock.mockImplementation(async (_cmd, args) =>
      ({ code: / pull obs-mcp/.test(String(args?.[1])) ? 1 : 0, stdout: '', stderr: '' }) as any
    );

    await expect(makeOrchestrator({ service: 'obs-mcp', servicesToStart: ['obs-mcp'] }).up()).rejects.toThrow(
      /Remote Docker command failed/
    );
    expect(remoteComposeCommands().some((c) => / up -d /.test(c))).toBe(false);
  });

  it('dry run runs nothing remotely', async () => {
    await makeOrchestrator({ service: 'obs-mcp', servicesToStart: ['obs-mcp'], dryRun: true }).up();

    expect(execCmdMock.mock.calls.filter(([cmd]) => cmd === 'ssh')).toHaveLength(0);
  });
});
