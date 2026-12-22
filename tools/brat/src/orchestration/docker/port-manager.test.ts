/**
 * Sprint 74 (BL-004): PortManager keeps the host port a service's running container publishes when a
 * single-service deploy asks for it (`keepPortsOfProject`).
 *
 * Before, live port discovery counted the redeployed service's own port as taken, so each
 * single-service deploy moved the service to a new host port and rewrote every other port in .env.brat.
 */

jest.mock('../exec', () => ({ execCmd: jest.fn() }));

import { execCmd } from '../exec';
import { PortManager } from './port-manager';

const mockExec = execCmd as jest.MockedFunction<typeof execCmd>;

/** `docker ps` answers for the two formats PortManager asks for. */
function dockerPs(rows: Array<[name: string, ports: string]>) {
  mockExec.mockImplementation(async (_cmd: string, args: readonly string[] = []) => {
    const joined = args.join(' ');
    const stdout = joined.includes('{{.Names}}|{{.Ports}}')
      ? rows.map(([n, p]) => `${n}|${p}`).join('\n')
      : rows.map(([, p]) => p).join('\n');
    return { code: 0, stdout, stderr: '' } as any;
  });
}

const files = (...names: string[]) => names.map((n) => `infrastructure/docker-compose/services/${n}.compose.yaml`);
const byService = (assignments: Array<{ service: string; port: number }>) =>
  Object.fromEntries(assignments.map((a) => [a.service, a.port]));

const STAGING_ROWS: Array<[string, string]> = [
  ['bitbrat-staging-utility-1', '0.0.0.0:3025->3020/tcp, [::]:3025->3020/tcp'],
  ['bitbrat-staging-llm-bot-1', '0.0.0.0:3006->3000/tcp, [::]:3006->3000/tcp'],
  ['bitbrat-staging-event-stream-analyzer-1', '0.0.0.0:3023->3000/tcp'],
  ['bitbrat-staging-nats-1', '4222/tcp, 0.0.0.0:8222->8222/tcp'],
  ['other-project-utility-1', '0.0.0.0:3001->3020/tcp'],
];

describe('PortManager (Sprint 74 BL-004)', () => {
  const local = { host: 'unix:///var/run/docker.sock' };
  const remote = { host: 'ssh://root@staging.example', remoteDir: '/opt/bitbrat-staging' };

  beforeEach(() => {
    mockExec.mockReset();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('discoverServicePorts()', () => {
    it('maps the compose services of one project to their published host ports', async () => {
      dockerPs(STAGING_ROWS);
      const ports = await new PortManager().discoverServicePorts(local, 'bitbrat-staging');

      expect(Object.fromEntries(ports)).toEqual({
        utility: 3025,
        'llm-bot': 3006,
        'event-stream-analyzer': 3023,
        nats: 8222,
      });
      expect(mockExec).toHaveBeenCalledWith('docker', ['ps', '--format', '{{.Names}}|{{.Ports}}']);
    });

    it('asks the remote host over ssh for a remote target', async () => {
      dockerPs(STAGING_ROWS);
      await new PortManager().discoverServicePorts(remote, 'bitbrat-staging');
      expect(mockExec).toHaveBeenCalledWith('ssh', ['root@staging.example', 'docker ps --format "{{.Names}}|{{.Ports}}"']);
    });

    it('returns an empty map when docker ps fails', async () => {
      mockExec.mockRejectedValue(new Error('daemon not running'));
      const ports = await new PortManager().discoverServicePorts(local, 'bitbrat-staging');
      expect(ports.size).toBe(0);
    });
  });

  describe('resolvePorts() with keepPortsOfProject', () => {
    it('keeps the port of every service that is running', async () => {
      dockerPs(STAGING_ROWS);
      const assignments = await new PortManager().resolvePorts(
        files('utility', 'llm-bot'), {}, { ...remote, keepPortsOfProject: 'bitbrat-staging' },
      );

      expect(byService(assignments)).toEqual({ utility: 3025, 'llm-bot': 3006 });
      expect(assignments.every((a) => a.kept && !a.explicit)).toBe(true);
    });

    it('writes kept ports into the env overrides, so .env.brat matches the running containers', async () => {
      dockerPs(STAGING_ROWS);
      const manager = new PortManager();
      const assignments = await manager.resolvePorts(
        files('utility', 'llm-bot'), {}, { ...remote, keepPortsOfProject: 'bitbrat-staging' },
      );
      expect(manager.getEnvOverrides(assignments)).toEqual({ UTILITY_HOST_PORT: '3025', LLM_BOT_HOST_PORT: '3006' });
    });

    it('gives a service without a running container the next free port', async () => {
      dockerPs(STAGING_ROWS);
      const assignments = await new PortManager().resolvePorts(
        files('utility', 'brand-new'), {}, { ...local, keepPortsOfProject: 'bitbrat-staging' },
      );

      // 3001 is taken by another project's container; kept and used ports are skipped.
      expect(byService(assignments)).toEqual({ utility: 3025, 'brand-new': 3002 });
      expect(assignments.find((a) => a.service === 'brand-new')).toMatchObject({ explicit: false });
      expect(assignments.find((a) => a.service === 'brand-new')!.kept).toBeUndefined();
    });

    it('lets an explicit <SERVICE>_HOST_PORT win over the running port', async () => {
      dockerPs(STAGING_ROWS);
      const assignments = await new PortManager().resolvePorts(
        files('utility'), { UTILITY_HOST_PORT: '5000' }, { ...local, keepPortsOfProject: 'bitbrat-staging' },
      );
      expect(assignments).toEqual([{ service: 'utility', port: 5000, explicit: true }]);
    });

    it('does not take ports from a different compose project', async () => {
      dockerPs(STAGING_ROWS);
      const assignments = await new PortManager().resolvePorts(
        files('utility'), {}, { ...local, keepPortsOfProject: 'bitbrat-local' },
      );
      expect(assignments[0]).toMatchObject({ service: 'utility', explicit: false });
      expect(assignments[0].kept).toBeUndefined();
      expect([3001, 3006, 3023, 3025, 8222]).not.toContain(assignments[0].port);
    });

    it('falls back to free ports when the current ports cannot be read', async () => {
      mockExec.mockRejectedValue(new Error('ssh: connect failed'));
      const assignments = await new PortManager().resolvePorts(
        files('utility'), {}, { ...remote, keepPortsOfProject: 'bitbrat-staging' },
      );
      expect(assignments).toEqual([{ service: 'utility', port: 3001, explicit: false }]);
    });
  });

  it('gives up a kept port that another service now claims explicitly', async () => {
    dockerPs(STAGING_ROWS);
    const assignments = await new PortManager().resolvePorts(
      files('utility', 'llm-bot'), { LLM_BOT_HOST_PORT: '3025' }, { ...remote, keepPortsOfProject: 'bitbrat-staging' },
    );
    expect(byService(assignments)).toEqual({ utility: 3002, 'llm-bot': 3025 });
  });

  describe('resolvePorts() without keepPortsOfProject', () => {
    it('treats every published port as taken, including the service\'s own', async () => {
      dockerPs(STAGING_ROWS);
      const assignments = await new PortManager().resolvePorts(files('utility', 'llm-bot'), {}, remote);

      expect(byService(assignments)).toEqual({ utility: 3002, 'llm-bot': 3003 });
      expect(mockExec).toHaveBeenCalledTimes(1);
    });
  });
});
