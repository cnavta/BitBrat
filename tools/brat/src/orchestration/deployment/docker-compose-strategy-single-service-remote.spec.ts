/**
 * Sprint 74 (BL-004): single-service deploy to a remote Docker context.
 *
 * Three defects made `brat bit deploy <service> --context <remote>` unusable (Sprint 72 OBS-009):
 *   1. the minimal compose file was written locally and its local path was handed to a compose that
 *      runs on the remote host;
 *   2. the minimal file had no `bitbrat-base` service, so the orchestrator's base image build (always
 *      run for remote targets) had nothing to build;
 *   3. `build.context: ../..` was copied from files two directories deep into a file in the root.
 *
 * These tests use a real temporary repository directory and record every external command.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import yaml from 'js-yaml';

type Call = { cmd: string; args: string[] };
const calls: Call[] = [];
let execImpl: (cmd: string, args: string[]) => { code: number; stdout: string; stderr: string };

jest.mock('../exec', () => ({
  execCmd: jest.fn(async (cmd: string, args: string[]) => {
    calls.push({ cmd, args });
    return execImpl(cmd, args);
  }),
}));

type OrchestratorSeen = { options: any; composeAtUp?: any; localTempExistedAtUp?: boolean };
const orchestrators: OrchestratorSeen[] = [];
let upImpl: () => Promise<void>;

jest.mock('../docker/orchestrator', () => ({
  DockerOrchestrator: jest.fn().mockImplementation((options: any) => {
    const seen: OrchestratorSeen = { options };
    orchestrators.push(seen);
    return {
      up: jest.fn(async () => {
        const localTemp = path.join(process.cwd(), `.docker-compose.${options.service}.temp.yaml`);
        seen.localTempExistedAtUp = fs.existsSync(localTemp);
        if (seen.localTempExistedAtUp) seen.composeAtUp = yaml.load(fs.readFileSync(localTemp, 'utf8'));
        await upImpl();
      }),
    };
  }),
}));

import { DockerComposeStrategy } from './docker-compose-strategy';
import type { DeploymentPlan } from './strategy';

const BASE_COMPOSE = `
services:
  bitbrat-base:
    profiles:
      - build-only
    build:
      context: ../..
      dockerfile: Dockerfile.base
    image: bitbrat-base:\${BITBRAT_VERSION:-latest}
  nats:
    image: nats:2-alpine
  postgres:
    image: postgres:15-alpine
  legacy-only:
    build:
      context: ../..
      dockerfile: Dockerfile.service
    depends_on:
      nats:
        condition: service_healthy
networks:
  bitbrat-network:
    name: bitbrat-staging-network
`;

const UTILITY_COMPOSE = `
services:
  utility:
    env_file:
      - .env.brat
    build:
      context: ../..
      dockerfile: Dockerfile.service
      args:
        BASE_IMAGE: bitbrat-base:\${BITBRAT_VERSION:-latest}
        SERVICE_NAME: utility
    ports:
      - "\${UTILITY_HOST_PORT:-3020}:3020"
    depends_on:
      nats:
        condition: service_healthy
      postgres:
        condition: service_healthy
    networks:
      bitbrat-network:
        aliases:
          - utility.bitbrat.local
`;

describe('DockerComposeStrategy single-service deploy to a remote context (Sprint 74 BL-004)', () => {
  let repo: string;
  let cwdSpy: jest.SpyInstance;
  const SSH_HOST = 'root@staging.example';
  const REMOTE_DIR = '/opt/bitbrat-staging';
  const REMOTE_COMPOSE = `${REMOTE_DIR}/.docker-compose.utility.temp.yaml`;

  function plan(opts: { remote: boolean; service?: string; deployOptions?: Record<string, unknown> }): DeploymentPlan {
    const service = opts.service || 'utility';
    return {
      service: { name: service, active: true } as any,
      context: {
        name: opts.remote ? 'staging' : 'local',
        deployment: {
          type: 'docker-compose',
          docker: opts.remote ? { host: `ssh://${SSH_HOST}`, remoteDir: REMOTE_DIR } : { host: 'unix:///var/run/docker.sock' },
        },
        runtime: { envVars: {} },
      } as any,
      envVars: {},
      secrets: {},
      metadata: {
        composeFilePath: path.join(repo, 'infrastructure/docker-compose/docker-compose.staging.yaml'),
        remoteHost: opts.remote ? `ssh://${SSH_HOST}` : undefined,
        remoteDir: opts.remote ? REMOTE_DIR : undefined,
        deployOptions: opts.deployOptions || {},
        secureFiles: [],
      } as any,
    };
  }

  const localTemp = () => path.join(repo, '.docker-compose.utility.temp.yaml');
  const scpCalls = () => calls.filter((c) => c.cmd === 'scp');
  const sshCalls = () => calls.filter((c) => c.cmd === 'ssh');

  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brat-single-remote-')));
    fs.mkdirSync(path.join(repo, 'infrastructure/docker-compose/services'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'infrastructure/docker-compose/docker-compose.staging.yaml'), BASE_COMPOSE);
    fs.writeFileSync(path.join(repo, 'infrastructure/docker-compose/services/utility.compose.yaml'), UTILITY_COMPOSE);
    cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(repo);
    calls.length = 0;
    orchestrators.length = 0;
    execImpl = () => ({ code: 0, stdout: '', stderr: '' });
    upImpl = async () => undefined;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cwdSpy.mockRestore();
    jest.restoreAllMocks();
    fs.rmSync(repo, { recursive: true, force: true });
  });

  describe('remote context', () => {
    it('copies the minimal compose file to remoteDir and gives the orchestrator the remote path', async () => {
      const result = await new DockerComposeStrategy().execute(plan({ remote: true }));

      expect(result.status).toBe('success');
      expect(scpCalls()).toEqual([{ cmd: 'scp', args: [localTemp(), `${SSH_HOST}:${REMOTE_COMPOSE}`] }]);
      expect(orchestrators).toHaveLength(1);
      expect(orchestrators[0].options).toMatchObject({
        context: 'staging',
        service: 'utility',
        composeFile: REMOTE_COMPOSE,
        servicesToStart: ['utility'],
      });
      // The local path must never reach a compose that runs on the remote host.
      expect(orchestrators[0].options.composeFile).not.toContain(repo);
    });

    it('transfers before the orchestrator runs', async () => {
      upImpl = async () => { calls.push({ cmd: 'orchestrator.up', args: [] }); };
      await new DockerComposeStrategy().execute(plan({ remote: true }));

      const order = calls.map((c) => c.cmd);
      expect(order.indexOf('scp')).toBeGreaterThanOrEqual(0);
      expect(order.indexOf('scp')).toBeLessThan(order.indexOf('orchestrator.up'));
    });

    it('names only the one service: no infrastructure and no other Bit in the file', async () => {
      await new DockerComposeStrategy().execute(plan({ remote: true }));

      const compose = orchestrators[0].composeAtUp;
      expect(Object.keys(compose.services).sort()).toEqual(['bitbrat-base', 'utility']);
      expect(compose.services.utility.depends_on).toBeUndefined();
      expect(compose.networks).toEqual({ 'bitbrat-network': { external: true, name: 'bitbrat-staging-network' } });
    });

    // Found on staging (Sprint 74 BL-018): with the key as the name, compose answered
    // "network bitbrat-network declared as external, but could not be found".
    it('joins the existing network by its Docker name, not by its key in the compose file', async () => {
      await new DockerComposeStrategy().execute(plan({ remote: true }));

      const compose = orchestrators[0].composeAtUp;
      expect(compose.networks['bitbrat-network']).toEqual({ external: true, name: 'bitbrat-staging-network' });
      // The service still refers to the network by its key.
      expect(Object.keys(compose.services.utility.networks)).toEqual(['bitbrat-network']);
    });

    it('uses the key as the name when the base file declares no name', async () => {
      fs.writeFileSync(
        path.join(repo, 'infrastructure/docker-compose/docker-compose.staging.yaml'),
        BASE_COMPOSE.replace('    name: bitbrat-staging-network\n', '    driver: bridge\n'),
      );
      await new DockerComposeStrategy().execute(plan({ remote: true }));

      expect(orchestrators[0].composeAtUp.networks).toEqual({ 'bitbrat-network': { external: true, name: 'bitbrat-network' } });
    });

    it("names the network that the repository's staging compose file creates", async () => {
      const realStaging = fs.readFileSync(
        path.resolve(__dirname, '../../../../../infrastructure/docker-compose/docker-compose.staging.yaml'),
        'utf8',
      );
      const declared = (yaml.load(realStaging) as any).networks;
      const key = Object.keys(declared)[0];
      expect(typeof declared[key].name).toBe('string');
      fs.writeFileSync(path.join(repo, 'infrastructure/docker-compose/docker-compose.staging.yaml'), realStaging);

      await new DockerComposeStrategy().execute(plan({ remote: true }));

      expect(orchestrators[0].composeAtUp.networks).toEqual({ [key]: { external: true, name: declared[key].name } });
    });

    it('resolves the build context inside remoteDir (context "." for a file in the root)', async () => {
      await new DockerComposeStrategy().execute(plan({ remote: true }));

      const compose = orchestrators[0].composeAtUp;
      expect(compose.services.utility.build.context).toBe('.');
      expect(compose.services.utility.build.dockerfile).toBe('Dockerfile.service');
      expect(compose.services['bitbrat-base'].build.context).toBe('.');
    });

    it('carries the base image definition, build-only, so it can be built but is never started', async () => {
      await new DockerComposeStrategy().execute(plan({ remote: true }));

      const base = orchestrators[0].composeAtUp.services['bitbrat-base'];
      expect(base.profiles).toEqual(['build-only']);
      expect(base.build.dockerfile).toBe('Dockerfile.base');
      expect(base.image).toContain('bitbrat-base');
      expect(orchestrators[0].options.servicesToStart).toEqual(['utility']);
    });

    it('removes the local and the remote temp file after a successful deploy', async () => {
      await new DockerComposeStrategy().execute(plan({ remote: true }));

      expect(orchestrators[0].localTempExistedAtUp).toBe(true);
      expect(fs.existsSync(localTemp())).toBe(false);
      expect(sshCalls()).toContainEqual({ cmd: 'ssh', args: [SSH_HOST, `rm -f "${REMOTE_COMPOSE}"`] });
    });

    it('removes both temp files when the orchestrator fails', async () => {
      upImpl = async () => { throw new Error('Remote Docker command failed with exit code 1'); };
      const result = await new DockerComposeStrategy().execute(plan({ remote: true }));

      expect(result.status).toBe('failed');
      expect(result.error).toBe('Remote Docker command failed with exit code 1');
      expect(fs.existsSync(localTemp())).toBe(false);
      expect(sshCalls()).toContainEqual({ cmd: 'ssh', args: [SSH_HOST, `rm -f "${REMOTE_COMPOSE}"`] });
    });

    it('stops before any remote container is changed when the transfer fails', async () => {
      execImpl = (cmd) => (cmd === 'scp'
        ? { code: 1, stdout: '', stderr: 'ssh: connect to host staging.example port 22: Connection refused' }
        : { code: 0, stdout: '', stderr: '' });

      const result = await new DockerComposeStrategy().execute(plan({ remote: true }));

      expect(result.status).toBe('failed');
      expect(result.error).toContain(`${SSH_HOST}:${REMOTE_COMPOSE}`);
      expect(result.error).toContain('Connection refused');
      expect(result.error).toContain('No container on the remote host was changed');
      expect(orchestrators).toHaveLength(0);
      expect(fs.existsSync(localTemp())).toBe(false);
      expect(sshCalls().filter((c) => c.args[1].startsWith('rm -f'))).toHaveLength(0);
    });

    it('fails with a clear message when the context has no remoteDir', async () => {
      const p = plan({ remote: true });
      (p.metadata as any).remoteDir = undefined;

      const result = await new DockerComposeStrategy().execute(p);

      expect(result.status).toBe('failed');
      expect(result.error).toContain('Remote directory not configured');
      expect(scpCalls()).toHaveLength(0);
      expect(orchestrators).toHaveLength(0);
    });

    it('does not transfer on --dry-run and still plans with the remote path', async () => {
      const result = await new DockerComposeStrategy().execute(plan({ remote: true, deployOptions: { dryRun: true } }));

      expect(result.status).toBe('success');
      expect(scpCalls()).toHaveLength(0);
      expect(sshCalls().filter((c) => c.args[1].startsWith('rm -f'))).toHaveLength(0);
      expect(orchestrators[0].options).toMatchObject({ composeFile: REMOTE_COMPOSE, dryRun: true });
    });

    it('fixes the build context for a service that exists only in the context compose file', async () => {
      await new DockerComposeStrategy().execute(plan({ remote: true, service: 'legacy-only' }));

      expect(scpCalls()[0].args[1]).toBe(`${SSH_HOST}:${REMOTE_DIR}/.docker-compose.legacy-only.temp.yaml`);
      expect(orchestrators[0].options).toMatchObject({
        composeFile: `${REMOTE_DIR}/.docker-compose.legacy-only.temp.yaml`,
        servicesToStart: ['legacy-only'],
      });
      const compose = orchestrators[0].composeAtUp;
      expect(Object.keys(compose.services).sort()).toEqual(['bitbrat-base', 'legacy-only']);
      expect(compose.services['legacy-only'].build.context).toBe('.');
      expect(compose.networks).toEqual({ 'bitbrat-network': { external: true, name: 'bitbrat-staging-network' } });
      expect(compose.services['bitbrat-base'].build.context).toBe('.');
    });
  });

  describe('local context (commands unchanged)', () => {
    it('runs no scp or ssh and passes the local temp file, without servicesToStart', async () => {
      const result = await new DockerComposeStrategy().execute(plan({ remote: false }));

      expect(result.status).toBe('success');
      expect(calls).toEqual([]);
      expect(orchestrators[0].options.composeFile).toBe(localTemp());
      expect(orchestrators[0].options).not.toHaveProperty('servicesToStart');
      expect(orchestrators[0].options.service).toBe('utility');
      expect(fs.existsSync(localTemp())).toBe(false);
    });

    it('writes the same corrected compose content as for a remote host', async () => {
      await new DockerComposeStrategy().execute(plan({ remote: false }));

      const compose = orchestrators[0].composeAtUp;
      expect(compose.services.utility.build.context).toBe('.');
      expect(compose.services['bitbrat-base'].build.context).toBe('.');
      expect(compose.services.utility.depends_on).toBeUndefined();
    });
  });
});
