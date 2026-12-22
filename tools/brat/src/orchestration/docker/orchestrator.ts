import { execCmd } from '../exec';
import { EnvironmentResolver } from './environment-resolver';
import { ComposeFactory } from './compose-factory';
import { PortManager } from './port-manager';
import { loadArchitecture, resolveServices } from '../../config/loader';
import { ContextResolver } from '../../context/context-resolver';
import { checkStarted, ContainerStartError, parseComposePs, parseUnsetVariables, type StartCheckTiming } from './start-check';
import { shouldRebuildBase, computeBaseCacheKey, storeCacheKey } from './base-cache';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

// Location (relative to a remote target's `remoteDir`) where the GCP ADC service
// account key is placed on the remote host. The per-service compose files bind-mount
// `${GOOGLE_APPLICATION_CREDENTIALS}` into the container, so for remote targets that
// variable is rewritten to `<remoteDir>/<REMOTE_ADC_RELATIVE_PATH>` and the real key
// is copied there by `syncRemoteFiles`. Without this, the local-only key path does
// not exist on the remote filesystem and GCP auth fails.
const REMOTE_ADC_RELATIVE_PATH = 'secrets/google-app-creds.json';

/**
 * Sprint 382: Bits that run a prebuilt registry image (`image:` set, no `entry`) among `names`.
 *
 * `docker compose up` only pulls an image that is missing on the host, so a host that already has
 * `<image>:latest` keeps the old build forever (obs-mcp stayed on 56b3cb75 after f8d0ed32 was pushed).
 * These services are pulled explicitly before `up`. Built Bits and infrastructure services
 * (postgres, nats, ...) are not returned, so their behaviour is unchanged.
 */
export function prebuiltImageServices(
  arch: { services?: Record<string, { image?: string; entry?: string } | undefined> },
  names: readonly string[]
): string[] {
  const services = arch.services || {};
  return [...new Set(names)].filter((name) => {
    const svc = services[name];
    return !!svc && typeof svc.image === 'string' && svc.image.trim() !== '' && !svc.entry;
  });
}

export interface DockerOrchestratorOptions {
  repoRoot: string;
  target?: string;
  env?: string;
  context?: string; // Sprint 349: Execution context name
  service?: string;
  dryRun?: boolean;
  loki?: boolean; // Enable Loki + Promtail observability stack
  noDeps?: boolean; // Don't start linked services (docker compose up --no-deps)
  forceRecreate?: boolean; // Force recreate containers (docker compose up --force-recreate)
  noCache?: boolean; // Build without cache (docker compose build --no-cache)
  rebuildBase?: boolean; // Sprint 375: Force rebuild base image regardless of cache key
  composeFile?: string; // Sprint 378: Override compose file path (for bulk deployments)
  servicesToStart?: string[]; // Sprint 378: Explicit list of services to start (for bulk deployments)
  allServiceNames?: string[]; // Sprint 379: Service names for PortManager integration in bulk deployments
  startCheck?: StartCheckTiming; // Sprint 384: how long up() watches the started containers
}

/**
 * Sprint 75 (technical-architecture.md 10.2, D-21): `web/` (the admin-ui web application) is synced to a remote host
 * as source only. Its dependencies and its built output are made by the remote image build, so they are left out of
 * the transfer. The patterns are written for rsync's `--relative` mode and end-match the path, so the root `dist/`
 * (compiled TypeScript, which must travel) is not affected.
 */
export const WEB_SYNC_EXCLUDES: readonly string[] = ['web/**/node_modules', 'web/**/dist'];
const WEB_SKIPPED_DIRS: ReadonlySet<string> = new Set(['node_modules', 'dist']);

/** Files below `dir` (as paths relative to it) without the directories named in `skip`, in a stable order. */
export function listFilesWithout(dir: string, skip: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const next = rel === '' ? entry.name : path.join(rel, entry.name);
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) walk(next);
      } else if (entry.isFile()) {
        out.push(next);
      }
    }
  };
  walk('');
  return out;
}

export class DockerOrchestrator {
  private readonly envResolver: EnvironmentResolver;
  private readonly composeFactory: ComposeFactory;
  private readonly portManager: PortManager;
  /** Sprint 384 (BL-003): problems up() found that do not fail the deploy; shown in the deploy summary. */
  public readonly warnings: string[] = [];

  constructor(private readonly options: DockerOrchestratorOptions) {
    this.envResolver = new EnvironmentResolver(options.repoRoot);

    // Sprint 358+: Use context-specific docker-compose file
    // Sprint 6 (S6-C4.1): baseComposePath is now required (docker-compose.local.yaml removed)
    let baseComposePath: string | undefined;
    if (options.context) {
      const contextComposePath = `infrastructure/docker-compose/docker-compose.${options.context}.yaml`;
      const fullPath = path.join(options.repoRoot, contextComposePath);
      if (fs.existsSync(fullPath)) {
        baseComposePath = contextComposePath;
      } else {
        // Sprint 358+: Agent-dev contexts are ephemeral and may not have compose files
        // Fall back to local compose file for agent-dev contexts
        const isAgentDevContext = options.context.startsWith('agent-dev-');
        if (isAgentDevContext) {
          const localComposePath = 'infrastructure/docker-compose/docker-compose.local.yaml';
          const localFullPath = path.join(options.repoRoot, localComposePath);
          if (fs.existsSync(localFullPath)) {
            baseComposePath = localComposePath;
            console.warn(
              `Agent-dev context '${options.context}' does not have a compose file, using local as template`
            );
          } else {
            throw new Error(
              `Neither agent-dev compose file nor local fallback found.\n` +
              `Missing: ${contextComposePath}\n` +
              `Missing fallback: ${localComposePath}`
            );
          }
        } else {
          throw new Error(
            `Context-specific compose file not found: ${contextComposePath}\n` +
            `Generate it with: brat context create ${options.context}\n` +
            `See: planning/sprint-6-foundation/migration-workflow.md`
          );
        }
      }
    } else {
      // Sprint 6: No context specified - this should not happen in normal operation
      throw new Error(
        'Execution context is required. Specify --context flag or set BITBRAT_CONTEXT.\n' +
        'Example: brat deploy service <name> --context local'
      );
    }

    this.composeFactory = new ComposeFactory(options.repoRoot, baseComposePath);
    this.portManager = new PortManager();
  }

  public async up(): Promise<void> {
    const { arch, targetConfig, envName, contextName, securePath } = await this.prepare();
    const tempEnvPath = await this.writeEnvFile(envName, targetConfig, contextName, securePath);

    // Deploy must honor architecture.yaml `active`. Services marked active:false (or absent,
    // which defaults to DISABLED) are never built/started here: on `--all` they are silently
    // filtered out, and an explicitly named inactive service fails fast inside getComposeFiles.
    // This mirrors the Cloud Run deploy path (selectDeployableServices) so e.g. obs-mcp with
    // active:false is no longer deployed to local or remote docker targets.
    const inactiveServices = Object.values(resolveServices(arch))
      .filter((s) => !s.active)
      .map((s) => s.name);

    // Sprint 378: Use custom compose file if provided (for bulk deployments)
    const composeFileSet = this.options.composeFile
      ? {
          baseFile: this.options.composeFile,
          serviceFiles: [],
          targetService: undefined,
        }
      : this.composeFactory.getComposeFiles(this.options.service, inactiveServices, this.options.loki);

    // Sprint 349: Determine compose project name from context or env
    const composeProjectName = contextName ? `bitbrat-${contextName}` : await this.getComposeProjectName(envName);

    try {
      const composeArgs = this.composeFactory.buildComposeArgs(composeFileSet, [tempEnvPath], composeProjectName);
      const isRemote = targetConfig.host?.startsWith('ssh://');

      await this.ensureRemoteSynced(targetConfig);
      await this.ensureNetworkExists(targetConfig);

      // Sprint 375: Build shared base image before building services
      await this.buildBaseImage(targetConfig, composeArgs);

      let maxConcurrent = targetConfig.maxConcurrent || arch.deploymentDefaults?.maxConcurrentDeployments || 3;
      if (isRemote && !targetConfig.maxConcurrent) {
        maxConcurrent = 1; // Default to 1 for SSH if not specified, to avoid "only one connection allowed"
      }

      // Sprint 372: For context-specific compose files, targetService is stored in metadata
      // instead of being extracted from serviceFiles (which would be empty).
      // Sprint 378: For bulk deployments, servicesToStart is provided explicitly
      let services: string[];
      if (this.options.servicesToStart) {
        // Sprint 378: Use explicit list of services (for bulk deployments)
        services = this.options.servicesToStart;
      } else if (composeFileSet.targetService) {
        services = [composeFileSet.targetService];
      } else {
        services = composeFileSet.serviceFiles.map(f => path.basename(f, '.compose.yaml'));
      }

      // Base-file services with their own `build:` (e.g. firebase-emulator) are NOT part of
      // the per-service compose set, so `docker compose build <service>` never builds them.
      // On remote targets we run `up --no-build`, so they must be built explicitly here;
      // otherwise the remote `up` fails with "No such image" (e.g. bitbratplatform-firebase-emulator).
      //
      // Sprint 372: When deploying a single service to a context-specific compose file,
      // only build that service, not all buildable services from the base file.
      //
      // Sprint 378: For bulk deployments with servicesToStart, use that list directly
      let baseBuildServices: string[];
      if (this.options.servicesToStart) {
        // Sprint 378: For bulk deployments, servicesToStart already contains all buildable services
        baseBuildServices = [];
      } else if (this.options.composeFile) {
        // Extract buildable services from custom compose file (shouldn't happen for bulk deployments)
        baseBuildServices = this.getBuildableServicesFromFile(this.options.composeFile);
      } else {
        // Extract buildable services from base compose file
        baseBuildServices = this.composeFactory.getBuildableBaseServices();
      }

      let buildServices: string[];
      if (this.options.service && services.length > 0) {
        // Single-service deployment: only build the target service
        buildServices = services;
      } else {
        // All-services deployment: build base-file services + per-service compose files
        buildServices = [...baseBuildServices, ...services.filter(s => !baseBuildServices.includes(s))];
      }

      if (isRemote) {
        console.log(`[brat] Remote target detected. Building and deploying ${buildServices.length} services...`);

        // Build services sequentially or in small batches for SSH targets to avoid connection resets.
        // We use the target's maxConcurrent for batching.
        for (let i = 0; i < buildServices.length; i += maxConcurrent) {
          const batch = buildServices.slice(i, i + maxConcurrent);
          console.log(`[brat] Building batch: ${batch.join(', ')}`);
          const buildArgs = [...composeArgs, 'build'];
          // Sprint 65 FIX: Force pull base image to avoid stale cache after base rebuild
          // Service images use `FROM bitbrat-base:latest`, which can be cached even after
          // base image rebuild. --pull forces Docker to pull the latest base image.
          buildArgs.push('--pull');
          if (this.options.noCache) {
            buildArgs.push('--no-cache');
          }
          buildArgs.push(...batch);
          await this.executeDockerCompose(targetConfig, buildArgs);
        }

        // If --force-recreate was specified, explicitly stop AND remove the services first to release ports
        // before attempting to recreate. This prevents "port already allocated" errors caused by Docker
        // daemon caching network state. Just 'stop' is not enough - we need 'rm' to fully release ports.
        // Sprint 65: Extended to support bulk deployments (servicesToStart), not just single-service deploys
        if (this.options.forceRecreate && (this.options.service || this.options.servicesToStart)) {
          const servicesToClean = this.options.servicesToStart || services;
          console.log(`[brat] Stopping and removing ${servicesToClean.join(', ')} before force-recreate...`);
          const stopArgs = [...composeArgs, 'stop'];
          stopArgs.push(...servicesToClean);
          await this.executeDockerCompose(targetConfig, stopArgs);

          // Remove containers to release port bindings
          const rmArgs = [...composeArgs, 'rm', '-f'];
          rmArgs.push(...servicesToClean);
          await this.executeDockerCompose(targetConfig, rmArgs);
        }

        await this.pullPrebuiltImages(targetConfig, composeArgs, arch, this.options.servicesToStart || services);

        // Up all services in one go. Since this runs remotely via SSH (in executeDockerCompose),
        // it doesn't hit local SSH connection limits, and respects COMPOSE_PARALLEL_LIMIT on the remote host.
        // If --service was specified, pass the service names to docker compose up to start only those services.
        // Sprint 378: If servicesToStart was provided, use that list (for bulk deployments)
        // If --no-deps was specified, add --no-deps to skip starting dependencies (nats, firebase-emulator, etc.)
        // If --force-recreate was specified, force recreation even if config unchanged (fixes port allocation issues)
        const upArgs = [...composeArgs, 'up', '-d', '--no-build'];
        if (this.options.forceRecreate) {
          upArgs.push('--force-recreate');
        }
        if (this.options.noDeps) {
          upArgs.push('--no-deps');
        }
        if (this.options.servicesToStart && this.options.servicesToStart.length > 0) {
          // Sprint 378: Use explicit service list for bulk deployments
          upArgs.push(...this.options.servicesToStart);
        } else if (this.options.service) {
          upArgs.push(...services);
        }
        await this.executeDockerCompose(targetConfig, upArgs);
      } else {
        // If --force-recreate was specified, explicitly stop AND remove the services first to release ports
        // Sprint 65: Extended to support bulk deployments (servicesToStart), not just single-service deploys
        if (this.options.forceRecreate && (this.options.service || this.options.servicesToStart)) {
          const servicesToClean = this.options.servicesToStart || services;
          console.log(`[brat] Stopping and removing ${servicesToClean.join(', ')} before force-recreate...`);
          const stopArgs = [...composeArgs, 'stop'];
          stopArgs.push(...servicesToClean);
          await this.executeDockerCompose(targetConfig, stopArgs);

          // Remove containers to release port bindings
          const rmArgs = [...composeArgs, 'rm', '-f'];
          rmArgs.push(...servicesToClean);
          await this.executeDockerCompose(targetConfig, rmArgs);
        }

        // Sprint 65 FIX: Build with --pull first to avoid stale base image cache
        // Service images use `FROM bitbrat-base:latest`, which can be cached even after
        // base image rebuild. We need to build explicitly with --pull before `up`.
        const buildArgs = [...composeArgs, 'build', '--pull'];
        if (this.options.noCache) {
          buildArgs.push('--no-cache');
        }
        if (this.options.service) {
          buildArgs.push(...services);
        }
        await this.executeDockerCompose(targetConfig, buildArgs);

        await this.pullPrebuiltImages(targetConfig, composeArgs, arch, services);

        const upArgs = [...composeArgs, 'up', '-d', '--no-build'];
        if (this.options.forceRecreate) {
          upArgs.push('--force-recreate');
        }
        if (this.options.noDeps) {
          upArgs.push('--no-deps');
        }
        if (this.options.service) {
          upArgs.push(...services);
        }
        await this.executeDockerCompose(targetConfig, upArgs);
      }

      await this.checkDeployed(targetConfig, composeArgs, this.options.servicesToStart || (this.options.service ? services : []));
    } finally {
      this.cleanupEnvFile(tempEnvPath);
    }
  }

  /**
   * Sprint 384 (BL-003): records variables Compose found unset, then fails when a started container does not stay up.
   * @param services empty: every service of the project.
   */
  private async checkDeployed(targetConfig: any, composeArgs: string[], services: readonly string[]): Promise<void> {
    if (this.options.dryRun) return;

    const config = await this.captureDockerCompose(targetConfig, [...composeArgs, 'config', '--quiet']);
    const unset = parseUnsetVariables(config.stderr);
    if (unset.length > 0) this.warnings.push(`Compose variable is not set (an empty string was used): ${unset.join(', ')}`);

    console.log('[brat] Checking that the deployed containers stay up...');
    const failures = await checkStarted(
      services,
      async () => parseComposePs((await this.captureDockerCompose(targetConfig, [...composeArgs, 'ps', '--all', '--format', 'json'])).stdout),
      this.options.startCheck,
    );
    if (failures === null) {
      this.warnings.push('Could not list the containers, so it is not known whether the deployed services are running');
    } else if (failures.length > 0) {
      throw new ContainerStartError(failures);
    }
  }

  /**
   * Sprint 382: pull the current registry image of prebuilt-image Bits before `up`, so a tag such as
   * `:latest` that the host already has is refreshed. A failed pull fails the deploy rather than
   * silently keeping the old image.
   * @private
   */
  private async pullPrebuiltImages(targetConfig: any, composeArgs: string[], arch: any, candidates: readonly string[]): Promise<void> {
    const toPull = prebuiltImageServices(arch, candidates);
    if (toPull.length === 0) return;
    console.log(`[brat] Pulling prebuilt image(s): ${toPull.join(', ')}`);
    await this.executeDockerCompose(targetConfig, [...composeArgs, 'pull', ...toPull]);
  }

  /**
   * Build the shared base image (bitbrat-base) if needed.
   * Sprint 375: Checks cache key to skip rebuild when dependencies unchanged.
   * Sprint 378: Always rebuild for remote deployments (cache is local-only).
   * Sprint 3: Activate build-only profile to ensure bitbrat-base service is recognized.
   *
   * @param targetConfig - Deployment target configuration
   * @param composeArgs - Docker Compose arguments (for project name, env files, etc.)
   * @private
   */
  private async buildBaseImage(targetConfig: any, composeArgs: string[]): Promise<void> {
    const forceRebuild = this.options.rebuildBase || this.options.noCache;
    const isRemote = targetConfig.host?.startsWith('ssh://');

    // Sprint 378: For remote deployments, always rebuild base image
    // because the cache file is local but the image needs to exist on remote Docker daemon
    if (!isRemote && !shouldRebuildBase(this.options.repoRoot, forceRebuild)) {
      console.log('[brat] Base image cache is up-to-date, skipping rebuild');
      return;
    }

    if (isRemote) {
      console.log('[brat] Building shared base image (bitbrat-base) for remote deployment...');
    } else {
      console.log('[brat] Building shared base image (bitbrat-base)...');
    }

    // Sprint 3: Build using docker compose with the build-only profile activated.
    // The bitbrat-base service has `profiles: [build-only]` in docker-compose files,
    // which requires explicit --profile activation to be recognized by Docker Compose.
    const buildArgs = [...composeArgs, '--profile', 'build-only', 'build'];
    if (this.options.noCache) {
      buildArgs.push('--no-cache');
    }
    buildArgs.push('bitbrat-base');

    await this.executeDockerCompose(targetConfig, buildArgs);

    // Store new cache key after successful build (local deployments only)
    if (!isRemote) {
      const newCacheKey = computeBaseCacheKey(this.options.repoRoot);
      storeCacheKey(this.options.repoRoot, newCacheKey);
    }

    console.log('[brat] Base image built successfully');
  }

  public async down(): Promise<void> {
    const { targetConfig, envName, contextName, securePath } = await this.prepare();
    const tempEnvPath = await this.writeEnvFile(envName, targetConfig, contextName, securePath);
    const composeFileSet = this.composeFactory.getComposeFiles(this.options.service, undefined, this.options.loki);
    const composeProjectName = contextName ? `bitbrat-${contextName}` : await this.getComposeProjectName(envName);
    try {
      const composeArgs = this.composeFactory.buildComposeArgs(composeFileSet, [tempEnvPath], composeProjectName);
      await this.executeDockerCompose(targetConfig, [...composeArgs, 'down']);
    } finally {
      this.cleanupEnvFile(tempEnvPath);
    }
  }

  public async logs(follow: boolean = false): Promise<void> {
    const { targetConfig, envName, contextName, securePath } = await this.prepare();
    const tempEnvPath = await this.writeEnvFile(envName, targetConfig, contextName, securePath);
    const composeFileSet = this.composeFactory.getComposeFiles(this.options.service, undefined, this.options.loki);
    const composeProjectName = contextName ? `bitbrat-${contextName}` : await this.getComposeProjectName(envName);
    try {
      const composeArgs = this.composeFactory.buildComposeArgs(composeFileSet, [tempEnvPath], composeProjectName);
      const args = [...composeArgs, 'logs'];
      if (follow) args.push('-f');
      if (this.options.service) args.push(this.options.service.replace(/_/g, '-'));
      await this.executeDockerCompose(targetConfig, args);
    } finally {
      this.cleanupEnvFile(tempEnvPath);
    }
  }

  public async ps(): Promise<void> {
    const { targetConfig, envName, contextName, securePath } = await this.prepare();
    const tempEnvPath = await this.writeEnvFile(envName, targetConfig, contextName, securePath);
    const composeFileSet = this.composeFactory.getComposeFiles(this.options.service, undefined, this.options.loki);
    const composeProjectName = contextName ? `bitbrat-${contextName}` : await this.getComposeProjectName(envName);
    try {
      const composeArgs = this.composeFactory.buildComposeArgs(composeFileSet, [tempEnvPath], composeProjectName);
      await this.executeDockerCompose(targetConfig, [...composeArgs, 'ps']);
    } finally {
      this.cleanupEnvFile(tempEnvPath);
    }
  }

  private async writeEnvFile(envName: string, targetConfig: any, contextName?: string, securePath?: string): Promise<string> {
    const env = this.envResolver.resolve(envName, securePath);
    const composeFileSet = this.options.composeFile
      ? {
          baseFile: this.options.composeFile,
          serviceFiles: [],
          targetService: undefined,
        }
      : this.composeFactory.getComposeFiles(this.options.service, undefined, this.options.loki);

    // Sprint 379: Construct service file paths for bulk deployments
    let serviceFiles: string[];

    if (this.options.allServiceNames && this.options.allServiceNames.length > 0) {
      // Bulk deployment: construct service file paths from provided service names
      serviceFiles = this.options.allServiceNames.map((name) =>
        path.join(
          this.options.repoRoot,
          'infrastructure/docker-compose/services',
          `${name}.compose.yaml`
        )
      );

      console.log(
        `[orchestrator] Using allServiceNames for port resolution: ${this.options.allServiceNames.join(', ')}`
      );
      console.log(
        `[orchestrator] Constructed ${serviceFiles.length} service file paths for PortManager`
      );

      // Sprint 379: Validate service file paths (optional but helpful)
      const missingFiles: string[] = [];

      for (const filePath of serviceFiles) {
        if (!fs.existsSync(filePath)) {
          const serviceName = path.basename(filePath, '.compose.yaml');
          missingFiles.push(serviceName);
        }
      }

      if (missingFiles.length > 0) {
        console.warn(
          `[orchestrator] Warning: Some services missing compose files: ${missingFiles.join(', ')}`
        );
        console.warn(
          `[orchestrator] PortManager will skip port assignment for these services`
        );
      }
    } else {
      // Single-service deployment: use factory-generated service files
      serviceFiles = composeFileSet.serviceFiles;

      if (composeFileSet.targetService) {
        console.log(
          `[orchestrator] Single-service deployment: ${composeFileSet.targetService}`
        );
      }
    }

    // Sprint 3: For context-specific compose files (like docker-compose.gramblewort.yaml),
    // serviceFiles is empty because ComposeFactory returns early for context-specific files.
    // Extract active service names from architecture.yaml to enable PortManager port assignment.
    if (serviceFiles.length === 0 && contextName) {
      const arch = loadArchitecture(this.options.repoRoot);
      const resolvedServices = resolveServices(arch);
      const activeServiceNames = Object.values(resolvedServices)
        .filter((s) => s.active)
        .map((s) => s.name);

      // Create service file paths for PortManager (format matches per-service compose file pattern)
      serviceFiles = activeServiceNames.map((name) =>
        path.join(
          this.options.repoRoot,
          'infrastructure/docker-compose/services',
          `${name}.compose.yaml`
        )
      );

      console.log(
        `[orchestrator] Context-specific deployment detected: populated ${serviceFiles.length} active services from architecture.yaml`
      );
    }

    // Sprint 349: Use context-specific COMPOSE_PROJECT_NAME if execution context is provided
    const composeProjectName = contextName ? `bitbrat-${contextName}` : (env['COMPOSE_PROJECT_NAME'] as string || 'bitbratplatform');

    // Sprint 74 (BL-004), Sprint 384 (BL-008, also for --all): services keep the host ports their containers
    // publish now; otherwise each service's own port counts as taken and every deploy would move it.
    const portTarget = targetConfig ? { ...targetConfig, keepPortsOfProject: composeProjectName } : targetConfig;

    // Sprint 379: PortManager now receives populated service files for bulk deployments
    const assignments = await this.portManager.resolvePorts(serviceFiles, env, portTarget);

    console.log(
      `[orchestrator] Port assignments: ${assignments.map((a) => `${a.service}:${a.port}${a.explicit ? '(explicit)' : a.kept ? '(kept)' : '(auto)'}`).join(', ')}`
    );

    const portOverrides = this.portManager.getEnvOverrides(assignments);

    const mergedEnv: Record<string, string | number | boolean> = {
      ...env,
      ...portOverrides,
      COMPOSE_PROJECT_NAME: composeProjectName
    };

    // For remote (ssh://) targets the ADC key lives only on the local machine, so the
    // local absolute path in GOOGLE_APPLICATION_CREDENTIALS would not resolve as a bind
    // mount source on the remote daemon. Point it at the deterministic location where
    // syncRemoteFiles copies the real key on the remote host.
    const isRemote = targetConfig?.host?.startsWith('ssh://');
    if (isRemote && targetConfig?.remoteDir && mergedEnv['GOOGLE_APPLICATION_CREDENTIALS']) {
      mergedEnv['GOOGLE_APPLICATION_CREDENTIALS'] = path.posix.join(
        targetConfig.remoteDir,
        REMOTE_ADC_RELATIVE_PATH,
      );
    }

    const envContent = EnvironmentResolver.flattenToDotEnv(mergedEnv);
    const tempEnvPath = '.env.brat';
    const fullEnvPath = path.join(this.options.repoRoot, tempEnvPath);

    if (this.options.dryRun) {
      console.log(`[dry-run] Would write env file to ${fullEnvPath}`);
    } else {
      fs.writeFileSync(fullEnvPath, envContent);
      // Ensure subdirectories also have the env file for Docker Compose injection
      // This is because compose files at different depths expect .env.brat to be local to them.
      const subDirs = ['infrastructure/docker-compose', 'infrastructure/docker-compose/services'];
      for (const dir of subDirs) {
        const subDirPath = path.join(this.options.repoRoot, dir);
        if (fs.existsSync(subDirPath)) {
          fs.writeFileSync(path.join(subDirPath, tempEnvPath), envContent);
        }
      }
    }
    return tempEnvPath;
  }

  private cleanupEnvFile(tempEnvPath: string): void {
    const fullEnvPath = path.join(this.options.repoRoot, tempEnvPath);
    if (!this.options.dryRun && fs.existsSync(fullEnvPath)) {
      fs.unlinkSync(fullEnvPath);
      const subDirs = ['infrastructure/docker-compose', 'infrastructure/docker-compose/services'];
      for (const dir of subDirs) {
        const subEnvPath = path.join(this.options.repoRoot, dir, tempEnvPath);
        if (fs.existsSync(subEnvPath)) {
          fs.unlinkSync(subEnvPath);
        }
      }
    }
  }

  /** Only up() calls this: it replaces the remote files. down, logs and ps use what the last deploy left there (Sprint 384). */
  private async ensureRemoteSynced(targetConfig: any): Promise<void> {
    const isRemote = targetConfig.host?.startsWith('ssh://');
    if (isRemote && targetConfig.remoteDir) {
      await this.cleanupRemoteDeployment(targetConfig);
      await this.syncRemoteFiles(targetConfig);
    }
  }

  /** Sprint 384 (BL-005): a context deploy always uses the context's own environment, never `local` by default. */
  private envNameOf(target: any): string {
    return (this.options.context && target.env) || this.options.env || target.env || 'local';
  }

  private secureDirOf(target: any): string {
    return target.secureDir || `.secure.${this.envNameOf(target)}`;
  }

  /**
   * Clean up stale deployment files on remote host before syncing new code.
   * This ensures the most recent code is always deployed without conflicts from old files.
   *
   * What gets cleaned:
   * - Source code (src/, dist/)
   * - Docker Compose files (infrastructure/docker-compose/)
   * - Configuration files (architecture.yaml, package.json, etc.)
   * - Build artifacts (.env.brat)
   *
   * What gets preserved:
   * - Docker volumes (postgres-data, nats-data) - contain persistent data
   * - .secure.{ENV}/ directories - contain secrets (will be re-synced if changed)
   * - Docker images - will be rebuilt only if Dockerfile changed
   */
  private async cleanupRemoteDeployment(target: any): Promise<void> {
    const remoteDir = target.remoteDir;
    if (!remoteDir) return;

    const sshTarget = target.host.replace('ssh://', '');
    if (!this.options.dryRun) {
      console.log(`[brat] Cleaning up stale deployment files on remote: ${sshTarget}:${remoteDir}`);
    }

    // Determine environment name for .secure.{ENV} cleanup
    const secureDir = this.secureDirOf(target);
    // Removed only when there is a local copy to send instead.
    const secureToClean = fs.existsSync(path.join(this.options.repoRoot, secureDir)) ? [secureDir] : [];

    // List of files/directories to remove (relative to remoteDir)
    // These will be re-synced with fresh content
    const filesToClean = [
      'src',
      'dist',
      'infrastructure/docker-compose',
      'tools',
      'architecture.yaml',
      'package.json',
      'package-lock.json',
      'tsconfig.json',
      '.env.brat',
      'Dockerfile.*',
      'firebase.json',
      'firestore.rules',
      'firestore.indexes.json',
      'dummy-creds.json',
      // Sprint 75: the admin-ui web application is synced as source; remove the previous copy so a deleted or
      // renamed file does not stay in the build context
      'web',
      // Sprint 374: Remove old .secure.{ENV} file/directory for fresh sync
      ...secureToClean,
    ];

    // Sprint 74 (BL-006): a dry run changes nothing on the remote host.
    if (this.options.dryRun) {
      console.log(`[dry-run] Would remove on ${sshTarget}:${remoteDir} before syncing: ${filesToClean.join(', ')}`);
      return;
    }

    // Build rm command (safely quoted)
    const rmTargets = filesToClean.map(f => `"${remoteDir}/${f}"`).join(' ');
    const rmCommand = `cd "${remoteDir}" && rm -rf ${rmTargets} 2>/dev/null || true`;

    const rmResult = await execCmd('ssh', [sshTarget, rmCommand], { cwd: this.options.repoRoot });
    if (rmResult.code === 0) {
      console.log(`[brat] Cleaned up ${filesToClean.length} stale file/directory patterns`);
    } else {
      console.warn(`[brat] Warning: cleanup command exited with code ${rmResult.code}, continuing anyway...`);
    }
  }

  private async syncRemoteFiles(target: any): Promise<void> {
    const remoteDir = target.remoteDir;
    if (!remoteDir) return;

    // Extract user@host from ssh://user@host
    const sshTarget = target.host.replace('ssh://', '');
    
    if (!this.options.dryRun) {
      console.log(`[brat] Syncing deployment files to remote: ${sshTarget}:${remoteDir}`);

      // Create remote directory
      const mkdirResult = await execCmd('ssh', [sshTarget, `mkdir -p "${remoteDir}"`], { cwd: this.options.repoRoot });
      if (mkdirResult.code !== 0) {
        throw new Error(`Failed to create remote directory ${remoteDir} on ${sshTarget}`);
      }
    }

    // Sync essential files for Docker Compose
    // We sync infrastructure/docker-compose, .env.brat, and other config files
    // NOTE: firebase.json references firestore.rules and firestore.indexes.json
    // (see its `firestore` block). The firebase-emulator bootstrap copies both
    // firebase.json and firestore.rules from the mounted /workspace, so all three
    // must be synced to the remote; otherwise the emulator fails on startup with
    // `cp: cannot stat '/workspace/firestore.rules': No such file or directory`.
    //
    // CRITICAL: Source code and build context must be synced for Docker builds
    // to work correctly. Without src/, dist/, package.json, and Dockerfiles,
    // remote builds will use stale cached layers or fail entirely.
    //
    // Sprint 374: Sync .secure.{ENV}/ directories for secure file deployment
    // These contain .env files and credential files needed for deployment
    const secureDir = this.secureDirOf(target);

    const filesToSync = [
      'infrastructure/docker-compose',
      // Sprint 3: PostgreSQL init scripts and migrations (required for schema initialization)
      'infrastructure/postgres',
      '.env.brat',
      'dummy-creds.json',
      'architecture.yaml',
      'firebase.json',
      'firestore.rules',
      'firestore.indexes.json',
      // Source code and build context (required for Docker builds)
      'src',
      'dist',
      'package.json',
      'package-lock.json',
      'tsconfig.json',
      'Dockerfile.base',  // Sprint 375: Shared base image
      'Dockerfile.service',
      'Dockerfile.brat',
      'Dockerfile.obs-mcp',
      // Sprint 13 (DX-016): YAML event configs for TranslationEngine
      'config',
      // Tools directory (contains brat CLI source)
      'tools',
      // Sprint 75: admin-ui web application (source only: see WEB_SYNC_EXCLUDES)
      'web',
      // Sprint 374: Secure files directory (if exists as directory)
      ...(fs.existsSync(path.join(this.options.repoRoot, secureDir)) &&
          fs.statSync(path.join(this.options.repoRoot, secureDir)).isDirectory() ? [secureDir] : []),
      // Sprint 15: Additional sync paths from execution context (for hook scripts, custom files)
      ...(target.additionalSyncPaths || []),
    ].filter(file => {
      const fullPath = path.join(this.options.repoRoot, file);
      const exists = fs.existsSync(fullPath);

      // Sprint 15: Log warning for non-existent additionalSyncPaths (don't fail deployment)
      if (!exists && target.additionalSyncPaths?.includes(file)) {
        console.warn(`[brat] Warning: additionalSyncPath '${file}' does not exist, skipping sync`);
      }

      return exists;
    });

    // Sprint 74 (BL-006): a dry run transfers nothing. It lists the paths a real run would send.
    // Paths are listed by name only; file contents (including .secure.<env>/) are never printed.
    if (this.options.dryRun) {
      // The generated env file is not written in a dry run, so it is not on disk to be found above.
      const wouldSync = filesToSync.includes('.env.brat') ? filesToSync : [...filesToSync, '.env.brat'];
      console.log(`[dry-run] Would sync ${wouldSync.length} path(s) to ${sshTarget}:${remoteDir}: ${wouldSync.join(', ')}`);
      if (wouldSync.includes('web')) {
        console.log(`[dry-run] Would leave out of the sync: ${WEB_SYNC_EXCLUDES.join(', ')}`);
      }
      await this.syncAdcCredentials(target);
      return;
    }

    if (filesToSync.length === 0) return;

    // Try rsync first as it is much more efficient for directories
    const rsyncExcludes = filesToSync.includes('web') ? WEB_SYNC_EXCLUDES.map((pattern) => `--exclude=${pattern}`) : [];
    const rsyncResult = await execCmd('rsync', ['-azR', ...rsyncExcludes, ...filesToSync, `${sshTarget}:${remoteDir}`], { 
      cwd: this.options.repoRoot 
    });

    if (rsyncResult.code !== 0) {
      console.warn(`[brat] rsync failed (code ${rsyncResult.code}), falling back to scp...`);
      
      for (const file of filesToSync) {
        const localPath = path.join(this.options.repoRoot, file);
        const remotePath = path.join(remoteDir, file);
        const remoteParent = path.dirname(remotePath);

        // Ensure parent directory exists on remote
        await execCmd('ssh', [sshTarget, `mkdir -p ${remoteParent}`]);

        if (file === 'web') {
          // Sprint 75: scp has no excludes, so copy the source files one by one (no dependencies, no built output).
          for (const rel of listFilesWithout(localPath, WEB_SKIPPED_DIRS)) {
            const remoteFile = path.join(remotePath, rel);
            await execCmd('ssh', [sshTarget, `mkdir -p ${path.dirname(remoteFile)}`]);
            await execCmd('scp', [path.join(localPath, rel), `${sshTarget}:${remoteFile}`]);
          }
          continue;
        }

        if (fs.statSync(localPath).isDirectory()) {
          // For directories, sync content. scp -r localDir remoteParent/ puts localDir inside remoteParent/
          await execCmd('scp', ['-r', localPath, `${sshTarget}:${remoteParent}/`]);
        } else {
          // For files
          await execCmd('scp', [localPath, `${sshTarget}:${remotePath}`]);
        }
      }
    }

    // Copy the real GCP ADC service account key to the remote host. The repo-relative
    // files synced above intentionally exclude it (the key lives at an absolute local
    // path outside the repo, e.g. from .secure.local), so it is handled separately.
    await this.syncAdcCredentials(target);

    // Verification check for critical files
    const criticalFiles = [
      path.join(remoteDir, '.env.brat'),
      path.join(remoteDir, 'infrastructure/docker-compose/.env.brat'),
      path.join(remoteDir, 'infrastructure/docker-compose/services/.env.brat')
    ];
    for (const file of criticalFiles) {
      const verifyResult = await execCmd('ssh', [sshTarget, `[ -f "${file}" ]`], { cwd: this.options.repoRoot });
      if (verifyResult.code !== 0) {
        // Only throw if it's the root .env.brat or if the corresponding directory exists
        if (file.endsWith('services/.env.brat')) {
           const dirExists = await execCmd('ssh', [sshTarget, `[ -d "${path.dirname(file)}" ]`], { cwd: this.options.repoRoot });
           if (dirExists.code !== 0) continue;
        }
        throw new Error(`Sync verification failed: ${file} not found on remote host ${sshTarget}`);
      }
    }
  }

  /**
   * Transfers the GCP Application Default Credentials (service account key) to the
   * remote host. The key path comes from the resolved environment
   * (GOOGLE_APPLICATION_CREDENTIALS, typically from .secure.local) and is copied to
   * `<remoteDir>/<REMOTE_ADC_RELATIVE_PATH>` — the same location writeEnvFile points
   * the container's GOOGLE_APPLICATION_CREDENTIALS at for remote targets.
   */
  private async syncAdcCredentials(target: any): Promise<void> {
    if (!target.remoteDir) return;

    const envName = this.envNameOf(target);
    const securePath: string | undefined = target.secureDir;
    const env = this.envResolver.resolve(envName, securePath);

    let localKeyPath = env['GOOGLE_APPLICATION_CREDENTIALS'] as string | undefined;

    // Sprint 374: Handle GOOGLE_APPLICATION_CREDENTIALS in different contexts:
    // - If it's an absolute path (for remote deployment), look for local file in .secure.{ENV}/
    // - If it's a relative path, resolve from repo root
    // - If not set, check .secure.{ENV}/gcp-credentials.json as fallback
    if (localKeyPath && typeof localKeyPath === 'string') {
      // If it's an absolute path (e.g., /opt/BitBratPlatform/...), treat it as a remote path
      // and look for the local source file instead
      if (path.isAbsolute(localKeyPath)) {
        console.log(`[brat] GOOGLE_APPLICATION_CREDENTIALS is set to remote path: ${localKeyPath}`);
        const secureDir = securePath || `.secure.${envName}`;
        const fallbackKeyPath = path.join(this.options.repoRoot, secureDir, 'gcp-credentials.json');

        if (fs.existsSync(fallbackKeyPath)) {
          console.log(`[brat] Using local credentials file: ${secureDir}/gcp-credentials.json`);
          localKeyPath = fallbackKeyPath;
        } else {
          console.warn(
            `[brat] GOOGLE_APPLICATION_CREDENTIALS points to remote path but local file not found at ${fallbackKeyPath}; ` +
            'skipping ADC key sync to remote host. Services that need GCP access will fail to authenticate.',
          );
          return;
        }
      } else {
        // Relative path - resolve from repo root
        const resolvedKeyPath = path.join(this.options.repoRoot, localKeyPath);
        if (!fs.existsSync(resolvedKeyPath)) {
          console.warn(
            `[brat] GCP credentials path '${localKeyPath}' does not exist; ` +
            'skipping ADC key sync to remote host. Services that need GCP access will fail to authenticate.',
          );
          return;
        }
        localKeyPath = resolvedKeyPath;
      }
    } else {
      // GOOGLE_APPLICATION_CREDENTIALS not set, check fallback location
      const secureDir = securePath || `.secure.${envName}`;
      const fallbackKeyPath = path.join(this.options.repoRoot, secureDir, 'gcp-credentials.json');

      if (fs.existsSync(fallbackKeyPath)) {
        console.log(`[brat] Found GCP credentials at ${secureDir}/gcp-credentials.json (GOOGLE_APPLICATION_CREDENTIALS not set)`);
        localKeyPath = fallbackKeyPath;
      } else {
        // Check if GCP services are actually being used
        const persistenceDriver = env['PERSISTENCE_DRIVER'] || 'postgres'; // Default is postgres (Sprint 344)
        const messageBusDriver = env['MESSAGE_BUS_DRIVER'] || 'nats';
        const needsGcp = persistenceDriver === 'firestore' || messageBusDriver === 'pubsub';

        if (needsGcp) {
          console.warn(
            '[brat] GOOGLE_APPLICATION_CREDENTIALS is not set but GCP services are in use; ' +
              'skipping ADC key sync to remote host. Services that need GCP access will fail to authenticate.',
          );
        } else {
          console.log(
            `[brat] Skipping GCP credentials sync (PERSISTENCE_DRIVER=${persistenceDriver}, ` +
            `MESSAGE_BUS_DRIVER=${messageBusDriver}, no credentials file found)`,
          );
        }
        return;
      }
    }

    const sshTarget = target.host.replace('ssh://', '');
    const remoteKeyPath = path.posix.join(target.remoteDir, REMOTE_ADC_RELATIVE_PATH);
    const remoteKeyDir = path.posix.dirname(remoteKeyPath);

    // Sprint 74 (BL-006): path only, never the key.
    if (this.options.dryRun) {
      console.log(`[dry-run] Would copy the GCP ADC key ${localKeyPath} to ${sshTarget}:${remoteKeyPath} (mode 600)`);
      return;
    }

    console.log(`[brat] Syncing GCP ADC key to remote: ${sshTarget}:${remoteKeyPath}`);

    const mkdirResult = await execCmd('ssh', [sshTarget, `mkdir -p "${remoteKeyDir}"`], {
      cwd: this.options.repoRoot,
    });
    if (mkdirResult.code !== 0) {
      throw new Error(`Failed to create remote secrets directory ${remoteKeyDir} on ${sshTarget}`);
    }

    const scpResult = await execCmd('scp', [localKeyPath, `${sshTarget}:${remoteKeyPath}`], {
      cwd: this.options.repoRoot,
    });
    if (scpResult.code !== 0) {
      throw new Error(`Failed to copy ADC key to ${sshTarget}:${remoteKeyPath}`);
    }

    // Restrict permissions on the copied key (best-effort; do not fail the deploy on this).
    const chmodResult = await execCmd('ssh', [sshTarget, `chmod 600 "${remoteKeyPath}"`], {
      cwd: this.options.repoRoot,
    });
    if (chmodResult.code !== 0) {
      console.warn(`[brat] Could not chmod 600 the remote ADC key at ${remoteKeyPath}.`);
    }
  }

  private async ensureNetworkExists(target: any): Promise<void> {
    // Docker Compose automatically creates networks defined in the compose file.
    // We no longer pre-create networks here to avoid conflicts with compose-managed networks
    // that use the `name:` override (e.g., bitbrat-network -> bitbrat-staging-network).
    // This was causing duplicate networks on every deployment.
    if (this.options.dryRun) return;

    // No-op: Let docker-compose handle network creation
    return;
  }

  /**
   * Sprint 378: Extract buildable services from a custom compose file
   * This is used for bulk deployments where the merged compose file
   * contains all services (not just the base file).
   */
  private getBuildableServicesFromFile(filePath: string): string[] {
    if (!fs.existsSync(filePath)) {
      return [];
    }

    let doc: any;
    try {
      doc = yaml.load(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return [];
    }

    const services = doc?.services;
    if (!services || typeof services !== 'object') {
      return [];
    }

    return Object.keys(services).filter((name) => {
      const svc = services[name];
      return svc && typeof svc === 'object' && svc.build != null;
    });
  }

  /**
   * Get compose project name from environment
   * Sprint 349: Reads COMPOSE_PROJECT_NAME from global.yaml
   */
  private async getComposeProjectName(envName: string): Promise<string> {
    const env = this.envResolver.resolve(envName);
    return (env['COMPOSE_PROJECT_NAME'] as string) || 'bitbratplatform';
  }

  private async prepare() {
    const arch = loadArchitecture(this.options.repoRoot);

    // Sprint 349: Support execution contexts
    if (this.options.context) {
      const resolver = new ContextResolver(this.options.repoRoot);
      const rawContext = await resolver.getRawContext(this.options.context);

      if (!rawContext) {
        throw new Error(`Context '${this.options.context}' not found`);
      }

      if (rawContext.deployment.type !== 'docker-compose') {
        throw new Error(`Context '${this.options.context}' uses deployment type '${rawContext.deployment.type}' which is not supported by 'brat docker'`);
      }

      const envName = rawContext.runtime.envOverlay?.path?.replace('env/', '') || this.options.context;
      const securePath = rawContext.runtime.envOverlay?.secure; // Sprint 358: Context-specific secure file

      // Create a synthetic target config from the execution context
      // Sprint 15: Include additionalSyncPaths for hook script sync
      // Sprint 384 (BL-005): include the environment, so the remote sync sends its secure directory
      const targetConfig = {
        name: `context:${this.options.context}`,
        host: rawContext.deployment.docker?.host || 'unix:///var/run/docker.sock',
        remoteDir: rawContext.deployment.docker?.remoteDir,
        maxConcurrent: rawContext.deployment.docker?.maxConcurrent,
        additionalSyncPaths: rawContext.deployment.docker?.additionalSyncPaths,
        env: envName,
        secureDir: securePath,
      };

      return { arch, targetConfig, envName, contextName: this.options.context, securePath };
    }

    // Legacy path: Use deploymentTargets from architecture.yaml
    const targetName = this.options.target || 'local';
    const targetConfig = arch.deploymentTargets?.[targetName];

    if (!targetConfig) {
      throw new Error(`Deployment target '${targetName}' not found in architecture.yaml`);
    }

    const envName = this.options.env || targetConfig.env || 'local';

    return { arch, targetConfig: { ...targetConfig, name: targetName }, envName };
  }

  /** Runs a read-only compose command and returns its output; a failure is in `code`, never thrown. */
  private async captureDockerCompose(target: any, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    let output = { code: -1, stdout: '', stderr: '' };
    try {
      await this.executeDockerCompose(target, args, (result) => { output = result; });
    } catch (error: any) {
      console.warn(`[brat] ${error?.message ?? error}`);
    }
    return output;
  }

  private async executeDockerCompose(
    target: any,
    args: string[],
    capture?: (result: { code: number; stdout: string; stderr: string }) => void,
  ): Promise<void> {
    const arch = loadArchitecture(this.options.repoRoot);
    let maxConcurrent = target.maxConcurrent || arch.deploymentDefaults?.maxConcurrentDeployments || 3;

    if (target.host?.startsWith('ssh://') && !target.maxConcurrent) {
      maxConcurrent = 1;
    }

    // Extract project name from args (-p <name>) to set as environment variable
    // This allows ${COMPOSE_PROJECT_NAME} interpolation in compose files
    let projectName = 'bitbratplatform';
    const pIndex = args.indexOf('-p');
    if (pIndex !== -1 && pIndex + 1 < args.length) {
      projectName = args[pIndex + 1];
    }

    const env: Record<string, string> = {
      ...process.env as Record<string, string>,
      COMPOSE_PARALLEL_LIMIT: maxConcurrent.toString(),
      COMPOSE_PROJECT_NAME: projectName
    };
    
    const cmd = 'docker';
    const globalArgs: string[] = [];
    if (target.context) {
      globalArgs.push('--context', target.context);
      // Ensure DOCKER_HOST is not set when using context, as they conflict
      delete env['DOCKER_HOST'];
      // Also set DOCKER_CONTEXT env var for broader compatibility
      env['DOCKER_CONTEXT'] = target.context;
    } else if (target.host) {
      env['DOCKER_HOST'] = target.host;
    }

    const isSsh = target.host?.startsWith('ssh://');
    const isBuild = args.includes('build');

    // If it's a remote target with a remoteDir, execute via SSH directly on the remote host.
    // This ensures that:
    // 1. Relative paths in compose files resolve correctly to the remote files.
    // 2. Bind mounts refer to paths on the remote host.
    // 3. Build contexts work correctly with relative paths (../.. etc)
    if (isSsh && target.remoteDir) {
      const sshTarget = target.host.replace('ssh://', '');
      const quotedArgs = args.map(arg => arg.includes(' ') ? `"${arg}"` : arg).join(' ');

      // Try 'docker compose' first, then 'docker-compose'. Use /bin/sh -c for Alpine compatibility.
      // Don't use --project-directory for remote execution - it breaks build context path resolution
      // Set COMPOSE_PROJECT_NAME to enable ${COMPOSE_PROJECT_NAME} interpolation in compose files
      const remoteCmd = `sh -c 'cd "${target.remoteDir}" && (docker compose version >/dev/null 2>&1 && COMPOSE_PARALLEL_LIMIT=${maxConcurrent} COMPOSE_PROJECT_NAME=${projectName} docker compose ${quotedArgs} || COMPOSE_PARALLEL_LIMIT=${maxConcurrent} COMPOSE_PROJECT_NAME=${projectName} docker-compose ${quotedArgs})'`;
      
      if (this.options.dryRun || process.env.DEBUG === 'brat:*') {
        console.log(`[brat:docker] Executing remotely: ssh ${sshTarget} "${remoteCmd}"`);
      }

      if (this.options.dryRun) return;

      const result = await execCmd('ssh', [sshTarget, remoteCmd], { 
        cwd: this.options.repoRoot,
        ...(!capture && { stdio: 'inherit' as const }),
      });
      capture?.(result);
      if (result.code !== 0) {
        throw new Error(`Remote Docker command failed with exit code ${result.code}`);
      }
      return;
    }

    // Default to local execution (always for 'build', or for local targets)
    // Use '.' as project directory to ensure all relative paths (like build contexts)
    // resolve correctly from the repo root, especially when talking to a remote daemon.
    const finalArgs = [...globalArgs, 'compose', '--project-directory', '.', ...args];

    if (this.options.dryRun || process.env.DEBUG === 'brat:*') {
      console.log(`[brat:docker] Executing: ${env['DOCKER_HOST'] ? `DOCKER_HOST=${env['DOCKER_HOST']} ` : ''}${cmd} ${finalArgs.join(' ')}`);
    }

    if (this.options.dryRun) {
      return;
    }

    const result = await execCmd(cmd, finalArgs, {
      cwd: this.options.repoRoot,
      env
    });
    capture?.(result);

    if (result.code !== 0) {
      // Truncate output to last 5000 characters to avoid overwhelming error messages
      const truncatedStdout = result.stdout && result.stdout.length > 5000
        ? '...[truncated]...\n' + result.stdout.slice(-5000)
        : result.stdout;
      const truncatedStderr = result.stderr && result.stderr.length > 5000
        ? '...[truncated]...\n' + result.stderr.slice(-5000)
        : result.stderr;

      const errorMsg = [
        `Docker command failed with exit code ${result.code}`,
        `Command: ${cmd} ${finalArgs.join(' ')}`,
        truncatedStderr ? `Error: ${truncatedStderr}` : '',
        truncatedStdout ? `Output: ${truncatedStdout}` : ''
      ].filter(Boolean).join('\n');
      throw new Error(errorMsg);
    }
  }
}
