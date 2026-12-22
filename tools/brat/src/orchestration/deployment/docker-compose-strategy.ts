/**
 * Docker Compose Deployment Strategy
 *
 * Deploys services to local or remote Docker Compose environments.
 * Supports both local unix socket and remote SSH docker hosts.
 *
 * @module orchestration/deployment/docker-compose-strategy
 * @since Sprint 372
 */

import type {
  DeploymentStrategy,
  DeploymentPlan,
  DeploymentResult,
  ValidationResult,
  DeployOptions,
  ServiceWithName,
} from './strategy';
import type { ResolvedContext } from '../../context/types';
import type { SecureFile } from '../../config/types';
import { DockerOrchestrator, DockerOrchestratorOptions } from '../docker/orchestrator';
import { ContainerStartError } from '../docker/start-check';
import { SecureFilesValidator } from '../../validation/secure-files-validator';
import { ComposeMerger } from '../docker/compose-merger';
import { InfrastructureRegistry } from '../../infrastructure/registry';
import { HookExecutor } from '../hooks/hook-executor'; // Sprint 15: Deployment lifecycle hooks
import { execCmd } from '../exec';
import * as fs from 'fs';
import * as path from 'path';
import yaml from 'js-yaml';

/**
 * Docker Compose deployment strategy.
 * Delegates to existing DockerOrchestrator for execution.
 * Sprint 15: Added deployment lifecycle hooks support.
 */
export class DockerComposeStrategy implements DeploymentStrategy {
  readonly name = 'docker-compose';
  readonly supportsBulkDeployment = true;

  // Sprint 15: Hook executor for deployment lifecycle hooks
  private readonly hookExecutor = new HookExecutor();

  /**
   * Prepare deployment plan for Docker Compose.
   *
   * Loads environment configuration from execution context,
   * determines docker host (unix socket or SSH), and prepares
   * compose file paths.
   *
   * @param service - Service to deploy (with name)
   * @param context - Resolved execution context
   * @param options - Deployment options
   * @returns Deployment plan
   */
  async prepare(
    service: ServiceWithName,
    context: ResolvedContext,
    options: DeployOptions
  ): Promise<DeploymentPlan> {
    // Extract docker configuration from context
    const dockerConfig = context.deployment.docker;
    if (!dockerConfig) {
      throw new Error(
        `Docker configuration missing in context '${context.name}'. ` +
          `Check deployment.docker in architecture.yaml executionContexts.${context.name}`
      );
    }

    // Determine if this is a remote deployment
    const isRemote = dockerConfig.host?.startsWith('ssh://');

    // Load environment variables from context
    const envVars = context.runtime.envVars || {};

    // Sprint 374: Validate and process secureFiles
    const secureFiles = service.secureFiles || [];
    let processedSecureFiles: SecureFile[] = [];

    if (secureFiles.length > 0) {
      // Validate secure files
      const validator = new SecureFilesValidator(process.cwd());
      const validationResult = await validator.validate(secureFiles, context.name);

      // Log warnings (non-fatal)
      if (validationResult.warnings.length > 0) {
        console.warn(
          `[docker-compose-strategy] Secure file warnings for ${service.name}:\n` +
            validationResult.warnings.map((w) => `  - ${w}`).join('\n')
        );
      }

      // Abort on validation errors
      if (!validationResult.valid) {
        throw new Error(
          `Secure file validation failed for ${service.name}:\n` +
            validationResult.errors.map((e) => `  - ${e}`).join('\n')
        );
      }

      // Filter files by current execution context
      processedSecureFiles = secureFiles.filter((file) => {
        if (!file.context) return true; // No context restriction
        return file.context === context.name;
      });

      console.log(
        `[docker-compose-strategy] ${processedSecureFiles.length} secure file(s) applicable for context '${context.name}'`
      );
    }

    // Prepare metadata
    const metadata: DeploymentPlan['metadata'] = {
      dockerfilePath: this.getDockerfilePath(service),
      composeFilePath: this.getComposeFilePath(context, service),
      remoteHost: isRemote ? dockerConfig.host : undefined,
      remoteDir: dockerConfig.remoteDir,
      deployOptions: options, // Store options for execute() phase
      secureFiles: processedSecureFiles, // Sprint 374: Include processed secure files
    };

    return {
      service,
      context,
      envVars,
      secrets: {}, // Secrets handled via env files in docker-compose
      metadata,
    };
  }

  /**
   * Validate deployment plan.
   *
   * Checks:
   * - Dockerfile exists
   * - Compose file exists (or can be generated)
   * - Docker host is accessible
   *
   * @param plan - Deployment plan
   * @returns Validation result
   */
  async validate(plan: DeploymentPlan): Promise<ValidationResult> {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Check Dockerfile exists
    const dockerfilePath = plan.metadata.dockerfilePath as string;
    if (dockerfilePath && !fs.existsSync(dockerfilePath)) {
      errors.push(`Dockerfile not found: ${dockerfilePath}`);
    }

    // Check compose file exists or can be generated
    const composeFilePath = plan.metadata.composeFilePath as string;
    if (composeFilePath && !fs.existsSync(composeFilePath)) {
      warnings.push(
        `Compose file not found: ${composeFilePath}. ` +
          `Will be generated automatically if service is registered in architecture.yaml`
      );
    }

    // Validate remote host format if SSH
    const remoteHost = plan.metadata.remoteHost as string | undefined;
    if (remoteHost && !remoteHost.match(/^ssh:\/\/.+@.+$/)) {
      errors.push(
        `Invalid SSH host format: ${remoteHost}. ` +
          `Expected format: ssh://user@host or ssh://user@host:port`
      );
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
    };
  }

  /**
   * Sprint 74 (BL-004): make the minimal single-service compose file usable from where it is written,
   * the repository root (locally) or `remoteDir` (remote host).
   *
   * 1. Build contexts. Service definitions are copied from files under `infrastructure/docker-compose/`,
   *    where `context: ../..` means the repository root. From a file in the root the same value points
   *    two directories above it, so it is rewritten exactly as ComposeMerger does for the bulk file.
   * 2. Base image. Service images are built `FROM bitbrat-base`, and the orchestrator builds that image
   *    from the compose file it is given. The minimal file therefore carries the `bitbrat-base`
   *    definition of the context's compose file. It has the `build-only` profile, so it is never started.
   */
  private finalizeMinimalCompose(minimalCompose: any, baseCompose: any): void {
    const fixContext = (service: any): void => {
      const build = service?.build;
      if (!build || typeof build !== 'object' || !build.context) return;
      if (build.context === '../..') build.context = '.';
      else if (build.context === '../../..') build.context = '..';
    };

    const baseImageService = baseCompose?.services?.['bitbrat-base'];
    if (baseImageService && !minimalCompose.services['bitbrat-base']) {
      minimalCompose.services['bitbrat-base'] = JSON.parse(JSON.stringify(baseImageService));
    }

    for (const name of Object.keys(minimalCompose.services || {})) {
      const original = minimalCompose.services[name];
      if (!original || typeof original !== 'object') continue;
      const service = { ...original, ...(original.build && typeof original.build === 'object' && { build: { ...original.build } }) };
      fixContext(service);
      minimalCompose.services[name] = service;
    }
  }

  /**
   * Execute deployment using DockerOrchestrator.
   *
   * Sprint 375: Now uses ComposeMerger to:
   * 1. Merge service-specific compose files (infrastructure/docker-compose/services/*.compose.yaml)
   * 2. Inject secureFiles volume mounts and environment variables
   * 3. Write temporary merged file for deployment
   *
   * Delegates to existing DockerOrchestrator which handles:
   * - Building docker images
   * - Syncing files to remote host (if SSH)
   * - Running docker-compose up
   * - Port management
   *
   * @param plan - Validated deployment plan
   * @returns Deployment result
   */
  async execute(plan: DeploymentPlan): Promise<DeploymentResult> {
    const startTime = Date.now();
    let tempComposePath: string | null = null;
    // Sprint 74 (BL-004): the copy of the minimal compose file on a remote host, removed in `finally`.
    let remoteTempCompose: { sshHost: string; path: string } | null = null;

    let orchestrator: DockerOrchestrator | undefined;
    try {
      // Extract deployment options from plan metadata
      const deployOptions = (plan.metadata.deployOptions || {}) as DeployOptions;
      const repoRoot = process.cwd();
      const baseComposeFilePath = plan.metadata.composeFilePath as string;
      const isRemote = plan.metadata.remoteHost !== undefined;

      // ============================================================================
      // HOOK 1: PRE-DEPLOY (Sprint 15)
      // Executes BEFORE any deployment operations
      // Use case: Registry authentication, environment validation
      // For remote deployments: Runs on remote host (after syncing hooks directory)
      // For local deployments: Runs on local machine
      // ============================================================================
      if (isRemote) {
        // Remote deployment: Sync hooks directory first so remote hook can execute
        const hookPath = plan.context.deployment.hooks?.['pre-deploy'];
        if (hookPath) {
          const sshHost = (plan.metadata.remoteHost as string).replace('ssh://', '');
          const remoteDir = plan.metadata.remoteDir as string;

          await this.syncHooksDirToRemote(sshHost, remoteDir, repoRoot, deployOptions.dryRun === true);
        }

        // Remote deployment: Hook must run on remote host for Docker auth
        await this.hookExecutor.executeRemote(
          'pre-deploy',
          plan.context.deployment.hooks?.['pre-deploy'],
          {
            contextName: plan.context.name,
            deploymentType: plan.context.deployment.type,
            targetHost: plan.metadata.remoteHost as string | undefined,
            remoteDir: plan.metadata.remoteDir as string | undefined,
            services: [plan.service.name],
            repoRoot,
            verbose: deployOptions.verbose,
            dryRun: deployOptions.dryRun,
          }
        );
      } else {
        // Local deployment: Hook runs on local machine
        await this.hookExecutor.execute(
          'pre-deploy',
          plan.context.deployment.hooks?.['pre-deploy'],
          {
            contextName: plan.context.name,
            deploymentType: plan.context.deployment.type,
            targetHost: plan.metadata.remoteHost as string | undefined,
            remoteDir: plan.metadata.remoteDir as string | undefined,
            services: [plan.service.name],
            repoRoot,
            verbose: deployOptions.verbose,
          }
        );
      }

      // Sprint 49: FIX-004 - Single-service deploy must NOT include infrastructure
      //
      // CRITICAL FIX: Previously, single-service deploys included the full base compose file
      // which contains infrastructure services (NATS, Redis, PostgreSQL). This caused
      // infrastructure to restart on every single-service deploy, breaking the platform.
      //
      // NEW APPROACH: Create minimal compose file with ONLY:
      // 1. Network definition (external: true to connect to existing network)
      // 2. Service being deployed (from service-specific compose file)
      // 3. No infrastructure services
      //
      // Infrastructure is assumed to already be running (deployed via `brat bit deploy --all`)

      console.log(`[docker-compose-strategy] Sprint 49 FIX-004: Single-service deploy without infrastructure`);

      // Read base compose to extract network configuration
      const baseComposeContent = await fs.promises.readFile(baseComposeFilePath, 'utf-8');
      const baseCompose = yaml.load(baseComposeContent) as any;

      // Extract the network's key from the base compose (typically 'bitbrat-network')
      const networkName = Object.keys(baseCompose.networks || {})[0] || 'bitbrat-network';

      // Sprint 74 (BL-018, found on staging): the key and the Docker network name can differ. The staging
      // base file declares the key `bitbrat-network` with `name: bitbrat-staging-network`. An external
      // network is looked up by its Docker name, so the minimal file must carry the declared name;
      // with the key, compose answers "network bitbrat-network declared as external, but could not be found".
      const declaredNetworkName = baseCompose.networks?.[networkName]?.name;
      const externalNetworkName =
        typeof declaredNetworkName === 'string' && declaredNetworkName.trim() ? declaredNetworkName.trim() : networkName;

      console.log(
        `[docker-compose-strategy] Using external network: ${externalNetworkName}` +
          (externalNetworkName === networkName ? '' : ` (compose key: ${networkName})`)
      );

      // Sprint 49: Build minimal compose file for single-service deploy
      const serviceComposeFilePath = path.join(
        repoRoot,
        'infrastructure',
        'docker-compose',
        'services',
        `${plan.service.name}.compose.yaml`
      );

      let finalComposeYaml: string;
      const merger = new ComposeMerger();

      // Check if service-specific compose file exists
      if (fs.existsSync(serviceComposeFilePath)) {
        console.log(
          `[docker-compose-strategy] Loading service-specific compose file: ${serviceComposeFilePath}`
        );

        // Read service-specific file
        const serviceYaml = await fs.promises.readFile(serviceComposeFilePath, 'utf-8');
        const serviceCompose = yaml.load(serviceYaml) as any;

        // Sprint 65: Strip depends_on from service definitions for single-service deploys
        // Infrastructure services (postgres, nats, redis) are assumed to be running externally
        // and won't be in the minimal compose file. Remove depends_on to prevent Docker errors.
        const cleanedServices: any = {};
        for (const [serviceName, serviceConfig] of Object.entries(serviceCompose.services || {})) {
          const config = { ...(serviceConfig as any) };
          if (config.depends_on) {
            console.log(
              `[docker-compose-strategy] Sprint 65: Removing depends_on from ${serviceName} ` +
              `(infrastructure assumed running: ${Object.keys(config.depends_on).join(', ')})`
            );
            delete config.depends_on;
          }
          cleanedServices[serviceName] = config;
        }

        // Create minimal compose structure with ONLY the service (no infrastructure)
        const minimalCompose: any = {
          version: baseCompose.version || '3.8',
          services: cleanedServices,
          networks: {
            [networkName]: {
              external: true, // Connect to existing network (don't recreate)
              name: externalNetworkName,
            },
          },
        };

        // Include volumes from service-specific file if present
        if (serviceCompose.volumes) {
          minimalCompose.volumes = serviceCompose.volumes;
        }

        this.finalizeMinimalCompose(minimalCompose, baseCompose);

        // Convert to YAML
        finalComposeYaml = yaml.dump(minimalCompose, {
          indent: 2,
          lineWidth: 120,
          noRefs: true,
        });

        console.log(
          `[docker-compose-strategy] Created minimal compose with service '${plan.service.name}' ` +
            `(${Object.keys(serviceCompose.services || {}).length} service definition(s), ` +
            `network: ${externalNetworkName} external)`
        );
      } else {
        // Fallback: No service-specific file found, create minimal structure from base
        console.log(
          `[docker-compose-strategy] WARNING: No service-specific compose file found at ${serviceComposeFilePath}`
        );

        // Extract just this service from base compose
        const minimalCompose: any = {
          version: baseCompose.version || '3.8',
          services: {},
          networks: {
            [networkName]: {
              external: true,
              name: externalNetworkName,
            },
          },
        };

        // Try to find service in base compose
        if (baseCompose.services && baseCompose.services[plan.service.name]) {
          minimalCompose.services[plan.service.name] = baseCompose.services[plan.service.name];
          console.log(`[docker-compose-strategy] Extracted service '${plan.service.name}' from base compose`);
        } else {
          throw new Error(
            `Service '${plan.service.name}' not found in ${serviceComposeFilePath} or ${baseComposeFilePath}. ` +
              `Cannot deploy service without compose definition.`
          );
        }

        this.finalizeMinimalCompose(minimalCompose, baseCompose);

        finalComposeYaml = yaml.dump(minimalCompose, {
          indent: 2,
          lineWidth: 120,
          noRefs: true,
        });
      }

      // Track temp path for cleanup (will be created below)
      tempComposePath = path.join(repoRoot, `.docker-compose.${plan.service.name}.temp.yaml`);

      // Sprint 374/375: Process secure files
      const secureFiles = (plan.metadata.secureFiles || []) as SecureFile[];

      if (secureFiles.length > 0) {
        console.log(
          `[docker-compose-strategy] Processing ${secureFiles.length} secure file(s) for ${plan.service.name}`
        );

        let volumeMounts: string[];
        const secureFileEnvVars = ComposeMerger.extractEnvVars(secureFiles);

        if (!isRemote) {
          // Local deployment: Generate volume mounts with local paths
          volumeMounts = ComposeMerger.generateVolumeMounts(secureFiles, repoRoot);
        } else {
          // Remote deployment: Transfer files via scp first
          const remoteHost = plan.metadata.remoteHost as string;
          const remoteDir = plan.metadata.remoteDir as string;

          if (!remoteDir) {
            throw new Error(
              `Remote directory not configured in context '${plan.context.name}'. ` +
                `Set deployment.docker.remoteDir in architecture.yaml`
            );
          }

          // Transfer files to remote host
          const remotePaths = await this.transferSecureFilesToRemote(
            secureFiles,
            remoteHost,
            remoteDir,
            repoRoot,
            deployOptions.dryRun === true
          );

          // Generate volume mounts using remote paths
          volumeMounts = secureFiles.map((file) => {
            const remotePath = remotePaths.get(file.local)!;
            return `${remotePath}:${file.target}:ro`;
          });

          if (!deployOptions.dryRun) {
            console.log(
              `[docker-compose-strategy] Transferred ${secureFiles.length} secure file(s) to remote`
            );
          }
        }

        // Inject secureFiles into final compose YAML
        finalComposeYaml = merger.injectSecureFiles(
          finalComposeYaml,
          plan.service.name,
          volumeMounts,
          secureFileEnvVars
        );

        console.log(
          `[docker-compose-strategy] Injected ${volumeMounts.length} volume mount(s) and ` +
            `${Object.keys(secureFileEnvVars).length} environment variable(s)`
        );
      }

      // Sprint 49: Write minimal compose to TEMP file (don't overwrite base)
      // This prevents infrastructure from being included in the deployment
      await fs.promises.writeFile(tempComposePath, finalComposeYaml, 'utf-8');
      console.log(
        `[docker-compose-strategy] Sprint 49: Wrote minimal compose to temp file: ${tempComposePath}`
      );

      // Sprint 74 (BL-004): a remote compose runs on the remote host (`cd <remoteDir> && docker compose
      // -f <file>`), so it needs the file there. Before, the local temp path was handed over and the
      // remote compose could not find it. Same mechanism as the bulk path's merged file.
      let orchestratorComposeFile = tempComposePath;
      if (isRemote) {
        const remoteDir = plan.metadata.remoteDir as string;
        if (!remoteDir) {
          throw new Error(
            `Remote directory not configured in context '${plan.context.name}'. ` +
              `Set deployment.docker.remoteDir in architecture.yaml`
          );
        }
        const sshHost = (plan.metadata.remoteHost as string).replace('ssh://', '');
        const remotePath = `${remoteDir}/.docker-compose.${plan.service.name}.temp.yaml`;

        if (deployOptions.dryRun) {
          console.log(
            `[docker-compose-strategy] [dry-run] Would transfer ${tempComposePath} to ${sshHost}:${remotePath}`
          );
        } else {
          console.log(`[docker-compose-strategy] Transferring minimal compose file to ${sshHost}:${remotePath}...`);
          const scpResult = await execCmd('scp', [tempComposePath, `${sshHost}:${remotePath}`], { cwd: repoRoot });
          if (scpResult.code !== 0) {
            throw new Error(
              `Failed to transfer compose file to ${sshHost}:${remotePath}: ` +
                `${scpResult.stderr || scpResult.stdout || `scp exited with code ${scpResult.code}`}. ` +
                `No container on the remote host was changed.`
            );
          }
          remoteTempCompose = { sshHost, path: remotePath };
        }
        orchestratorComposeFile = remotePath;
      }

      // Map new deployment plan to DockerOrchestratorOptions
      const orchestratorOptions: DockerOrchestratorOptions = {
        repoRoot,
        context: plan.context.name,
        service: plan.service.name,
        composeFile: orchestratorComposeFile, // Sprint 49: temp file instead of base file (remote path on remote hosts)
        // Sprint 74 (BL-004): on a remote host the orchestrator cannot read the compose file to find what
        // to build, so the one service is named explicitly. Local deploys keep their previous commands.
        ...(isRemote && { servicesToStart: [plan.service.name] }),
        dryRun: deployOptions.dryRun || false,
        forceRecreate: deployOptions.forceRecreate || false,
        noCache: deployOptions.forceBuild || false,
        rebuildBase: deployOptions.rebuildBase || false, // Sprint 375: Force rebuild base image
        loki: deployOptions.loki || false, // Enable Loki + Promtail observability stack
        noDeps: deployOptions.noDeps || false, // Don't start linked services
      };

      // Create orchestrator and execute deployment
      orchestrator = new DockerOrchestrator(orchestratorOptions);

      // ============================================================================
      // HOOK 2: PRE-BUILD (Sprint 15)
      // Executes AFTER file sync (remote) or BEFORE build (local)
      // Use case: Build-time authentication, dependency checks
      // ============================================================================
      if (isRemote) {
        // Remote execution: Hook runs on remote host after sync
        await this.hookExecutor.executeRemote(
          'pre-build',
          plan.context.deployment.hooks?.['pre-build'],
          {
            contextName: plan.context.name,
            deploymentType: plan.context.deployment.type,
            targetHost: plan.metadata.remoteHost as string,
            remoteDir: plan.metadata.remoteDir as string,
            services: [plan.service.name],
            repoRoot: plan.metadata.remoteDir as string, // Remote repo root
            verbose: deployOptions.verbose,
            dryRun: deployOptions.dryRun,
          }
        );
      } else {
        // Local execution
        await this.hookExecutor.execute(
          'pre-build',
          plan.context.deployment.hooks?.['pre-build'],
          {
            contextName: plan.context.name,
            deploymentType: plan.context.deployment.type,
            services: [plan.service.name],
            repoRoot,
            verbose: deployOptions.verbose,
          }
        );
      }

      // Execute deployment (build + up)
      await orchestrator.up();

      // ============================================================================
      // HOOK 3: POST-BUILD (Sprint 15)
      // Executes AFTER build completes, BEFORE containers start
      // NOTE: Current orchestrator.up() combines build + up, so this runs after up
      // Use case: Image scanning, tagging, validation
      // ============================================================================
      if (isRemote) {
        await this.hookExecutor.executeRemote(
          'post-build',
          plan.context.deployment.hooks?.['post-build'],
          {
            contextName: plan.context.name,
            deploymentType: plan.context.deployment.type,
            targetHost: plan.metadata.remoteHost as string,
            remoteDir: plan.metadata.remoteDir as string,
            services: [plan.service.name],
            repoRoot: plan.metadata.remoteDir as string,
            verbose: deployOptions.verbose,
            dryRun: deployOptions.dryRun,
          }
        );
      } else {
        await this.hookExecutor.execute(
          'post-build',
          plan.context.deployment.hooks?.['post-build'],
          {
            contextName: plan.context.name,
            deploymentType: plan.context.deployment.type,
            services: [plan.service.name],
            repoRoot,
            verbose: deployOptions.verbose,
          }
        );
      }

      const durationMs = Date.now() - startTime;

      // ============================================================================
      // HOOK 4: POST-DEPLOY (Sprint 15)
      // Executes AFTER containers start
      // Use case: Health checks, smoke tests, notifications
      // NOTE: Hook failures do NOT abort deployment (containers already running)
      // ============================================================================
      try {
        if (isRemote) {
          await this.hookExecutor.executeRemote(
            'post-deploy',
            plan.context.deployment.hooks?.['post-deploy'],
            {
              contextName: plan.context.name,
              deploymentType: plan.context.deployment.type,
              targetHost: plan.metadata.remoteHost as string,
              remoteDir: plan.metadata.remoteDir as string,
              services: [plan.service.name],
              repoRoot: plan.metadata.remoteDir as string,
              verbose: deployOptions.verbose,
              dryRun: deployOptions.dryRun,
            }
          );
        } else {
          await this.hookExecutor.execute(
            'post-deploy',
            plan.context.deployment.hooks?.['post-deploy'],
            {
              contextName: plan.context.name,
              deploymentType: plan.context.deployment.type,
              services: [plan.service.name],
              repoRoot,
              verbose: deployOptions.verbose,
            }
          );
        }
      } catch (hookError: any) {
        // Post-deploy hook failures do NOT abort deployment
        // (containers already started, rollback would be more disruptive)
        console.error(
          `[docker-compose-strategy] Post-deploy hook failed: ${hookError.message}\n` +
            `Deployment succeeded but post-deploy validation failed.`
        );
      }

      return {
        status: 'success',
        service: plan.service.name,
        durationMs,
        metadata: {
          containerId: `bitbrat-${plan.context.name}-${plan.service.name}`, // Docker Compose container naming
          warnings: orchestrator.warnings,
        },
      };
    } catch (error: any) {
      // Deployment failed
      const durationMs = Date.now() - startTime;

      return {
        status: 'failed',
        service: plan.service.name,
        durationMs,
        error: error.message || String(error),
        metadata: { warnings: orchestrator?.warnings },
      };
    } finally {
      // Sprint 49: ALWAYS delete temp compose file (success, failure, or early error)
      // This finally block ensures cleanup even if errors occur during:
      // - File reading/merging
      // - SecureFiles processing
      // - File writing
      // - Orchestrator execution
      if (remoteTempCompose !== null) {
        const { sshHost, path: remotePath } = remoteTempCompose as { sshHost: string; path: string };
        try {
          const rmResult = await execCmd('ssh', [sshHost, `rm -f "${remotePath}"`], { cwd: process.cwd() });
          if (rmResult.code === 0) {
            console.log(`[docker-compose-strategy] Cleaned up remote temp compose file: ${sshHost}:${remotePath}`);
          } else {
            console.warn(`[docker-compose-strategy] Warning: could not delete ${sshHost}:${remotePath}`);
          }
        } catch (cleanupError: any) {
          console.warn(
            `[docker-compose-strategy] Warning: could not delete ${sshHost}:${remotePath}: ${cleanupError?.message || cleanupError}`
          );
        }
      }
      if (tempComposePath !== null) {
        try {
          await fs.promises.unlink(tempComposePath);
          console.log(`[docker-compose-strategy] Cleaned up temp compose file: ${tempComposePath}`);
        } catch (cleanupError: any) {
          // Log cleanup failure but don't throw (avoid masking original error)
          // Temp files in repo root are git-ignored, so orphaned files are not critical
          console.warn(
            `[docker-compose-strategy] Warning: Failed to delete temp compose file: ${tempComposePath}`,
            cleanupError
          );
        }
      }
    }
  }

  /**
   * Copy .brat/hooks to the remote host so that a remote pre-deploy hook can run there.
   *
   * Sprint 74 (BL-006): with dryRun nothing is created or copied; the transfer is printed.
   */
  private async syncHooksDirToRemote(
    sshHost: string,
    remoteDir: string,
    repoRoot: string,
    dryRun: boolean
  ): Promise<void> {
    const hooksDir = path.join(repoRoot, '.brat/hooks');
    const remoteHooksDir = path.join(remoteDir, '.brat/hooks');

    if (dryRun) {
      console.log(
        `[docker-compose-strategy] [dry-run] Would sync ${hooksDir}/ to ${sshHost}:${remoteHooksDir}/ ` +
          `(rsync --delete)`
      );
      return;
    }

    console.log(`[docker-compose-strategy] Syncing hooks directory to remote for pre-deploy hook...`);

    // Create remote directory structure
    await execCmd('ssh', [sshHost, `mkdir -p ${remoteHooksDir}`], { cwd: repoRoot });

    // Sync hooks directory using rsync
    const rsyncResult = await execCmd(
      'rsync',
      ['-az', '--delete', `${hooksDir}/`, `${sshHost}:${remoteHooksDir}/`],
      { cwd: repoRoot }
    );

    if (rsyncResult.code !== 0) {
      throw new Error(
        `Failed to sync hooks directory to remote: ${rsyncResult.stderr || rsyncResult.stdout}`
      );
    }

    console.log(`[docker-compose-strategy] ✓ Hooks directory synced successfully`);
  }

  /**
   * Generate volume mount strings for secure files (local deployment).
   *
   * Sprint 374: SF-010
   *
   * @param secureFiles - Secure files to mount
   * @param repoRoot - Repository root directory
   * @returns Array of volume mount strings
   */
  private generateVolumeMounts(secureFiles: SecureFile[], repoRoot: string): string[] {
    return secureFiles.map((file) => {
      const absoluteLocal = path.resolve(repoRoot, file.local);
      // Format: <host-path>:<container-path>:ro (read-only)
      return `${absoluteLocal}:${file.target}:ro`;
    });
  }

  /**
   * Transfer secure files to remote Docker host via scp.
   *
   * Sprint 374: SF-012
   *
   * @param secureFiles - Secure files to transfer
   * @param remoteHost - SSH host (format: ssh://user@host or ssh://user@host:port)
   * @param remoteDir - Remote directory (e.g., /opt/BitBratPlatform)
   * @param repoRoot - Local repository root
   * @param dryRun - Sprint 74 (BL-006): when true, nothing is transferred; the paths a real
   *   run would use are printed (never file contents) and returned
   * @returns Remote paths for transferred files
   */
  private async transferSecureFilesToRemote(
    secureFiles: SecureFile[],
    remoteHost: string,
    remoteDir: string,
    repoRoot: string,
    dryRun: boolean = false
  ): Promise<Map<string, string>> {
    const { execSync } = require('child_process');
    const remotePaths = new Map<string, string>();

    // Parse SSH host (ssh://user@host:port)
    const sshMatch = remoteHost.match(/^ssh:\/\/([^@]+)@([^:]+)(?::(\d+))?$/);
    if (!sshMatch) {
      throw new Error(
        `Invalid SSH host format: ${remoteHost}. ` +
          `Expected: ssh://user@host or ssh://user@host:port`
      );
    }

    const [, user, host, portStr] = sshMatch;
    const port = portStr ? parseInt(portStr, 10) : 22;
    const sshTarget = `${user}@${host}`;

    // Create remote .secure directory
    const remoteSecureDir = `${remoteDir}/.secure`;

    if (dryRun) {
      for (const file of secureFiles) {
        const remotePath = `${remoteSecureDir}/${path.basename(file.local)}`;
        console.log(
          `[docker-compose-strategy] [dry-run] Would transfer secure file ${file.local} to ` +
            `${sshTarget}:${remotePath} (${file.permissions || '0400'})`
        );
        remotePaths.set(file.local, remotePath);
      }
      return remotePaths;
    }

    console.log(`[docker-compose-strategy] Transferring ${secureFiles.length} file(s) to ${sshTarget}...`);
    const mkdirCmd = `ssh -p ${port} ${sshTarget} "mkdir -p ${remoteSecureDir}"`;

    try {
      execSync(mkdirCmd, { stdio: 'pipe' });
    } catch (error: any) {
      throw new Error(
        `Failed to create remote directory ${remoteSecureDir}: ${error.message}`
      );
    }

    // Transfer each file
    for (const file of secureFiles) {
      const localPath = path.resolve(repoRoot, file.local);
      const remoteFileName = path.basename(file.local);
      const remotePath = `${remoteSecureDir}/${remoteFileName}`;

      // Transfer file with scp (with retry logic)
      let lastError: Error | null = null;
      const maxAttempts = 3;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const scpCmd = `scp -P ${port} "${localPath}" ${sshTarget}:${remotePath}`;
          execSync(scpCmd, { stdio: 'pipe' });

          // Set permissions (default to 0400 if not specified)
          const perms = file.permissions || '0400';
          const chmodCmd = `ssh -p ${port} ${sshTarget} "chmod ${perms} ${remotePath}"`;
          execSync(chmodCmd, { stdio: 'pipe' });

          console.log(`[docker-compose-strategy] ✓ Transferred ${file.local} → ${remotePath} (${perms})`);

          remotePaths.set(file.local, remotePath);
          lastError = null;
          break; // Success, exit retry loop
        } catch (error: any) {
          lastError = error;

          if (attempt < maxAttempts) {
            const backoffMs = Math.pow(2, attempt) * 1000; // Exponential backoff
            console.warn(
              `[docker-compose-strategy] Transfer failed (attempt ${attempt}/${maxAttempts}), ` +
                `retrying in ${backoffMs}ms...`
            );
            await new Promise((resolve) => setTimeout(resolve, backoffMs));
          }
        }
      }

      if (lastError) {
        throw new Error(
          `Failed to transfer ${file.local} after ${maxAttempts} attempts: ${lastError.message}`
        );
      }
    }

    return remotePaths;
  }

  /**
   * Inject volume mounts and environment variables into compose YAML.
   *
   * Sprint 374: SF-011
   *
   * @param composeFilePath - Path to compose file
   * @param serviceName - Service name
   * @param volumeMounts - Volume mount strings
   * @param envVars - Environment variables to add
   * @returns Modified compose file content (YAML string)
   */
  private async injectSecureFileConfig(
    composeFilePath: string,
    serviceName: string,
    volumeMounts: string[],
    envVars: Record<string, string>
  ): Promise<string> {
    const yaml = require('js-yaml');

    // Read existing compose file
    const composeContent = await fs.promises.readFile(composeFilePath, 'utf-8');
    const composeConfig = yaml.load(composeContent);

    // Ensure services object exists
    if (!composeConfig.services) {
      composeConfig.services = {};
    }

    // Ensure service exists in compose file
    if (!composeConfig.services[serviceName]) {
      composeConfig.services[serviceName] = {};
    }

    const serviceConfig = composeConfig.services[serviceName];

    // Inject volume mounts
    if (volumeMounts.length > 0) {
      if (!serviceConfig.volumes) {
        serviceConfig.volumes = [];
      }
      // Add new volume mounts (dedupe if already present)
      for (const mount of volumeMounts) {
        if (!serviceConfig.volumes.includes(mount)) {
          serviceConfig.volumes.push(mount);
        }
      }
    }

    // Inject environment variables
    if (Object.keys(envVars).length > 0) {
      if (!serviceConfig.environment) {
        serviceConfig.environment = {};
      }
      // Merge environment variables
      Object.assign(serviceConfig.environment, envVars);
    }

    // Return modified YAML
    return yaml.dump(composeConfig, {
      indent: 2,
      lineWidth: 120,
      noRefs: true,
    });
  }

  /**
   * Get Dockerfile path for service.
   *
   * Checks for service-specific Dockerfile, falls back to standard Dockerfile.service.
   *
   * @param service - Service
   * @returns Dockerfile path
   */
  private getDockerfilePath(service: ServiceWithName): string {
    const repoRoot = process.cwd();

    // Check for service-specific Dockerfile
    const serviceDockerfile = path.join(repoRoot, `Dockerfile.${service.name}`);
    if (fs.existsSync(serviceDockerfile)) {
      return serviceDockerfile;
    }

    // Fall back to standard Dockerfile.service
    return path.join(repoRoot, 'Dockerfile.service');
  }

  /**
   * Get docker-compose file path for service.
   *
   * Looks for context-specific compose file or per-service compose file.
   *
   * @param context - Execution context
   * @param service - Service
   * @returns Compose file path
   */
  /**
   * Deploy all services at once using a single docker compose up.
   * This avoids port conflicts and container recreation issues that occur
   * when deploying services sequentially.
   *
   * Sprint 378: Enhanced to process service-specific compose files and secureFiles
   * identically to single-service deployments.
   *
   * @param services - All services to deploy
   * @param context - Resolved execution context
   * @param options - Deployment options
   * @returns Array of deployment results
   */
  async deployAll(
    services: ServiceWithName[],
    context: ResolvedContext,
    options: DeployOptions
  ): Promise<DeploymentResult[]> {
    const startTime = Date.now();
    const repoRoot = process.cwd();

    console.log(`[docker-compose-strategy] Bulk deployment of ${services.length} services`);

    // Temporary merged compose file path
    const tempMergedPath = path.join(repoRoot, '.docker-compose.merged.yaml');

    // Sprint 15: Determine if this is a remote deployment
    const isRemote = context.deployment?.docker?.host?.startsWith('ssh://') || false;
    const serviceNames = services.map((s) => s.name);
    let orchestrator: DockerOrchestrator | undefined;

    try {
      // ============================================================================
      // HOOK 1: PRE-DEPLOY (Sprint 15)
      // Executes BEFORE any deployment operations
      // Use case: Registry authentication, environment validation
      // For remote deployments: Must run on remote host for Docker auth
      // For local deployments: Runs on local machine
      // ============================================================================
      if (isRemote) {
        // Remote deployment: Sync hooks directory first so remote hook can execute
        const hookPath = context.deployment.hooks?.['pre-deploy'];
        if (hookPath) {
          const sshHost = context.deployment!.docker!.host!.replace('ssh://', '');
          const remoteDir = context.deployment!.docker!.remoteDir || '/opt/BitBratPlatform';

          await this.syncHooksDirToRemote(sshHost, remoteDir, repoRoot, options.dryRun === true);
        }

        // Remote deployment: Hook must run on remote host for Docker auth
        await this.hookExecutor.executeRemote(
          'pre-deploy',
          context.deployment.hooks?.['pre-deploy'],
          {
            contextName: context.name,
            deploymentType: context.deployment.type,
            targetHost: context.deployment?.docker?.host,
            remoteDir: context.deployment?.docker?.remoteDir,
            services: serviceNames,
            repoRoot,
            verbose: options.verbose,
            dryRun: options.dryRun,
          }
        );
      } else {
        // Local deployment: Hook runs on local machine
        await this.hookExecutor.execute(
          'pre-deploy',
          context.deployment.hooks?.['pre-deploy'],
          {
            contextName: context.name,
            deploymentType: context.deployment.type,
            targetHost: context.deployment?.docker?.host,
            remoteDir: context.deployment?.docker?.remoteDir,
            services: serviceNames,
            repoRoot,
            verbose: options.verbose,
          }
        );
      }

      // ============================================================================
      // STAGE 1: Read base compose file
      // ============================================================================
      // For bulk deployments, use context-specific base file to preserve network aliases
      // Sprint 27: CRITICAL FIX - Must use context-specific compose file (not docker-compose.local.yaml)
      // because different contexts have different network configurations:
      //   - local: bitbrat-network (literal)
      //   - staging: bitbrat-network → bitbrat-staging-network (alias)
      //   - production: bitbrat-network → bitbrat-production-network (alias)
      //
      // The context-specific base contains:
      // - Infrastructure services (nats, postgres, redis)
      // - Network definitions (with context-specific aliases)
      // - Volume definitions
      // - bitbrat-base build-only service
      //
      // All application services (auth, tool-gateway, llm-bot, etc.) are added
      // from service-specific compose files to avoid dependency conflicts.
      const baseComposePath = path.join(
        repoRoot,
        'infrastructure/docker-compose',
        `docker-compose.${context.name}.yaml`
      );
      let baseYaml = await fs.promises.readFile(baseComposePath, 'utf-8');

      console.log(`[docker-compose-strategy] Base compose file: ${baseComposePath}`);

      // Filter out infrastructure services that aren't needed for this deployment
      // This prevents errors from required variables in unused services (e.g., firebase-emulator)
      const baseCompose = yaml.load(baseYaml) as any;

      // Remove firebase-emulator if using PostgreSQL (not Firestore)
      const persistenceDriver = context.runtime?.persistence?.driver || 'postgres';
      if (persistenceDriver !== 'firestore' && baseCompose.services['firebase-emulator']) {
        delete baseCompose.services['firebase-emulator'];
        console.log(
          `[docker-compose-strategy] Filtered out firebase-emulator (persistence driver: ${persistenceDriver})`
        );
      }

      // Sprint 378: Fix build context paths for services in base file
      // Context-specific compose files use context: ../.. (from infrastructure/docker-compose/ to repo root)
      // but merged file is at repo root, so context should be . (repo root itself)
      for (const [serviceName, serviceConfig] of Object.entries(baseCompose.services)) {
        const service = serviceConfig as any;
        if (service.build && typeof service.build === 'object') {
          const buildConfig = service.build as any;
          if (buildConfig.context === '../..') {
            buildConfig.context = '.';
            console.log(
              `[docker-compose-strategy] Fixed build context for ${serviceName}: ../.. → .`
            );
          } else if (buildConfig.context === '../../..') {
            buildConfig.context = '..';
            console.log(
              `[docker-compose-strategy] Fixed build context for ${serviceName}: ../../.. → ..`
            );
          }
        }
      }

      // Sprint 378: Fix network declarations - change external: true to external: false
      // so Docker Compose will create the network if it doesn't exist on the remote host
      if (baseCompose.networks && typeof baseCompose.networks === 'object') {
        for (const [networkName, networkConfig] of Object.entries(baseCompose.networks)) {
          const network = networkConfig as any;
          if (network && network.external === true) {
            network.external = false;
            console.log(
              `[docker-compose-strategy] Changed network ${networkName} from external: true → external: false`
            );
          }
        }
      }

      // Convert back to YAML
      baseYaml = yaml.dump(baseCompose, {
        indent: 2,
        lineWidth: 120,
        noRefs: true,
      });

      // ============================================================================
      // STAGE 2: Collect service-specific compose files
      // ============================================================================
      interface ServiceComposeFile {
        service: string;
        path: string;
        yaml: string;
      }

      const serviceFiles: ServiceComposeFile[] = [];
      const collectionErrors: Array<{ service: string; error: string }> = [];

      for (const service of services) {
        const serviceComposePath = path.join(
          repoRoot,
          'infrastructure/docker-compose/services',
          `${service.name}.compose.yaml`
        );

        if (fs.existsSync(serviceComposePath)) {
          try {
            const yaml = await fs.promises.readFile(serviceComposePath, 'utf-8');
            serviceFiles.push({
              service: service.name,
              path: serviceComposePath,
              yaml,
            });

            console.log(
              `[docker-compose-strategy] Found service-specific compose file for ${service.name}`
            );
          } catch (error: any) {
            collectionErrors.push({
              service: service.name,
              error: `Failed to read service-specific compose file: ${error.message}`,
            });

            console.error(
              `[docker-compose-strategy] Failed to read ${serviceComposePath}: ${error.message}`
            );
          }
        } else {
          console.log(
            `[docker-compose-strategy] No service-specific compose file for ${service.name}`
          );
        }
      }

      console.log(
        `[docker-compose-strategy] Found ${serviceFiles.length} service-specific compose file(s) ` +
          `out of ${services.length} service(s)`
      );

      // Fail if any file read errors occurred
      if (collectionErrors.length > 0) {
        const errorSummary = collectionErrors.map((e) => `  - ${e.service}: ${e.error}`).join('\n');
        throw new Error(
          `Failed to read ${collectionErrors.length} service-specific compose file(s):\n` +
            `${errorSummary}\n\n` +
            `Fix the file permissions or paths and try again.`
        );
      }

      // ============================================================================
      // STAGE 2.5: Merge observability stack if --loki flag is set
      // Sprint 46: Include Loki + Promtail observability stack in bulk deployments
      //
      // NOTE: Unlike service-specific compose files which contain a SINGLE service,
      // the observability compose file contains MULTIPLE services (loki + promtail)
      // plus volumes and networks. We merge it directly into baseYaml here rather
      // than adding it to serviceFiles array (which is for single-service merges).
      // ============================================================================
      if (options.loki) {
        const observabilityPath = path.join(
          repoRoot,
          'infrastructure/docker-compose/observability/docker-compose.observability.yaml'
        );

        console.log(`[docker-compose-strategy] --loki flag enabled, merging observability stack...`);

        if (fs.existsSync(observabilityPath)) {
          try {
            const observabilityYaml = await fs.promises.readFile(observabilityPath, 'utf-8');
            const observabilityCompose = yaml.load(observabilityYaml) as any;

            // Fix volume mount paths to be relative to repo root (merged file location)
            // Docker Compose requires bind mounts to start with ./ or / to distinguish from named volumes
            if (observabilityCompose.services?.loki?.volumes) {
              observabilityCompose.services.loki.volumes = observabilityCompose.services.loki.volumes.map((vol: string) => {
                if (typeof vol === 'string' && vol.includes('loki-config.yaml')) {
                  return vol.replace('./loki-config.yaml', './infrastructure/docker-compose/observability/loki-config.yaml');
                }
                return vol;
              });
            }

            if (observabilityCompose.services?.promtail?.volumes) {
              observabilityCompose.services.promtail.volumes = observabilityCompose.services.promtail.volumes.map((vol: string) => {
                if (typeof vol === 'string' && vol.includes('promtail-config.yaml')) {
                  return vol.replace('./promtail-config.yaml', './infrastructure/docker-compose/observability/promtail-config.yaml');
                }
                return vol;
              });
            }

            // Merge observability compose into base compose
            const baseComposeParsed = yaml.load(baseYaml) as any;

            // Merge services
            if (observabilityCompose.services) {
              baseComposeParsed.services = baseComposeParsed.services || {};
              for (const [serviceName, serviceConfig] of Object.entries(observabilityCompose.services)) {
                baseComposeParsed.services[serviceName] = serviceConfig;
              }
            }

            // Merge volumes
            if (observabilityCompose.volumes) {
              baseComposeParsed.volumes = baseComposeParsed.volumes || {};
              for (const [volumeName, volumeConfig] of Object.entries(observabilityCompose.volumes)) {
                baseComposeParsed.volumes[volumeName] = volumeConfig;
              }
            }

            // Networks are already defined in base file, no need to merge
            // (observability file uses same bitbrat-network)

            // Convert back to YAML
            baseYaml = yaml.dump(baseComposeParsed, {
              indent: 2,
              lineWidth: 120,
              noRefs: true,
            });

            console.log(`[docker-compose-strategy] ✓ Observability stack merged (loki, promtail, 2 volumes)`);
          } catch (error: any) {
            console.error(`[docker-compose-strategy] WARNING: Failed to merge observability file: ${error.message}`);
            console.error(`[docker-compose-strategy] Continuing without observability stack`);
          }
        } else {
          console.error(`[docker-compose-strategy] WARNING: Observability file not found at ${observabilityPath}`);
          console.error(`[docker-compose-strategy] Continuing without observability stack`);
        }
      }

      // ============================================================================
      // STAGE 3: Iteratively merge service-specific files
      // ============================================================================
      let mergedYaml = baseYaml;
      const merger = new ComposeMerger();
      const mergeErrors: Array<{ service: string; error: string }> = [];
      const mergeStats: Array<{ service: string; stats: any }> = [];

      for (const serviceFile of serviceFiles) {
        try {
          const mergeResult = merger.merge(mergedYaml, serviceFile.yaml, {
            serviceName: serviceFile.service,
            validationMode: 'lenient', // Don't fail if service missing in override
          });

          mergedYaml = mergeResult.yaml;
          mergeStats.push({
            service: serviceFile.service,
            stats: mergeResult.stats,
          });

          console.log(
            `[docker-compose-strategy] Merged ${serviceFile.service}: ` +
              `+${mergeResult.stats.volumesAdded} volumes, ` +
              `+${mergeResult.stats.environmentAdded} env vars, ` +
              `+${mergeResult.stats.dependenciesAdded} dependencies`
          );
        } catch (error: any) {
          mergeErrors.push({
            service: serviceFile.service,
            error: error.message || String(error),
          });

          console.error(
            `[docker-compose-strategy] Failed to merge ${serviceFile.service}: ${error.message}`
          );
        }
      }

      // Fail if any merges failed
      if (mergeErrors.length > 0) {
        const errorSummary = mergeErrors.map((e) => `  - ${e.service}: ${e.error}`).join('\n');
        throw new Error(
          `Failed to merge ${mergeErrors.length}/${serviceFiles.length} service-specific compose file(s):\n` +
            `${errorSummary}\n\n` +
            `Fix the invalid compose files and try again.`
        );
      }

      // Log total merge statistics
      if (mergeStats.length > 0) {
        const totalStats = mergeStats.reduce(
          (acc, { stats }) => ({
            volumesAdded: acc.volumesAdded + stats.volumesAdded,
            environmentAdded: acc.environmentAdded + stats.environmentAdded,
            dependenciesAdded: acc.dependenciesAdded + stats.dependenciesAdded,
          }),
          { volumesAdded: 0, environmentAdded: 0, dependenciesAdded: 0 }
        );

        console.log(
          `[docker-compose-strategy] Total merge stats: ` +
            `+${totalStats.volumesAdded} volumes, ` +
            `+${totalStats.environmentAdded} env vars, ` +
            `+${totalStats.dependenciesAdded} dependencies`
        );
      }

      // ============================================================================
      // STAGE 4: Collect and validate secureFiles for all services
      // ============================================================================
      const allSecureFiles = new Map<string, SecureFile[]>();
      const secureFilesErrors: Array<{ service: string; error: string }> = [];
      const validator = new SecureFilesValidator(repoRoot);

      for (const service of services) {
        if (service.secureFiles && service.secureFiles.length > 0) {
          try {
            // Filter secureFiles by current execution context
            // Only include files where:
            // 1. file.context is undefined (applies to all contexts), OR
            // 2. file.context matches current context name
            const contextFilteredFiles = service.secureFiles.filter((file: SecureFile) => {
              return !file.context || file.context === context.name;
            });

            // Skip if no files match the current context
            if (contextFilteredFiles.length === 0) {
              console.log(
                `[docker-compose-strategy] No secureFiles match context '${context.name}' for ${service.name}`
              );
              continue;
            }

            // Validate context-filtered secureFiles
            await validator.validate(contextFilteredFiles, context.name);

            allSecureFiles.set(service.name, contextFilteredFiles);

            console.log(
              `[docker-compose-strategy] Collected ${contextFilteredFiles.length} secureFile(s) ` +
                `for ${service.name} (context: ${context.name})`
            );
          } catch (error: any) {
            secureFilesErrors.push({
              service: service.name,
              error: error.message || String(error),
            });

            console.error(
              `[docker-compose-strategy] SecureFiles validation failed for ${service.name}: ` +
                `${error.message}`
            );
          }
        }
      }

      // Fail if any secureFiles validation failed
      if (secureFilesErrors.length > 0) {
        const errorSummary = secureFilesErrors
          .map((e) => `  - ${e.service}: ${e.error}`)
          .join('\n');
        throw new Error(
          `SecureFiles validation failed for ${secureFilesErrors.length} service(s):\n` +
            `${errorSummary}\n\n` +
            `Fix the secureFiles declarations and try again.`
        );
      }

      console.log(
        `[docker-compose-strategy] Collected secureFiles for ${allSecureFiles.size} service(s)`
      );

      // ============================================================================
      // STAGE 5: Process secureFiles for all services
      // ============================================================================
      for (const [serviceName, secureFiles] of allSecureFiles) {
        let volumeMounts: string[];
        const secureFileEnvVars = ComposeMerger.extractEnvVars(secureFiles);

        if (!isRemote) {
          // Local deployment: Generate volume mounts with local paths
          volumeMounts = ComposeMerger.generateVolumeMounts(secureFiles, repoRoot);

          console.log(
            `[docker-compose-strategy] Generated ${volumeMounts.length} local volume mount(s) ` +
              `for ${serviceName}`
          );
        } else {
          // Remote deployment: Transfer files via SCP
          const remoteHost = context.deployment!.docker!.host!;
          const remoteDir = context.deployment!.docker!.remoteDir;

          if (!remoteDir) {
            throw new Error(
              `Remote directory not configured in context '${context.name}'. ` +
                `Set deployment.docker.remoteDir in architecture.yaml`
            );
          }

          const remotePaths = await this.transferSecureFilesToRemote(
            secureFiles,
            remoteHost,
            remoteDir,
            repoRoot,
            options.dryRun === true
          );

          // Generate volume mounts using remote paths
          volumeMounts = secureFiles.map((file) => {
            const remotePath = remotePaths.get(file.local)!;
            return `${remotePath}:${file.target}:ro`;
          });

          if (!options.dryRun) {
            console.log(
              `[docker-compose-strategy] Transferred and mounted ${volumeMounts.length} remote file(s) ` +
                `for ${serviceName}`
            );
          }
        }

        // Inject into merged YAML
        mergedYaml = merger.injectSecureFiles(
          mergedYaml,
          serviceName,
          volumeMounts,
          secureFileEnvVars
        );

        console.log(
          `[docker-compose-strategy] Injected ${volumeMounts.length} volume mount(s) and ` +
            `${Object.keys(secureFileEnvVars).length} env var(s) for ${serviceName}`
        );
      }

      // ============================================================================
      // STAGE 6: Inject image tags for buildable services
      // ============================================================================

      // Sprint 378: Services with build: sections need explicit image: tags
      // to prevent Docker from trying to pull them from a registry.
      // We inject image tags following Docker Compose naming convention:
      // ${COMPOSE_PROJECT_NAME}-${service_name}:${BITBRAT_VERSION:-latest}
      const finalCompose = yaml.load(mergedYaml) as any;
      const composeProjectName = `bitbrat-${context.name}`;

      let imageTagsInjected = 0;
      if (finalCompose?.services && typeof finalCompose.services === 'object') {
        for (const [serviceName, serviceConfig] of Object.entries(finalCompose.services)) {
          const service = serviceConfig as any;
          // If service has build section but no image tag, inject one
          if (service && typeof service === 'object' && service.build && !service.image) {
            service.image = `${composeProjectName}-${serviceName}:\${BITBRAT_VERSION:-latest}`;
            imageTagsInjected++;
            console.log(
              `[docker-compose-strategy] Injected image tag for ${serviceName}: ${service.image}`
            );
          }
        }
      }

      if (imageTagsInjected > 0) {
        mergedYaml = yaml.dump(finalCompose, {
          indent: 2,
          lineWidth: 120,
          noRefs: true,
        });
        console.log(
          `[docker-compose-strategy] Injected ${imageTagsInjected} image tag(s) for buildable services`
        );
      }

      // ============================================================================
      // STAGE 7: Write temporary merged compose file
      // ============================================================================
      await fs.promises.writeFile(tempMergedPath, mergedYaml, 'utf-8');

      const fileSizeKb = (mergedYaml.length / 1024).toFixed(2);
      console.log(
        `[docker-compose-strategy] Wrote temporary merged compose file: ${tempMergedPath} ` +
          `(${fileSizeKb} KB)`
      );

      // For remote deployments, transfer the merged compose file to the remote machine
      // The orchestrator's syncRemoteFiles() doesn't include .docker-compose.merged.yaml
      // in its file list, so we must transfer it manually before calling orchestrator.up()
      if (isRemote) {
        const remoteDir = context.deployment!.docker!.remoteDir || '/opt/BitBratPlatform';
        const sshHost = context.deployment!.docker!.host!.replace('ssh://', '');
        const remotePath = `${remoteDir}/.docker-compose.merged.yaml`;

        if (options.dryRun) {
          // Sprint 74 (BL-006): a dry run transfers nothing.
          console.log(
            `[docker-compose-strategy] [dry-run] Would transfer ${tempMergedPath} to ${sshHost}:${remotePath}`
          );
        } else {
          console.log(
            `[docker-compose-strategy] Transferring merged compose file to ${sshHost}:${remotePath}...`
          );

          // Transfer file using SCP
          const scpResult = await execCmd('scp', [tempMergedPath, `${sshHost}:${remotePath}`], {
            cwd: repoRoot,
          });

          if (scpResult.code !== 0) {
            throw new Error(
              `Failed to transfer merged compose file to remote: ${scpResult.stderr || scpResult.stdout}`
            );
          }

          console.log(`[docker-compose-strategy] ✓ Merged compose file transferred successfully`);
        }
      }

      // ============================================================================
      // STAGE 8: Extract services to start from merged compose file
      // ============================================================================

      // Sprint 17 Fix: Include ALL services in the merged compose file, not just those
      // with build sections. Services with pre-built images (e.g., obs-mcp) also need
      // to be started by docker compose up.
      //
      // Previous behavior (Sprint 378): Only included services with build: sections
      // or infrastructure services, which excluded image-only services like obs-mcp.
      //
      // Docker Compose handles the distinction between:
      // - Services with build: sections (needs docker build + docker compose up)
      // - Services with image: only (needs docker pull + docker compose up)
      const mergedCompose = yaml.load(mergedYaml) as any;
      const servicesToStart: string[] = [];

      if (mergedCompose?.services && typeof mergedCompose.services === 'object') {
        for (const [serviceName, serviceConfig] of Object.entries(mergedCompose.services)) {
          const service = serviceConfig as any;
          // Include ALL services present in merged compose file
          // This includes:
          // - Services with build: sections (locally built)
          // - Services with image: only (pre-built, pulled from registry)
          // - Infrastructure services (postgres, nats, redis, etc.)
          if (service && typeof service === 'object') {
            servicesToStart.push(serviceName);
          }
        }
      }

      console.log(
        `[docker-compose-strategy] Extracted ${servicesToStart.length} service(s) to start: ` +
          servicesToStart.join(', ')
      );

      // ============================================================================
      // STAGE 9: Execute orchestrator with merged compose file
      // ============================================================================

      // For remote deployments, use the remote path (file has been transferred above)
      // For local deployments, use the local path
      let composeFilePath = tempMergedPath;
      if (isRemote) {
        const remoteDir = context.deployment!.docker!.remoteDir || '/opt/BitBratPlatform';
        composeFilePath = `${remoteDir}/.docker-compose.merged.yaml`;
      }

      // Sprint 379: Extract service names for PortManager integration
      // (Already extracted at top of method for hook execution - Sprint 15)

      console.log(
        `[docker-compose-strategy] Services for port resolution: ${serviceNames.join(', ')}`
      );

      const orchestratorOptions: DockerOrchestratorOptions = {
        repoRoot,
        context: context.name,
        service: undefined, // Deploy all services
        composeFile: composeFilePath, // Use merged compose file (local or remote path)
        servicesToStart: servicesToStart, // Sprint 17 Fix: All services (build + image-only)
        allServiceNames: serviceNames, // Sprint 379: Enable PortManager for bulk deployments
        dryRun: options.dryRun || false,
        forceRecreate: options.forceRecreate || false,
        noCache: options.forceBuild || false,
        rebuildBase: options.rebuildBase || false,
        loki: options.loki || false,
        noDeps: options.noDeps || false,
      };

      console.log(
        `[docker-compose-strategy] Orchestrator options: composeFile=${composeFilePath}, allServiceNames=${serviceNames.length} services`
      );

      orchestrator = new DockerOrchestrator(orchestratorOptions);

      // ============================================================================
      // HOOK 2: PRE-BUILD (Sprint 15)
      // Executes BEFORE docker compose up (local or remote, bulk deployment)
      // Use case: Pre-build preparation, image registry authentication
      // ============================================================================
      if (isRemote) {
        await this.hookExecutor.executeRemote(
          'pre-build',
          context.deployment.hooks?.['pre-build'],
          {
            contextName: context.name,
            deploymentType: context.deployment.type,
            targetHost: context.deployment?.docker?.host,
            remoteDir: context.deployment?.docker?.remoteDir,
            services: serviceNames,
            repoRoot,
            verbose: options.verbose,
            dryRun: options.dryRun,
          }
        );
      } else {
        await this.hookExecutor.execute(
          'pre-build',
          context.deployment.hooks?.['pre-build'],
          {
            contextName: context.name,
            deploymentType: context.deployment.type,
            targetHost: context.deployment?.docker?.host,
            remoteDir: context.deployment?.docker?.remoteDir,
            services: serviceNames,
            repoRoot,
            verbose: options.verbose,
          }
        );
      }

      await orchestrator.up();

      // ============================================================================
      // HOOK 3: POST-BUILD (Sprint 15)
      // Executes AFTER docker compose up (local or remote, bulk deployment)
      // Use case: Image scanning, tagging, registry push
      // ============================================================================
      if (isRemote) {
        await this.hookExecutor.executeRemote(
          'post-build',
          context.deployment.hooks?.['post-build'],
          {
            contextName: context.name,
            deploymentType: context.deployment.type,
            targetHost: context.deployment?.docker?.host,
            remoteDir: context.deployment?.docker?.remoteDir,
            services: serviceNames,
            repoRoot,
            verbose: options.verbose,
            dryRun: options.dryRun,
          }
        );
      } else {
        await this.hookExecutor.execute(
          'post-build',
          context.deployment.hooks?.['post-build'],
          {
            contextName: context.name,
            deploymentType: context.deployment.type,
            targetHost: context.deployment?.docker?.host,
            remoteDir: context.deployment?.docker?.remoteDir,
            services: serviceNames,
            repoRoot,
            verbose: options.verbose,
          }
        );
      }

      const durationMs = Date.now() - startTime;

      // ============================================================================
      // HOOK 4: POST-DEPLOY (Sprint 15)
      // Executes AFTER containers start (local or remote, bulk deployment)
      // Non-fatal: failures are logged but don't abort deployment
      // Use case: Health checks, notifications, verification
      // ============================================================================
      try {
        if (isRemote) {
          await this.hookExecutor.executeRemote(
            'post-deploy',
            context.deployment.hooks?.['post-deploy'],
            {
              contextName: context.name,
              deploymentType: context.deployment.type,
              targetHost: context.deployment?.docker?.host,
              remoteDir: context.deployment?.docker?.remoteDir,
              services: serviceNames,
              repoRoot,
              verbose: options.verbose,
              dryRun: options.dryRun,
            }
          );
        } else {
          await this.hookExecutor.execute(
            'post-deploy',
            context.deployment.hooks?.['post-deploy'],
            {
              contextName: context.name,
              deploymentType: context.deployment.type,
              targetHost: context.deployment?.docker?.host,
              remoteDir: context.deployment?.docker?.remoteDir,
              services: serviceNames,
              repoRoot,
              verbose: options.verbose,
            }
          );
        }
      } catch (hookError: any) {
        console.error(
          `[docker-compose-strategy] Post-deploy hook failed: ${hookError.message}\n` +
            `Bulk deployment succeeded but post-deploy validation failed.`
        );
        // Don't re-throw - containers already running
      }

      console.log(`[docker-compose-strategy] Bulk deployment completed successfully`);

      // Return success for all services
      return services.map((service) => ({
        status: 'success' as const,
        service: service.name,
        durationMs,
        metadata: {
          containerId: `bitbrat-${context.name}-${service.name}`,
          warnings: orchestrator?.warnings,
        },
      }));
    } catch (error: any) {
      const durationMs = Date.now() - startTime;

      // Sprint 384 (BL-003): everything was started, but some services did not stay up. Only those failed; the
      // containers are left as they are, for their logs.
      if (error instanceof ContainerStartError) {
        console.error(`[docker-compose-strategy] ${error.message}`);
        const reasons = new Map(error.failures.map((f) => [f.service, f.reason]));
        const deployed = new Set(services.map((s) => s.name));
        const infrastructure = error.failures.filter((f) => !deployed.has(f.service)).map((f) => f.service);
        return [...services.map((s) => s.name), ...infrastructure].map((name) => ({
          status: reasons.has(name) ? ('failed' as const) : ('success' as const),
          service: name,
          durationMs,
          ...(reasons.has(name) && { error: reasons.get(name) }),
          metadata: { containerId: `bitbrat-${context.name}-${name}`, warnings: orchestrator?.warnings },
        }));
      }

      console.error(`[docker-compose-strategy] Bulk deployment failed: ${error.message}`);

      // Return failure for all services
      return services.map((service) => ({
        status: 'failed' as const,
        service: service.name,
        durationMs,
        error: error.message || String(error),
      }));
    } finally {
      // ============================================================================
      // STAGE 8: Cleanup temporary merged file
      // ============================================================================
      try {
        if (fs.existsSync(tempMergedPath)) {
          await fs.promises.unlink(tempMergedPath);
          console.log(`[docker-compose-strategy] Cleaned up temporary merged compose file`);
        }
      } catch (cleanupError: any) {
        console.warn(
          `[docker-compose-strategy] Failed to cleanup temporary file: ${cleanupError.message}`
        );
      }
    }
  }

  private getComposeFilePath(context: ResolvedContext, service: ServiceWithName): string {
    const repoRoot = process.cwd();

    // Check for context-specific base compose file
    const contextCompose = path.join(
      repoRoot,
      `infrastructure/docker-compose/docker-compose.${context.name}.yaml`
    );
    if (fs.existsSync(contextCompose)) {
      return contextCompose;
    }

    // Check for service-specific compose file
    const serviceCompose = path.join(
      repoRoot,
      `infrastructure/docker-compose/services/${service.name}.compose.yaml`
    );
    if (fs.existsSync(serviceCompose)) {
      return serviceCompose;
    }

    // Return standard base compose file
    return path.join(repoRoot, 'infrastructure/docker-compose/docker-compose.yaml');
  }
}
