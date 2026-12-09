/**
 * Sprint 74 (BL-006): `brat bit deploy --dry-run` makes no change on a remote host.
 *
 * Before this sprint a dry run against a remote context still synced the hooks directory (rsync
 * --delete), ran the remote pre-deploy hook (with a freshly generated GCP access token), copied the
 * secure files (scp) and, on the bulk path, copied the merged compose file.
 *
 * These tests use a real temporary repository directory, the real HookExecutor, and record every
 * external command: execCmd() and child_process.execSync().
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type Call = { cmd: string; args: string[] };
const calls: Call[] = [];

jest.mock('../exec', () => ({
  execCmd: jest.fn(async (cmd: string, args: string[]) => {
    calls.push({ cmd, args });
    return { code: 0, stdout: cmd === 'gcloud' ? 'fake-gcp-access-token-9d1f\n' : '', stderr: '' };
  }),
}));

const shellCommands: string[] = [];

jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execSync: jest.fn((command: string) => {
    shellCommands.push(command);
    return '';
  }),
}));

const orchestratorOptions: any[] = [];
const upCalls: number[] = [];

jest.mock('../docker/orchestrator', () => ({
  DockerOrchestrator: jest.fn().mockImplementation((options: any) => {
    orchestratorOptions.push(options);
    return {
      up: jest.fn(async () => {
        upCalls.push(calls.length + shellCommands.length);
      }),
    };
  }),
}));

import { DockerComposeStrategy } from './docker-compose-strategy';
import type { DeploymentPlan } from './strategy';

const SSH_HOST = 'root@staging.example';
const REMOTE_DIR = '/opt/bitbrat-staging';
const HOOK = '.brat/hooks/staging/pre-deploy-gcp-auth.sh';
const SECRET_CONTENT = 'secure-file-content-must-never-be-printed-4be1';

const BASE_COMPOSE = `
services:
  bitbrat-base:
    profiles:
      - build-only
    build:
      context: ../..
      dockerfile: Dockerfile.base
    image: bitbrat-base:latest
  nats:
    image: nats:2-alpine
networks:
  bitbrat-network:
    name: bitbrat-staging-network
`;

const UTILITY_COMPOSE = `
services:
  utility:
    build:
      context: ../..
      dockerfile: Dockerfile.service
    networks:
      bitbrat-network: {}
`;

const SECURE_FILE = {
  local: '.secure.staging/gcp-credentials.json',
  target: '/var/secrets/gcp-credentials.json',
  env: 'GOOGLE_APPLICATION_CREDENTIALS',
  permissions: '0400',
};

describe('DockerComposeStrategy --dry-run on a remote context (Sprint 74 BL-006)', () => {
  let repo: string;
  let cwdSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;

  const context = (remote: boolean): any => ({
    name: remote ? 'staging' : 'local',
    deployment: {
      type: 'docker-compose',
      docker: remote ? { host: `ssh://${SSH_HOST}`, remoteDir: REMOTE_DIR } : { host: 'unix:///var/run/docker.sock' },
      hooks: remote ? { 'pre-deploy': HOOK, 'post-deploy': HOOK } : undefined,
    },
    runtime: { envVars: {} },
  });

  function plan(remote: boolean, deployOptions: Record<string, unknown>): DeploymentPlan {
    return {
      service: { name: 'utility', active: true } as any,
      context: context(remote),
      envVars: {},
      secrets: {},
      metadata: {
        composeFilePath: path.join(repo, `infrastructure/docker-compose/docker-compose.${remote ? 'staging' : 'local'}.yaml`),
        remoteHost: remote ? `ssh://${SSH_HOST}` : undefined,
        remoteDir: remote ? REMOTE_DIR : undefined,
        deployOptions,
        secureFiles: [SECURE_FILE],
      } as any,
    };
  }

  const services = (): any[] => [{ name: 'utility', active: true, secureFiles: [SECURE_FILE] }];

  /** Everything that was run outside this process, as one line each. */
  const allCommands = (): string[] => [...calls.map((c) => `${c.cmd} ${c.args.join(' ')}`), ...shellCommands];
  /** Commands that reach the remote host or produce a credential for it. */
  const remoteCommands = (): string[] => allCommands().filter((c) => /^(ssh|scp|rsync|gcloud)\b/.test(c));
  const logged = (): string => logSpy.mock.calls.map((args) => args.join(' ')).join('\n');

  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brat-dry-run-remote-')));
    fs.mkdirSync(path.join(repo, 'infrastructure/docker-compose/services'), { recursive: true });
    for (const name of ['staging', 'local']) {
      fs.writeFileSync(path.join(repo, `infrastructure/docker-compose/docker-compose.${name}.yaml`), BASE_COMPOSE);
    }
    fs.writeFileSync(path.join(repo, 'infrastructure/docker-compose/services/utility.compose.yaml'), UTILITY_COMPOSE);
    fs.mkdirSync(path.join(repo, '.brat/hooks/staging'), { recursive: true });
    fs.writeFileSync(path.join(repo, HOOK), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.mkdirSync(path.join(repo, '.secure.staging'), { recursive: true });
    fs.writeFileSync(path.join(repo, SECURE_FILE.local), SECRET_CONTENT);
    fs.writeFileSync(path.join(repo, '.gitignore'), '.secure.*\n');
    cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(repo);
    calls.length = 0;
    shellCommands.length = 0;
    orchestratorOptions.length = 0;
    upCalls.length = 0;
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cwdSpy.mockRestore();
    jest.restoreAllMocks();
    fs.rmSync(repo, { recursive: true, force: true });
  });

  describe('single service', () => {
    it('runs no ssh, scp, rsync or gcloud command', async () => {
      const result = await new DockerComposeStrategy().execute(plan(true, { dryRun: true }));

      expect(result.status).toBe('success');
      expect(remoteCommands()).toEqual([]);
      expect(allCommands()).toEqual([]);
    });

    it('still asks the orchestrator for a dry run, with the remote compose path', async () => {
      await new DockerComposeStrategy().execute(plan(true, { dryRun: true }));

      expect(orchestratorOptions).toHaveLength(1);
      expect(orchestratorOptions[0]).toMatchObject({
        dryRun: true,
        service: 'utility',
        composeFile: `${REMOTE_DIR}/.docker-compose.utility.temp.yaml`,
      });
      expect(upCalls).toHaveLength(1);
    });

    it('prints the hook sync, each remote hook and each transfer it would make', async () => {
      await new DockerComposeStrategy().execute(plan(true, { dryRun: true }));

      const out = logged();
      expect(out).toContain(`[dry-run] Would sync ${repo}/.brat/hooks/ to ${SSH_HOST}:${REMOTE_DIR}/.brat/hooks/ (rsync --delete)`);
      expect(out).toContain(`[hooks] [dry-run] Would run pre-deploy hook on remote: ${SSH_HOST}:${REMOTE_DIR}/${HOOK}`);
      expect(out).toContain(`[hooks] [dry-run] Would run post-deploy hook on remote: ${SSH_HOST}:${REMOTE_DIR}/${HOOK}`);
      expect(out).toContain(
        `[dry-run] Would transfer secure file ${SECURE_FILE.local} to ${SSH_HOST}:${REMOTE_DIR}/.secure/gcp-credentials.json (0400)`
      );
      expect(out).toContain(`[dry-run] Would transfer ${repo}/.docker-compose.utility.temp.yaml to ${SSH_HOST}:${REMOTE_DIR}/.docker-compose.utility.temp.yaml`);
    });

    it('does not claim that anything was synced, run or transferred', async () => {
      await new DockerComposeStrategy().execute(plan(true, { dryRun: true }));

      const out = logged();
      expect(out).not.toMatch(/synced successfully|hook succeeded|Transferred \d+ secure file|Executing pre-deploy hook/);
    });

    it('prints secure file paths but never their contents or a token', async () => {
      await new DockerComposeStrategy().execute(plan(true, { dryRun: true }));

      const out = logged();
      expect(out).toContain(SECURE_FILE.local);
      expect(out).not.toContain(SECRET_CONTENT);
      expect(out).not.toContain('fake-gcp-access-token');
    });

    it('leaves no temporary compose file behind', async () => {
      await new DockerComposeStrategy().execute(plan(true, { dryRun: true }));

      expect(fs.readdirSync(repo).filter((name) => name.startsWith('.docker-compose.'))).toEqual([]);
    });

    it('without --dry-run the same plan does reach the remote host (the recorder sees it)', async () => {
      const result = await new DockerComposeStrategy().execute(plan(true, {}));

      expect(result.status).toBe('success');
      const remote = remoteCommands();
      expect(remote.some((c) => c.startsWith('rsync -az --delete'))).toBe(true);
      expect(remote.some((c) => c.startsWith('gcloud auth print-access-token'))).toBe(true);
      expect(remote.some((c) => c.startsWith(`ssh ${SSH_HOST} cd "${REMOTE_DIR}" && `) && c.includes(`sh "${REMOTE_DIR}/${HOOK}"`))).toBe(true);
      expect(remote.some((c) => c.startsWith('scp -P 22 ') && c.includes('gcp-credentials.json'))).toBe(true);
      expect(remote.some((c) => c.startsWith('scp ') && c.endsWith('.docker-compose.utility.temp.yaml'))).toBe(true);
    });
  });

  describe('all services (bulk)', () => {
    it('runs no ssh, scp, rsync or gcloud command', async () => {
      const results = await new DockerComposeStrategy().deployAll(services(), context(true), { dryRun: true } as any);

      expect(results.map((r) => r.status)).toEqual(['success']);
      expect(remoteCommands()).toEqual([]);
      // The only command left is the local, read-only git-ignore check of the secure file.
      expect(allCommands().every((c) => c.startsWith('git check-ignore '))).toBe(true);
    });

    it('still asks the orchestrator for a dry run, with the remote merged compose path', async () => {
      await new DockerComposeStrategy().deployAll(services(), context(true), { dryRun: true } as any);

      expect(orchestratorOptions).toHaveLength(1);
      expect(orchestratorOptions[0]).toMatchObject({
        dryRun: true,
        composeFile: `${REMOTE_DIR}/.docker-compose.merged.yaml`,
      });
      expect(orchestratorOptions[0].servicesToStart).toEqual(expect.arrayContaining(['utility', 'nats']));
      expect(upCalls).toHaveLength(1);
    });

    it('prints the hook sync, each remote hook and each transfer it would make', async () => {
      await new DockerComposeStrategy().deployAll(services(), context(true), { dryRun: true } as any);

      const out = logged();
      expect(out).toContain(`[dry-run] Would sync ${repo}/.brat/hooks/ to ${SSH_HOST}:${REMOTE_DIR}/.brat/hooks/ (rsync --delete)`);
      expect(out).toContain(`[hooks] [dry-run] Would run pre-deploy hook on remote: ${SSH_HOST}:${REMOTE_DIR}/${HOOK}`);
      expect(out).toContain(`[hooks] [dry-run] Would run post-deploy hook on remote: ${SSH_HOST}:${REMOTE_DIR}/${HOOK}`);
      expect(out).toContain(
        `[dry-run] Would transfer secure file ${SECURE_FILE.local} to ${SSH_HOST}:${REMOTE_DIR}/.secure/gcp-credentials.json (0400)`
      );
      expect(out).toContain(`[dry-run] Would transfer ${repo}/.docker-compose.merged.yaml to ${SSH_HOST}:${REMOTE_DIR}/.docker-compose.merged.yaml`);
      expect(out).not.toContain(SECRET_CONTENT);
      expect(out).not.toMatch(/synced successfully|hook succeeded|transferred successfully|Transferred and mounted/);
    });

    it('leaves no temporary compose file behind', async () => {
      await new DockerComposeStrategy().deployAll(services(), context(true), { dryRun: true } as any);

      expect(fs.readdirSync(repo).filter((name) => name.startsWith('.docker-compose.'))).toEqual([]);
    });

    it('without --dry-run the same deploy does reach the remote host (the recorder sees it)', async () => {
      const results = await new DockerComposeStrategy().deployAll(services(), context(true), {} as any);

      expect(results.map((r) => r.status)).toEqual(['success']);
      const remote = remoteCommands();
      expect(remote.some((c) => c.startsWith('rsync -az --delete'))).toBe(true);
      expect(remote.some((c) => c.startsWith('gcloud auth print-access-token'))).toBe(true);
      expect(remote.some((c) => c.startsWith('scp -P 22 ') && c.includes('gcp-credentials.json'))).toBe(true);
      expect(remote.some((c) => c.startsWith('scp ') && c.endsWith('.docker-compose.merged.yaml'))).toBe(true);
    });
  });

  describe('local context', () => {
    it('a dry run prints no remote preview line and runs no remote command', async () => {
      const result = await new DockerComposeStrategy().execute(plan(false, { dryRun: true }));

      expect(result.status).toBe('success');
      expect(remoteCommands()).toEqual([]);
      expect(logged()).not.toContain('[dry-run] Would');
      expect(orchestratorOptions[0]).toMatchObject({ dryRun: true, service: 'utility' });
    });
  });
});
