import * as path from 'path';
import { execCmd } from '../exec';

export interface PortAssignment {
  service: string;
  port: number;
  explicit: boolean;
  /** Sprint 74 (BL-004): the port is the one the service's running container already publishes. */
  kept?: boolean;
}

export class PortManager {
  private readonly defaultStartPort = 3001;

  /**
   * Query the actual running containers on the target (local or remote) to discover
   * which ports are already allocated. This prevents port conflicts when deploying
   * a single service with --service --no-deps.
   *
   * @param targetConfig Target configuration (includes host for remote deployments)
   * @returns Set of ports currently in use by running containers
   */
  private async discoverUsedPorts(targetConfig: any): Promise<Set<number>> {
    const usedPorts = new Set<number>();

    try {
      // Get all running container port mappings
      // Format: "8080/tcp -> 0.0.0.0:8080" or "8080/tcp, 9090/tcp -> 0.0.0.0:9090"
      const isRemote = targetConfig?.host?.startsWith('ssh://');

      let result: { code: number; stdout: string; stderr: string };

      if (isRemote && targetConfig?.host && targetConfig?.remoteDir) {
        // Remote: ssh root@host "docker ps --format '{{.Ports}}'"
        const sshHost = targetConfig.host.replace('ssh://', '');
        result = await execCmd('ssh', [sshHost, 'docker ps --format "{{.Ports}}"']);
      } else {
        // Local: docker ps --format '{{.Ports}}'
        result = await execCmd('docker', ['ps', '--format', '{{.Ports}}']);
      }

      if (result.stdout) {
        // Parse port mappings like "0.0.0.0:3001->3000/tcp"
        const portRegex = /0\.0\.0\.0:(\d+)/g;
        let match;
        while ((match = portRegex.exec(result.stdout)) !== null) {
          usedPorts.add(parseInt(match[1], 10));
        }
      }
    } catch (error) {
      // If docker ps fails (daemon not running, SSH error, etc.), log and continue
      // with empty set. This gracefully degrades to the existing behavior.
      console.warn(`[brat] Failed to discover used ports: ${error}. Continuing without live port discovery.`);
    }

    return usedPorts;
  }

  /**
   * Sprint 74 (BL-004): the host port each compose service of `projectName` publishes right now, read
   * from the running containers (`<project>-<service>-<n>`). Used by single-service deploys so the
   * redeployed service keeps its port: without it, live port discovery marks the service's own port as
   * taken and every such deploy moves the service to a new one. Returns an empty map when discovery
   * fails (the previous behaviour: a free port is assigned).
   */
  public async discoverServicePorts(targetConfig: any, projectName: string): Promise<Map<string, number>> {
    const ports = new Map<string, number>();
    try {
      const isRemote = targetConfig?.host?.startsWith('ssh://');
      let result: { code: number; stdout: string; stderr: string };
      if (isRemote && targetConfig?.host && targetConfig?.remoteDir) {
        const sshHost = targetConfig.host.replace('ssh://', '');
        result = await execCmd('ssh', [sshHost, 'docker ps --format "{{.Names}}|{{.Ports}}"']);
      } else {
        result = await execCmd('docker', ['ps', '--format', '{{.Names}}|{{.Ports}}']);
      }
      const prefix = `${projectName}-`;
      for (const line of (result.stdout || '').split('\n')) {
        const [name, portsText] = line.trim().split('|');
        if (!name || !portsText || !name.startsWith(prefix)) continue;
        const service = name.slice(prefix.length).replace(/-\d+$/, '');
        const match = /0\.0\.0\.0:(\d+)->/.exec(portsText);
        if (service && match && !ports.has(service)) ports.set(service, parseInt(match[1], 10));
      }
    } catch (error) {
      console.warn(`[brat] Failed to discover current service ports: ${error}. Ports will be assigned as free ports.`);
    }
    return ports;
  }

  /**
   * @param targetConfig Deployment target. Sprint 74 (BL-004): when it carries `keepPortsOfProject`
   *   (a compose project name), a service without an explicit `<SERVICE>_HOST_PORT` keeps the port its
   *   running container publishes instead of getting the next free one.
   */
  public async resolvePorts(
    serviceFiles: string[],
    env: { [key: string]: any },
    targetConfig?: any
  ): Promise<PortAssignment[]> {
    const assignments: PortAssignment[] = [];
    const currentPorts: Map<string, number> | undefined = targetConfig?.keepPortsOfProject
      ? await this.discoverServicePorts(targetConfig, targetConfig.keepPortsOfProject)
      : undefined;

    // Discover ports already in use by running containers on the target
    // This ensures we don't conflict with services that aren't in our compose file list
    // (e.g., when using --service tool-gateway --no-deps, other services are still running)
    const usedPorts = targetConfig ? await this.discoverUsedPorts(targetConfig) : new Set<number>();

    // First pass: identify explicit ports from environment variables
    const hostPortOf = (service: string) => env[`${service.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_HOST_PORT`];
    const explicitPorts = new Set(
      serviceFiles.map((file) => parseInt(String(hostPortOf(path.basename(file).replace('.compose.yaml', ''))), 10)),
    );
    for (const file of serviceFiles) {
      const serviceName = path.basename(file).replace('.compose.yaml', '');
      const hostPort = hostPortOf(serviceName);
      if (hostPort !== undefined) {
        const port = parseInt(String(hostPort), 10);
        assignments.push({ service: serviceName, port, explicit: true });
        usedPorts.add(port);
      } else if (currentPorts?.has(serviceName) && !explicitPorts.has(currentPorts.get(serviceName)!)) {
        const port = currentPorts.get(serviceName)!;
        assignments.push({ service: serviceName, port, explicit: false, kept: true });
        usedPorts.add(port);
      } else {
        assignments.push({ service: serviceName, port: -1, explicit: false });
      }
    }

    // Second pass: resolve implicit ports by finding next available port
    // Now this considers BOTH explicitly assigned ports AND live container ports
    let nextFreePort = this.defaultStartPort;
    for (const assignment of assignments) {
      if (!assignment.explicit && !assignment.kept) {
        while (usedPorts.has(nextFreePort)) {
          nextFreePort++;
        }
        assignment.port = nextFreePort;
        usedPorts.add(nextFreePort);
        nextFreePort++;
      }
    }

    return assignments;
  }

  public getEnvOverrides(assignments: PortAssignment[]): { [key: string]: string } {
    const overrides: { [key: string]: string } = {};
    for (const assignment of assignments) {
      if (!assignment.explicit) {
        const upperSvc = assignment.service.toUpperCase().replace(/[^A-Z0-9]/g, '_');
        overrides[`${upperSvc}_HOST_PORT`] = String(assignment.port);
      }
    }
    return overrides;
  }
}
