/**
 * Service port discovery (Sprint 75, BL-026). `execSync` is replaced by a mock: no shell runs in these tests.
 */
jest.mock('child_process', () => ({ execSync: jest.fn() }));

import { execSync } from 'child_process';
import { discoverGatewayPort, discoverServicePort } from '../gateway-discovery';

const exec = execSync as unknown as jest.Mock;

beforeEach(() => {
  exec.mockReset();
  exec.mockReturnValue('0.0.0.0:3028->3000/tcp, [::]:3028->3000/tcp');
});

describe('discoverServicePort', () => {
  it('asks docker ps for the named compose service over SSH and returns the host port', async () => {
    await expect(discoverServicePort('ssh://root@staging.bitbrat.lan', 'admin-ui')).resolves.toBe('3028');
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0][0]).toBe(`ssh root@staging.bitbrat.lan "docker ps --filter 'label=com.docker.compose.service=admin-ui' --format '{{.Ports}}'"`);
  });

  it('refuses a name that is not a compose service name before any command is built', async () => {
    await expect(discoverServicePort('unix:///x', 'Admin UI')).resolves.toBeNull();
    await expect(discoverServicePort('unix:///x', "a'b")).resolves.toBeNull();
    expect(exec).not.toHaveBeenCalled();
  });

  it('returns null when docker fails or publishes no port', async () => {
    exec.mockImplementationOnce(() => { throw new Error('ssh: connect refused'); });
    await expect(discoverServicePort('ssh://root@h', 'admin-ui')).resolves.toBeNull();
    exec.mockReturnValueOnce('');
    await expect(discoverServicePort('ssh://root@h', 'admin-ui')).resolves.toBeNull();
  });
});

describe('discoverGatewayPort (existing callers)', () => {
  it('still asks for api-gateway on the local socket', async () => {
    await expect(discoverGatewayPort('unix:///var/run/docker.sock')).resolves.toBe('3028');
    expect(exec.mock.calls[0][0]).toBe("docker ps --filter 'label=com.docker.compose.service=api-gateway' --format '{{.Ports}}'");
  });
});
