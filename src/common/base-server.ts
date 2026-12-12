import express, { Express, Request, Response, RequestHandler, NextFunction } from 'express';
import type { Server as HttpServer } from 'http';
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import type { IConfig } from '../types';
// Options for env-backed getters
export type EnvParser<T> = (raw: string) => T;
export interface EnvGetOptions<T> {
  required?: boolean; // default true
  default?: T;
  parser?: EnvParser<T>;
}
import { buildConfig, safeConfig } from './config';
import {logger, Logger} from './logging';
import { runWithEventContext, type EventContext } from './event-context';
import type { ResourceManager, ResourceInstances, SetupContext } from './resources/types';
import { PublisherManager } from './resources/publisher-manager';
import { FirestoreManager } from './resources/firestore-manager';
import { DocumentStoreManager } from './resources/document-store-manager';
import { RedisManager } from './resources/redis-manager';
import { createMessageSubscriber, createMessagePublisher, type AttributeMap } from '../services/message-bus';
import {
  checkIdempotency,
  extractIdempotencyHints,
  resolveIdempotencyId,
  mergeIdempotencyConfig,
  type IdempotencyConfig,
  type SubscriptionIdempotencyConfig,
} from './idempotency-middleware';
import type { RedisClientType } from 'redis';
import type { MessageHandler, SubscribeOptions, UnsubscribeFn } from '../services/message-bus';
import { initializeTracing, shutdownTracing, getTracer, startActiveSpan, api } from './tracing';
import type { InternalEventV2, RoutingStep, RoutingStatus, SnapshotDeadletterV1, SnapshotDeliveryV1, SnapshotKind } from '../types/events';
import { markSelectedCandidate } from './events/selection';
import { features } from './feature-flags';
// MCP SDK 2.0 imports (Sprint 28)
import { McpServer, CallToolResult, GetPromptResult, ReadResourceResult, ServerContext, createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { publishPersistenceSnapshot } from './events/persistence-snapshots';
import { FeedbackMiddleware } from './middleware/feedback-middleware';
import type { PublisherResource } from './resources/publisher-manager';
// Bit model (sprint-324): MCP control-plane machinery folded down into the base abstraction.
import {
  INTERNAL_MCP_REGISTRATION_V1,
  INTERNAL_BIT_STARTED_V1,
  INTERNAL_BIT_STOPPED_V1,
  INTERNAL_BIT_HEARTBEAT_V1,
  type BitCategory,
  type BitHeartbeatEventV1,
  type BitHeartbeatHealth,
  type BitLifecycleEventV1,
  type BitStartedEventV1,
  type BitStoppedEventV1,
} from '../types/events';
import { FF_BIT_LIFECYCLE_EVENTS } from './feature-flags';
import {
  BIT_HEARTBEAT_INTERVAL_MS,
  BIT_SHUTDOWN_TIMEOUT_MS,
  HTTP_CLOSE_GRACE_MS,
  heartbeatMessageTtlSeconds,
  readNumericSetting,
} from './tool-lifecycle-config';
import { randomUUID } from 'crypto';
import { collectProfiles, enforceProfileContract } from './profiles/registry';
import type { ContextBinding, ContextPack, ContextProvider } from './context/types';
import { StaticContextProvider } from './context/provider';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

export type ExpressSetup = (app: Express, cfg: IConfig, resources?: ResourceInstances) => void | Promise<void>;

/**
 * Bit model: the MCP control-plane exposure level for a Bit.
 * - platform-only: serve just the universal bit.* control plane (Platform Ring).
 * - platform+domain: also serve the Bit's domain tools.
 * Absent/undefined means the MCP transport is not wired (legacy BaseServer behavior).
 */
export type McpExposure = 'platform-only' | 'platform+domain';

export interface BaseServerOptions {
  serviceName?: string;
  setup?: ExpressSetup;
  healthPaths?: string[]; // override default health paths if provided
  /** Optional overrides merged into env-derived config */
  configOverrides?: Partial<IConfig>;
  /** Optional configuration validator (throws on error) */
  validateConfig?: (cfg: IConfig) => void;
  /** Optional readiness check used to compute /readyz status (200 if true, 503 if false). */
  readinessCheck?: () => boolean | Promise<boolean>;
  /** Optional resource managers map. Merged over defaults (publisher, firestore). */
  resources?: Record<string, ResourceManager<any>>;
  /**
   * Bit model: explicit MCP control-plane exposure. When set, the Bit wires the MCP
   * transport (/sse + POST /message) and self-publishes its registration on start.
   * When omitted, the MCP transport is not wired (preserves legacy BaseServer behavior).
   */
  mcpExposure?: McpExposure;
  /**
   * Sprint 75 (D-20): set to false when the Bit serves its own `GET /` (admin-ui serves its web application
   * there). The base constructor registers `GET /` before `setup` runs, so a later handler cannot win.
   * Default true: every other Bit keeps the `{ message: '<service> up', ... }` JSON.
   */
  registerRootRoute?: boolean;
}

/**
 * BaseServer
 * - Wraps Express application creation
 * - Automatically registers health endpoints (/healthz, /readyz, /livez) and root
 * - Accepts an optional setup(app) function to customize routes/middleware
 * - Provides helpers to read architecture.yaml and validate required env
 */
export class Bit {
  /**
   * Class-level configuration defaults for env-backed values.
   * Subclasses may override this to provide default values per CONFIG_KEY.
   * Example:
   *   static CONFIG_DEFAULTS = { PORT: 3000, LOG_LEVEL: 'info' };
   */
  protected static CONFIG_DEFAULTS: Record<string, any> = {};
  private readonly app: Express;
  protected readonly serviceName: string;
  private readonly config: IConfig;
  private readonly logger: Logger;
  private readonly resourceManagers: Record<string, ResourceManager<any>>;
  private readonly resources: ResourceInstances;
  private shutdownBound = false;
  // Sprint 74 (BL-003): the listener created by start(), closed by close(); and the single in-flight
  // signal shutdown, so a second signal neither repeats close() nor exits early.
  private bitHttpServer?: HttpServer;
  private signalShutdown?: Promise<void>;
  // Sprint 70 (BL-003): Bit lifecycle events. instanceId is unique per process so tool-orchestrator can
  // detect restarts and ignore stale stop events (execution-plan D2/D6).
  private readonly lifecycleInstanceId: string = randomUUID();
  private lifecycleStartedAt?: number;
  private lifecycleStartedPublished = false;
  // Sprint 71 (BL-005): periodic internal.bit.heartbeat.v1 (execution-plan D3). Interval resolved once in
  // publishLifecycleStarted(); 0 means heartbeats are off (flag off or BIT_HEARTBEAT_INTERVAL_MS=0).
  private heartbeatIntervalMs = 0;
  private heartbeatTimer?: NodeJS.Timeout;
  private heartbeatSeq = 0;
  private heartbeatInFlight?: Promise<void>;
  private heartbeatConsecutiveFailures = 0;
  /** Kept so heartbeats can report the same readiness /readyz reports. */
  private readonly readinessCheckFn?: () => boolean | Promise<boolean>;
  private readonly unsubscribers: UnsubscribeFn[] = [];
  // Bit model (sprint-324, Phase 2): lifecycle hooks capability profiles can register into. Startup
  // hooks run at the very start of start() (before the HTTP listener binds, preserving the historical
  // "connect before listen" ordering); shutdown hooks run early in close() (before the unsubscribe
  // loop, matching the prior hand-rolled teardown order).
  private readonly startupHooks: Array<(port: number, host: string) => void | Promise<void>> = [];
  private readonly shutdownHooks: Array<(reason: string) => void | Promise<void>> = [];

  // ---------- Bit model: MCP control-plane state (folded down from McpServer) ----------
  /** The Bit's effective MCP exposure; undefined means the transport is not wired. */
  protected mcpExposure?: McpExposure;
  /** MCP SDK 2.0: Tool/resource/prompt registrations stored in Maps. Server instances created per-request. */
  private readonly registeredTools: Map<string, { description: string; schema: any; handler: (args: any, extra?: any) => Promise<CallToolResult>; scopes?: string[] }> = new Map();
  private readonly registeredResources: Map<string, { name: string; description: string; handler: (uri: string, extra?: any) => Promise<ReadResourceResult> }> = new Map();
  private readonly registeredPrompts: Map<string, { description: string; args: { name: string; description?: string; required?: boolean }[]; handler: (name: string, args: Record<string, string>, extra?: any) => Promise<GetPromptResult> }> = new Map();
  // Just-in-Time Context Provisioning (sprint-328): packs contributed by this Bit + the bindings that
  // declare when each pack is relevant (by tool / task / eventType). Exposed via getContextProvider()
  // and advertised additively on the MCP registration event so the tool-gateway can resolve them.
  private readonly registeredContextPacks: Map<string, ContextPack> = new Map();
  private readonly registeredContextBindings: ContextBinding[] = [];

  // Debug Message Deduplication (Story 2): In-memory cache to prevent duplicate debug updates.
  // Key format: ${originalCorrelationId}:${serviceName}:${messageType}
  // Value: timestamp when message was sent
  private readonly debugMessageCache: Map<string, number> = new Map();
  private debugCacheCleanupInterval?: NodeJS.Timeout;

  // Sprint 377: Feedback middleware for long-running task progress
  private feedbackMiddleware?: FeedbackMiddleware;

  /**
   * Creates an instance of BaseServer.
   * @param opts - Configuration options for the server.
   */
  constructor(opts: BaseServerOptions = {}) {
    this.app = express();
    this.app.use(express.json());
    this.serviceName = opts.serviceName || process.env.SERVICE_NAME || 'service';

    // Build typed config once for the server lifetime
    this.config = buildConfig(process.env, opts.configOverrides || {});
    // Initialize tracing (no-op if disabled)
    try { initializeTracing(this.serviceName); } catch { /* ignore */ }
    // Set global logger service name and create a pre-configured logger
    Logger.setServiceName(this.serviceName);
    this.logger = new Logger(this.config.logLevel);
    // Expose logger (and config/service) via app.locals for downstream access
    (this.app as any).locals = this.app.locals || {};
    (this.app as any).locals.logger = this.logger;
    (this.app as any).locals.config = this.config;
    (this.app as any).locals.serviceName = this.serviceName;

    // Allow service implementation to assert required config
    if (typeof opts.validateConfig === 'function') {
      opts.validateConfig(this.config);
    }

    // Initialize resources (defaults + overrides)
    this.resourceManagers = this.buildResourceManagers(opts.resources || {});
    this.resources = {} as ResourceInstances;
    (this.app as any).locals.resources = this.resources;
    this.initializeResources();
    this.registerSignalHandlers();

    // In test environments (e.g., Jest), SIGTERM/SIGINT may never fire.
    // Register best-effort cleanup hooks so open handles (subscribers, timers) don't keep the process alive.
    const isJest = Boolean((global as any).jest || process.env.JEST_WORKER_ID);
    if (isJest) {
      const shutdownOnExit = async (_code?: number) => {
        try { await this.close('process-exit'); } catch { /* ignore */ }
      };
      // beforeExit gives the runtime a chance to finish pending promises
      process.once('beforeExit', shutdownOnExit as any);
      process.once('exit', shutdownOnExit as any);
    }

    this.readinessCheckFn = opts.readinessCheck;
    this.registerHealth(opts.healthPaths, opts.readinessCheck, opts.registerRootRoute !== false);

    if (typeof opts.setup === 'function') {
      opts.setup(this.app, this.config, this.resources);
    }

    // Bit model: fold the MCP control plane into the base abstraction. The MCP Server is always
    // constructed (cheap, in-memory) but the HTTP transport + self-registration are only wired when
    // exposure is set, so a plain Bit behaves exactly like the legacy BaseServer until promoted.
    this.initializeMcp(opts);

    // Sprint 377: Initialize feedback middleware for long-running task progress
    const progressEnabled = this.config.progressEnabled !== false; // Default: true
    const progressUseCustom = this.config.progressUseCustom === true; // Default: false (Phase 1)
    if (progressEnabled) {
      this.feedbackMiddleware = new FeedbackMiddleware(
        {
          getLogger: () => this.logger,
          publish: this.publishEvent.bind(this),
        },
        {
          enabled: progressEnabled,
          useCustomMessages: progressUseCustom,
          initialThresholdMs: this.config.progressInitialThresholdMs || 2000,
          updateIntervalMs: this.config.progressUpdateIntervalMs || 5000,
          timeoutThresholdMs: this.config.progressTimeoutThresholdMs || 30000,
        }
      );
    }

    // Bit model (sprint-324, Phase 2): compose the declared capability profiles over this Bit and
    // enforce the architecture.yaml profile: -> mixin contract, so declared intent cannot diverge
    // from runtime capability. Runs after initializeMcp so profiles may register bit.* control-plane
    // tools (e.g. bit.llm.*) onto an already-initialized MCP server.
    this.bootstrapProfiles();

    // Start debug message cache cleanup interval (Story 2)
    const cleanupIntervalMs = 60000; // 1 minute
    this.debugCacheCleanupInterval = setInterval(() => {
      this.cleanupDebugMessageCache();
    }, cleanupIntervalMs);
  }

  /** Returns the underlying Express app instance */
  getApp(): Express {
    return this.app;
  }

  /**
   * Returns the full, validated service config object.
   * Overload 1 (public): getConfig() -> IConfig
   * Overload 2 (protected): getConfig<T>(name, opts?) -> fetches a single env-backed config value
   */
  public getConfig(): IConfig;
  public getConfig<T = string>(name: string, opts?: EnvGetOptions<T>): T;
  getConfig(nameOrNothing?: any, opts?: EnvGetOptions<any>): any {
    if (typeof nameOrNothing === 'string') {
      return this.readEnvValue(nameOrNothing, opts, true);
    }
    return this.config;
  }

  /**
   * Convenience accessor for secret-backed values. For phase 1, this simply reads
   * from process.env just like getConfig(name), because Cloud Run maps secrets to
   * environment variables at runtime.
   * Throws if required and missing.
   */
  protected getSecret<T = string>(name: string, opts?: EnvGetOptions<T>): T {
    // Do NOT use class defaults for secrets.
    return this.readEnvValue(name, opts, false);
  }

  /** Internal helper to read an env var with basic required/default handling */
  private readEnvValue<T = string>(name: string, opts?: EnvGetOptions<T>, useClassDefaults: boolean = true): T {
    const key = String(name || '').trim();
    if (!key) throw new Error('config_key_required');
    const raw = process.env[key];
    const has = typeof raw === 'string' && raw.length > 0;
    const required = opts?.required !== false;
    if (!has) {
      if (opts && 'default' in (opts as any)) return (opts as any).default as T;
      if (useClassDefaults) {
        const Ctor = this.constructor as typeof Bit;
        const clsDefaults = (Ctor && (Ctor as any).CONFIG_DEFAULTS) as Record<string, any> | undefined;
        if (clsDefaults && Object.prototype.hasOwnProperty.call(clsDefaults, key)) {
          const dv = clsDefaults[key];
          // If a parser is provided and the default is a string, allow parsing; otherwise, return as-is
          if (opts?.parser && typeof dv === 'string') return opts.parser(dv) as T;
          return dv as T;
        }
      }
      if (required) {
        const svc = this.serviceName || process.env.SERVICE_NAME || 'service';
        throw new Error(`[${svc}] Missing required configuration: ${key}`);
      }
      return undefined as unknown as T;
    }
    if (opts?.parser) return opts.parser(raw!);
    return raw as unknown as T;
  }

  /** Returns the server's service-scoped logger */
  public getLogger(): Logger {
    return this.logger;
  }

  /** Returns OpenTelemetry tracer if tracing is enabled */
  protected getTracer() {
    return getTracer();
  }

  /** Starts the HTTP server on the given port and optional host */
  async start(port: number, host = '0.0.0.0'): Promise<void> {
    // Bit model: run profile-registered startup hooks first (e.g. McpClientProfile's gateway
    // connect / registry-watcher dance), preserving the prior "connect before listen" ordering.
    for (const fn of this.startupHooks) {
      await fn(port, host);
    }
    this.app.locals.port = port;
    await new Promise<void>((resolve) => {
      // Sprint 74 (BL-003): keep the listener so close() can stop it. Before, the return value was
      // dropped and the open server kept the process alive after close().
      this.bitHttpServer = this.app.listen(port, host, () => resolve());
    });
    this.logger.info('listening', { host, port });
    // Bit model: self-publish the MCP registration once listening, when the control plane is enabled.
    if (this.isMcpEnabled()) {
      await this.publishRegistration();
    }
    // Sprint 70 (BL-003): announce startup after registration so both discovery paths see the same
    // endpoint. Flag-gated and fail-open; never blocks or fails startup.
    await this.publishLifecycleStarted();
  }

  /**
   * Sprint 70: publish internal.bit.started.v1 once per process (flag-gated, fail-open, idempotent).
   * Bit.start() calls this after publishRegistration(). Subclasses that override start() with their
   * own listener and never call super.start() (e.g. api-gateway) MUST call this once listening, right
   * after publishRegistration(); otherwise tool-orchestrator never sees the Bit on the lifecycle path
   * and close() does not publish stopped.
   */
  protected async publishLifecycleStarted(): Promise<void> {
    this.lifecycleStartedAt = Date.now();
    // Sprint 71: resolved before `started` is built so it can advertise heartbeatIntervalMs.
    if (!this.heartbeatTimer) this.heartbeatIntervalMs = this.resolveHeartbeatIntervalMs();
    if (!this.lifecycleStartedPublished) {
      this.lifecycleStartedPublished = await this.publishBitLifecycleEvent('started');
    }
    // Started here (not in start()) so Bits that override start() get heartbeats too (Sprint 70
    // LEARN-001). Runs even if `started` failed to publish: heartbeats are how tool-orchestrator can
    // still notice the Bit (BL-013 self-healing).
    this.startHeartbeat();
  }

  /** Heartbeat period in ms, or 0 when heartbeats are off (flag off or BIT_HEARTBEAT_INTERVAL_MS=0). */
  private resolveHeartbeatIntervalMs(): number {
    if (!features.enabled(FF_BIT_LIFECYCLE_EVENTS)) return 0;
    return readNumericSetting(BIT_HEARTBEAT_INTERVAL_MS, process.env, this.logger);
  }

  /** Sprint 71 (BL-005): start the heartbeat timer once per process (no-op when off or shutting down). */
  private startHeartbeat(): void {
    if (this.heartbeatTimer || this.shutdownBound || this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => this.beat(), this.heartbeatIntervalMs);
    // Never keep the process alive just to heartbeat.
    this.heartbeatTimer.unref?.();
    this.logger.info('bit_lifecycle.heartbeat_started', {
      intervalMs: this.heartbeatIntervalMs,
      instanceId: this.lifecycleInstanceId,
    });
  }

  /**
   * One heartbeat tick. Skipped while the previous publish is still in flight (a stalled bus must not
   * pile up publishes) and once shutdown began. Never throws: publishBitLifecycleEvent is fail-open.
   */
  private beat(): void {
    if (this.heartbeatInFlight || this.shutdownBound) return;
    this.heartbeatInFlight = this.publishBitLifecycleEvent('heartbeat')
      .then(() => undefined, () => undefined)
      .finally(() => { this.heartbeatInFlight = undefined; });
  }

  /**
   * Stop heartbeating and wait for an in-flight heartbeat to settle (bounded by the publish timeout),
   * so no heartbeat from this process can be published after `stopped`.
   */
  private async stopHeartbeat(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    if (this.heartbeatInFlight) await this.heartbeatInFlight;
  }

  /**
   * Liveness self-assessment for heartbeats, from the same readinessCheck that drives /readyz:
   * healthy when it passes or is absent, degraded when it returns false, unhealthy when it throws or
   * does not answer within the lifecycle publish timeout.
   */
  private async computeHeartbeatHealth(timeoutMs: number): Promise<BitHeartbeatHealth> {
    const check = this.readinessCheckFn;
    if (typeof check !== 'function') return 'healthy';
    let timer: NodeJS.Timeout | undefined;
    try {
      const ok = await Promise.race([
        Promise.resolve().then(() => check()),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('readiness check timed out')), timeoutMs);
        }),
      ]);
      return ok ? 'healthy' : 'degraded';
    } catch {
      return 'unhealthy';
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Public, idempotent shutdown to release resources and unsubscribe from message bus.
   * Safe to call multiple times.
   */
  public async close(reason: string = 'manual'): Promise<void> {
    if (this.shutdownBound) return; // idempotent
    this.shutdownBound = true;
    this.logger.info('base_server.shutdown.start', { reason });

    // Sprint 71 (BL-005): stop heartbeats before anything else, and before `stopped` is published, so
    // tool-orchestrator never receives a heartbeat from this instance after its stop.
    await this.stopHeartbeat();

    // Sprint 70 (BL-003): announce shutdown FIRST, while the message bus is still available
    // (shutdown hooks and resource teardown follow). Only paired with a published 'started' so a Bit
    // that never started (e.g. test fixtures closed on process exit) emits nothing. Fail-open.
    if (this.lifecycleStartedPublished) {
      await this.publishBitLifecycleEvent('stopped', {
        reason,
        graceful: !/error|exception|fatal|crash/i.test(reason),
        ...(this.lifecycleStartedAt !== undefined && { uptime: Date.now() - this.lifecycleStartedAt }),
      });
    }

    // Sprint 74 (BL-003): stop accepting HTTP connections now, after `stopped` is announced and before
    // resources are torn down. Open requests get until the end of close() to finish (see below).
    const httpClosed = this.beginHttpServerClose();

    // Story 2: Clear debug message cache cleanup interval
    if (this.debugCacheCleanupInterval) {
      clearInterval(this.debugCacheCleanupInterval);
      this.debugCacheCleanupInterval = undefined;
    }

    // Bit model: run profile-registered shutdown hooks first (e.g. McpClientProfile manager.shutdown
    // + registry-watcher stop), matching the prior hand-rolled teardown order (before unsubscribe).
    for (const fn of this.shutdownHooks.splice(0)) {
      try {
        await fn(reason);
      } catch (e: any) {
        this.logger.warn('bit.shutdown_hook.error', { error: e?.message || String(e) });
      }
    }
    // Attempt to unsubscribe from any message subscriptions first
    for (const fn of this.unsubscribers.splice(0)) {
      try {
        await fn();
        this.logger.info('base_server.unsubscribe.ok');
      } catch (e: any) {
        this.logger.warn('base_server.unsubscribe.error', { error: e?.message || String(e) });
      }
    }
    const keys = Object.keys(this.resourceManagers);
    for (const k of [...keys].reverse()) {
      const mgr = this.resourceManagers[k];
      const inst = (this.resources as any)[k];
      try {
        await Promise.resolve(mgr.shutdown(inst));
        this.logger.info('base_server.resource.shutdown.ok', { key: k });
      } catch (e: any) {
        this.logger.warn('base_server.resource.shutdown.error', { key: k, error: e?.message || String(e) });
      }
    }
    try { await shutdownTracing(); } catch {}
    await this.finishHttpServerClose(httpClosed);
  }

  /**
   * Sprint 74 (BL-003): first half of the HTTP shutdown. Stops accepting new connections and drops
   * idle keep-alive ones. Returns a promise that resolves when the listener has closed, or undefined
   * when there is no real listener (never started, a subclass with its own server, or a test stub).
   */
  private beginHttpServerClose(): Promise<void> | undefined {
    const server = this.bitHttpServer;
    this.bitHttpServer = undefined;
    if (!server || !server.listening) return undefined;
    const closed = new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    try { server.closeIdleConnections?.(); } catch { /* ignore */ }
    // Kept for finishHttpServerClose(), which may have to destroy what is still open.
    (closed as any).server = server;
    return closed;
  }

  /**
   * Sprint 74 (BL-003): second half. Waits up to HTTP_CLOSE_GRACE_MS for open requests to finish,
   * then destroys the remaining connections so the listener cannot keep the process alive.
   */
  private async finishHttpServerClose(closed: Promise<void> | undefined): Promise<void> {
    if (!closed) return;
    const server = (closed as any).server as HttpServer;
    let timer: NodeJS.Timeout | undefined;
    const graceful = await Promise.race([
      closed.then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), HTTP_CLOSE_GRACE_MS); }),
    ]);
    if (timer) clearTimeout(timer);
    if (!graceful) {
      try { server.closeAllConnections?.(); } catch { /* ignore */ }
      await closed;
    }
    this.logger.info('base_server.http.closed', { graceful });
  }

  /**
   * Sprint 74 (BL-003): what the signal handlers run. close(), then exit, so `docker stop` ends within
   * the grace period instead of in SIGKILL after it. Exit code 0 after a complete close(); exit code 1
   * when close() throws or is still running after BIT_SHUTDOWN_TIMEOUT_MS (default 8 s). A second
   * signal while this runs is ignored: it must not repeat close() or exit before the first finishes.
   * close() itself never exits, so bit.shutdown, tests and embedding code keep their behaviour.
   */
  protected shutdownAndExit(reason: string): Promise<void> {
    if (this.signalShutdown) {
      this.logger.warn('base_server.shutdown.signal_ignored', { reason });
      return this.signalShutdown;
    }
    const startedAt = Date.now();
    const timeoutMs = readNumericSetting(BIT_SHUTDOWN_TIMEOUT_MS, process.env, this.logger);
    let finished = false;
    const deadline = setTimeout(() => {
      if (finished) return;
      finished = true;
      this.logger.error('base_server.shutdown.timeout', { reason, timeoutMs });
      this.exitProcess(1);
    }, timeoutMs);
    this.signalShutdown = (async () => {
      let code = 0;
      try {
        await this.close(reason);
      } catch (e: any) {
        code = 1;
        this.logger.error('base_server.shutdown.error', { reason, error: e?.message || String(e) });
      }
      if (finished) return; // the deadline already exited
      finished = true;
      clearTimeout(deadline);
      this.logger.info('base_server.shutdown.complete', { reason, code, durationMs: Date.now() - startedAt });
      this.exitProcess(code);
    })();
    return this.signalShutdown;
  }

  /**
   * Ends the process after a signal shutdown. A no-op under Jest, where many Bits share one process
   * and an exit would kill the test run; tests override this method to observe the exit code.
   */
  protected exitProcess(code: number): void {
    if ((global as any).jest || process.env.JEST_WORKER_ID) return;
    process.exit(code);
  }

  /**
   * Protected accessor for realized resources by name.
   * Usage: extend BaseServer and call this.getResource<T>('resourceName').
   * Returns undefined if the resource is not initialized yet or missing.
   */
  protected getResource<T>(name: string): T | undefined {
    const n = String(name || '').trim();
    if (!n) return undefined;
    return (this.resources as any)[n] as T | undefined;
  }

  // ==========================================================================
  // Bit model (sprint-324, Phase 2): capability composition (mixins over Bit).
  // Profiles register lifecycle hooks and tools at bootstrap; the declared
  // architecture.yaml profile: is enforced against the applied mixins.
  // ==========================================================================

  /**
   * Register a startup hook (Bit model). Runs at the very start of start(), before the HTTP listener
   * binds. Used by capability profiles (e.g. McpClientProfile) to perform their connect choreography
   * with the same ordering the services previously hand-rolled.
   */
  public onStartup(fn: (port: number, host: string) => void | Promise<void>): void {
    this.startupHooks.push(fn);
  }

  /**
   * Register a shutdown hook (Bit model). Runs early in close(), before the unsubscribe loop, so a
   * profile can tear down its own resources (e.g. MCP client manager) in the historical order.
   */
  public onShutdown(fn: (reason: string) => void | Promise<void>): void {
    this.shutdownHooks.push(fn);
  }

  /**
   * Resolve the Bit's declared capability profile from architecture.yaml. Precedence:
   * services.<name>.profile > defaults.services.profile > 'core'. Unlisted Bits (test fixtures)
   * resolve to 'core'.
   */
  protected resolveProfile(): string {
    try {
      const arch = (this.constructor as any).loadArchitectureYaml?.() || undefined;
      const svcNode = arch?.services?.[this.serviceName];
      const defaults = arch?.defaults?.services;
      return String(svcNode?.profile || defaults?.profile || 'core');
    } catch {
      return 'core';
    }
  }

  /**
   * Compose the capability profiles applied to this Bit's class (and ancestors) and enforce the
   * declared profile: -> mixin contract. An unknown profile value or a missing required mixin fails
   * fast with a clear error, so declared intent cannot diverge from runtime capability (ADR-002).
   */
  protected bootstrapProfiles(): void {
    const applied = collectProfiles(this.constructor as Function);
    const declared = this.resolveProfile();
    enforceProfileContract(declared, applied, this.serviceName);
    for (const profile of applied) {
      try {
        profile.install(this as any);
        this.logger.info('bit.profile.installed', { profile: profile.name });
      } catch (e: any) {
        this.logger.error('bit.profile.install_error', { profile: profile.name, error: e?.message || String(e) });
        throw e;
      }
    }
  }

  // ---------- Protected helpers: HTTP and Message subscription ----------

  /**
   * Register an HTTP endpoint on the internal Express app.
   * Overloads:
   * - onHTTPRequest(path, handler)
   * - onHTTPRequest({ path, method }, handler)
   */
  protected onHTTPRequest(path: string, handler: RequestHandler): void;
  protected onHTTPRequest(cfg: { path: string; method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' }, handler: RequestHandler): void;
  protected onHTTPRequest(arg1: string | { path: string; method?: string }, handler: RequestHandler): void {
    const cfg = typeof arg1 === 'string' ? { path: arg1, method: 'GET' } : { path: arg1.path, method: (arg1.method || 'GET').toUpperCase() };
    const method = String(cfg.method || 'GET').toUpperCase();
    const path = cfg.path;
    const app: any = this.app as any;
    const methodFn = (method === 'GET' ? app.get :
      method === 'POST' ? app.post :
      method === 'PUT' ? app.put :
      method === 'DELETE' ? app.delete :
      method === 'PATCH' ? app.patch : app.get).bind(app);
    this.logger.info('base_server.http.register', { service: this.serviceName, method, path });
    methodFn(path, (req: Request, res: Response, next: any) => {
      // req.body is already parsed by the global express.json() middleware in constructor.
      handler(req, res, next);
    });
  }

  /**
   * Subscribe to a message destination (topic/subject) using the message-bus abstraction.
   *
   * Hierarchical Timeout Strategy:
   * To prevent zombie executions, timeouts are coordinated across layers:
   * 1. Event/Bus (QoS): recommended 90,000ms (90s) - controlled by qos.maxResponseMs
   * 2. Application (LLM Bot): recommended 75,000ms (75s)
   * 3. Infrastructure (MCP Proxy): recommended 60,000ms (60s)
   *
   * Overloads:
   * - onMessage(destination, handler, options?)
   * - onMessage({ destination, queue, ack }, handler)
   */
  // Generic overloads: deliver parsed JSON object of type T to handler
  protected async onMessage<T = any>(
    destination: string,
    handler: (data: T, attributes: AttributeMap, ctx: { ack: () => Promise<void>; nack: (requeue?: boolean) => Promise<void> }) => Promise<void> | void,
    options?: SubscribeOptions & { idempotency?: SubscriptionIdempotencyConfig }
  ): Promise<void>;
  protected async onMessage<T = any>(
    cfg: { destination: string; queue?: string; ack?: 'auto' | 'explicit' },
    handler: (data: T, attributes: AttributeMap, ctx: { ack: () => Promise<void>; nack: (requeue?: boolean) => Promise<void> }) => Promise<void> | void,
    options?: SubscribeOptions & { idempotency?: SubscriptionIdempotencyConfig }
  ): Promise<void>;
  protected async onMessage<T = any>(
    arg1: string | { destination: string; queue?: string; ack?: 'auto' | 'explicit' },
    handler: (data: T, attributes: AttributeMap, ctx: { ack: () => Promise<void>; nack: (requeue?: boolean) => Promise<void> }) => Promise<void> | void,
    options?: SubscribeOptions & { idempotency?: SubscriptionIdempotencyConfig }
  ): Promise<void> {
    const skipSubscribe = process.env.MESSAGE_BUS_DISABLE_SUBSCRIBE === '1';
    if (skipSubscribe) {
      this.logger.debug('base_server.message.subscribe.skipped_by_env');
      return;
    }
    const cfg = typeof arg1 === 'string' ? { destination: arg1, queue: undefined as string | undefined, ack: undefined as any } : arg1;
    const subject = `${this.config.busPrefix || ''}${cfg.destination}`;
    const queue = (options && options.queue) || cfg.queue || this.serviceName;
    const ack = (options && options.ack) || cfg.ack || 'explicit';

    const subscriber = createMessageSubscriber();
    this.logger.info('base_server.message.subscribe.start', { subject, queue });

    // Helper to extract EventContext from message data
    // This function never throws - it gracefully handles malformed data
    const extractEventContext = (parsed: any): EventContext => {
      const eventCtx: EventContext = {};

      try {
        // Handle null/undefined parsed data
        if (!parsed || typeof parsed !== 'object') {
          this.logger.debug('base_server.message.context.malformed_data', { subject });
          return eventCtx;
        }

        // Extract correlationId (required for distributed tracing)
        if (parsed.correlationId && typeof parsed.correlationId === 'string') {
          eventCtx.correlationId = parsed.correlationId;
        } else {
          // Log missing correlationId at debug level (not a critical error)
          this.logger.debug('base_server.message.context.missing_correlation_id', { subject, type: parsed.type });
        }

        // Extract traceId (OpenTelemetry trace ID)
        if (parsed.traceId && typeof parsed.traceId === 'string') {
          eventCtx.traceId = parsed.traceId;
        }

        // Extract sessionId (user session identifier)
        if (parsed.metadata?.sessionId && typeof parsed.metadata.sessionId === 'string') {
          eventCtx.sessionId = parsed.metadata.sessionId;
        }

        // Extract userId (from identity.user.id)
        if (parsed.identity?.user?.id && typeof parsed.identity.user.id === 'string') {
          eventCtx.userId = parsed.identity.user.id;
        }

        // Extract requestId (HTTP request identifier)
        if (parsed.metadata?.requestId && typeof parsed.metadata.requestId === 'string') {
          eventCtx.requestId = parsed.metadata.requestId;
        }

        // Extract stage (reactive agent loop stage from routing)
        if (parsed.routing?.stage && typeof parsed.routing.stage === 'string') {
          eventCtx.stage = parsed.routing.stage;
        }
      } catch (e: any) {
        // Never throw - gracefully degrade to empty context
        this.logger.debug('base_server.message.context.extraction_error', {
          subject,
          error: e?.message || String(e)
        });
      }

      return eventCtx;
    };

    try {
      const unsubscribe = await subscriber.subscribe(
        subject,
        async (data, attributes, ctx) => {
          try {
            const tracer = this.getTracer();
            if (tracer) {
              const spanOptions: any = {};
              // Tracer logic: Force sampling if qos.tracer is true
              if ((data as any)?.qos?.tracer) {
                spanOptions.attributes = { 'bb.qos.tracer': true };
                // OpenTelemetry hint for sampling
                spanOptions.kind = api.SpanKind.CONSUMER;
              }

              await startActiveSpan(`msg ${subject}`, spanOptions, async () => {
                // Assume JSON payloads: parse Buffer/string into object for typed handler
                const parsed = JSON.parse((data as any)?.toString('utf8')) as T;

                // Tracer logging: Log full event on reception if qos.tracer is true
                if ((parsed as any)?.qos?.tracer) {
                  this.logger.debug('base_server.message.tracer.receive', { subject, event: parsed });
                }

                // Sprint 1: Distributed Idempotency Check (opt-in via config or subscription options)
                // Check for duplicate message using Redis before processing
                const idempotencyEnabled = this.config.redisIdempotencyEnabled || (options as any)?.idempotency?.enabled;
                if (idempotencyEnabled && this.resources.redis) {
                  const correlationId = (parsed as any)?.correlationId;
                  // Sprint 72: an explicit idempotencyKey attribute wins (same rule as message-bus dedupe).
                  const idempotencyId = resolveIdempotencyId(parsed, attributes as Record<string, unknown> | undefined);
                  if (idempotencyId) {
                    // Extract idempotency hints from message and merge with subscription config
                    const messageHints = extractIdempotencyHints(parsed);
                    const subscriptionConfig = (options as any)?.idempotency as SubscriptionIdempotencyConfig | undefined;
                    const mergedConfig = mergeIdempotencyConfig(
                      messageHints,
                      subscriptionConfig,
                      this.config.redisIdempotencyDefaultTtlSeconds
                    );

                    const idempotencyConfig: IdempotencyConfig = {
                      topic: cfg.destination,
                      correlationId: idempotencyId,
                      source: this.serviceName,
                      ...mergedConfig,
                    };

                    const result = await checkIdempotency(
                      this.resources.redis as RedisClientType,
                      idempotencyConfig,
                      this.logger
                    );

                    if (result.isDuplicate) {
                      // Message is a duplicate - acknowledge and skip processing
                      this.logger.info('base_server.message.idempotency.duplicate_skipped', {
                        subject,
                        correlationId,
                        idempotencyId,
                        key: result.key,
                      });
                      await ctx.ack();
                      return; // Skip handler execution
                    }
                  }
                }

                // Extract EventContext and wrap handler execution
                const eventCtx = extractEventContext(parsed);
                const handlerPromise = runWithEventContext(eventCtx, () =>
                  Promise.resolve(handler(parsed, attributes, ctx))
                );
                const maxResponseMs = (parsed as any)?.qos?.maxResponseMs;

                if (typeof maxResponseMs === 'number' && maxResponseMs > 0) {
                  const timeoutPromise = new Promise((_, reject) => {
                    setTimeout(() => {
                      reject(new Error(`BB_QOS_TIMEOUT: Processing exceeded ${maxResponseMs}ms`));
                    }, maxResponseMs);
                  });

                  try {
                    await Promise.race([handlerPromise, timeoutPromise]);
                  } catch (e: any) {
                    if (e.message?.startsWith('BB_QOS_TIMEOUT')) {
                      this.logger.warn('base_server.message.qos.timeout', {
                        subject,
                        correlationId: (parsed as any)?.correlationId,
                        maxResponseMs
                      });
                      // Finalize as error if possible
                      const errEntry = {
                        source: this.serviceName,
                        message: e.message,
                        fatal: true,
                        at: new Date().toISOString()
                      };
                      if ((parsed as any).errors) {
                        (parsed as any).errors.push(errEntry);
                      } else {
                        (parsed as any).errors = [errEntry];
                      }
                      // Note: We don't throw here to allow catch block below to handle it as a normal (but logged) error
                      // or we could throw to trigger the error logging.
                      throw e;
                    }
                    throw e;
                  }
                } else {
                  await handlerPromise;
                }
              });
            } else {
              const parsed = JSON.parse((data as any)?.toString('utf8')) as T;

              // Tracer logging: Log full event on reception if qos.tracer is true
              if ((parsed as any)?.qos?.tracer) {
                this.logger.debug('base_server.message.tracer.receive', { subject, event: parsed });
              }

              // Sprint 1: Distributed Idempotency Check (opt-in via config or subscription options)
              // Check for duplicate message using Redis before processing
              const idempotencyEnabled = this.config.redisIdempotencyEnabled || (options as any)?.idempotency?.enabled;
              if (idempotencyEnabled && this.resources.redis) {
                const correlationId = (parsed as any)?.correlationId;
                // Sprint 72: an explicit idempotencyKey attribute wins (same rule as message-bus dedupe).
                const idempotencyId = resolveIdempotencyId(parsed, attributes as Record<string, unknown> | undefined);
                if (idempotencyId) {
                  // Extract idempotency hints from message and merge with subscription config
                  const messageHints = extractIdempotencyHints(parsed);
                  const subscriptionConfig = (options as any)?.idempotency as SubscriptionIdempotencyConfig | undefined;
                  const mergedConfig = mergeIdempotencyConfig(
                    messageHints,
                    subscriptionConfig,
                    this.config.redisIdempotencyDefaultTtlSeconds
                  );

                  const idempotencyConfig: IdempotencyConfig = {
                    topic: cfg.destination,
                    correlationId: idempotencyId,
                    source: this.serviceName,
                    ...mergedConfig,
                  };

                  const result = await checkIdempotency(
                    this.resources.redis as RedisClientType,
                    idempotencyConfig,
                    this.logger
                  );

                  if (result.isDuplicate) {
                    // Message is a duplicate - acknowledge and skip processing
                    this.logger.info('base_server.message.idempotency.duplicate_skipped', {
                      subject,
                      correlationId,
                      idempotencyId,
                      key: result.key,
                    });
                    await ctx.ack();
                    return; // Skip handler execution
                  }
                }
              }

              // Extract EventContext and wrap handler execution
              const eventCtx = extractEventContext(parsed);
              const handlerPromise = runWithEventContext(eventCtx, () =>
                Promise.resolve(handler(parsed, attributes, ctx))
              );
              const maxResponseMs = (parsed as any)?.qos?.maxResponseMs;

              if (typeof maxResponseMs === 'number' && maxResponseMs > 0) {
                const timeoutPromise = new Promise((_, reject) => {
                  setTimeout(() => {
                    reject(new Error(`BB_QOS_TIMEOUT: Processing exceeded ${maxResponseMs}ms`));
                  }, maxResponseMs);
                });

                try {
                  await Promise.race([handlerPromise, timeoutPromise]);
                } catch (e: any) {
                  if (e.message?.startsWith('BB_QOS_TIMEOUT')) {
                    this.logger.warn('base_server.message.qos.timeout', {
                      subject,
                      correlationId: (parsed as any)?.correlationId,
                      maxResponseMs
                    });
                    const errEntry = {
                      source: this.serviceName,
                      message: e.message,
                      fatal: true,
                      at: new Date().toISOString()
                    };
                    if ((parsed as any).errors) {
                      (parsed as any).errors.push(errEntry);
                    } else {
                      (parsed as any).errors = [errEntry];
                    }
                    throw e;
                  }
                  throw e;
                }
              } else {
                await handlerPromise;
              }
            }
          } catch (e: any) {
            // Conservative default: ack to prevent redelivery storms; handlers may call nack themselves
            this.logger.error('base_server.message.handler_error', { subject, error: e?.message || String(e) });
            try { await ctx.ack(); } catch {}
          }
        },
        { ...(options || {}), queue, ack }
      );
      this.unsubscribers.push(unsubscribe);
      this.logger.info('base_server.message.subscribe.ok', { subject, queue });
    } catch (e: any) {
      this.logger.error('base_server.message.subscribe.error', { subject, error: e?.message || String(e) });
    }
  }

  /** Build combined resource managers: defaults overlaid with provided ones. */
  private buildResourceManagers(overrides: Record<string, ResourceManager<any>>): Record<string, ResourceManager<any>> {
    const defaults: Record<string, ResourceManager<any>> = {
      publisher: new PublisherManager(),
    };
    // Avoid initializing persistence in Jest/CI test runs to prevent lingering async handles
    const isJest = Boolean((global as any).jest || process.env.JEST_WORKER_ID || process.env.NODE_ENV === 'test');
    if (!isJest) {
      // Initialize persistence backend based on PERSISTENCE_DRIVER (default: postgres)
      const persistenceDriver = process.env.PERSISTENCE_DRIVER || 'postgres';

      if (persistenceDriver === 'postgres' || persistenceDriver === 'postgresql') {
        logger.debug('base_server.resources.document_store.init', { driver: persistenceDriver });
        defaults.documentStore = new DocumentStoreManager();
      } else if (persistenceDriver === 'firestore') {
        logger.debug('base_server.resources.firestore.init', { driver: persistenceDriver });
        defaults.firestore = new FirestoreManager();
      } else {
        logger.warn('base_server.resources.unknown_driver', { driver: persistenceDriver });
        throw new Error(
          `Unknown PERSISTENCE_DRIVER: ${persistenceDriver}. Expected: postgres, postgresql, or firestore`,
        );
      }

      // Sprint 1: Initialize Redis for distributed idempotency (opt-in)
      // Redis is initialized if REDIS_URL is configured OR redisIdempotencyEnabled is true
      const redisUrl = process.env.REDIS_URL || this.config.redisUrl;
      const redisEnabled = this.config.redisIdempotencyEnabled || Boolean(redisUrl);

      if (redisEnabled) {
        logger.debug('base_server.resources.redis.init', {
          hasUrl: Boolean(redisUrl),
          idempotencyEnabled: this.config.redisIdempotencyEnabled,
        });
        defaults.redis = new RedisManager();
      } else {
        logger.debug('base_server.resources.redis.skip', {
          message: 'Redis not configured - idempotency layer disabled',
        });
      }
    }
    // Merge: overrides replace defaults by key and can add new keys
    const out: Record<string, ResourceManager<any>> = { ...defaults, ...overrides };
    return out;
  }

  /** Initialize all resources and expose realized instances */
  private initializeResources(): void {
    const keys = Object.keys(this.resourceManagers);
    this.logger.info('base_server.resources.init', { keys });
    const ctx: SetupContext = {
      config: this.config,
      logger: this.logger,
      serviceName: this.serviceName,
      env: { ...process.env },
      app: this.app,
    } as any;
    for (const k of keys) {
      const mgr = this.resourceManagers[k];
      try {
        const inst = mgr.setup(ctx);
        if (inst && typeof (inst as any).then === 'function') {
          // Promise returned — handle async setup
          (inst as any)
            .then((realized: any) => {
              (this.resources as any)[k] = realized;
              this.logger.info('base_server.resource.setup.ok', { key: k });
            })
            .catch((e: any) => {
              this.logger.warn('base_server.resource.setup.error', { key: k, error: e?.message || String(e) });
            });
        } else {
          (this.resources as any)[k] = inst;
          this.logger.info('base_server.resource.setup.ok', { key: k });
        }
      } catch (e: any) {
        this.logger.warn('base_server.resource.setup.error', { key: k, error: e?.message || String(e) });
      }
    }
  }

  /**
   * Register SIGTERM/SIGINT handlers: close() (resources in reverse order), then exit.
   * `on`, not `once`: after a `once` handler has run, a repeated signal would fall through to Node's
   * default and kill the process in the middle of close(). shutdownAndExit() ignores repeats instead,
   * and its deadline bounds a hung shutdown.
   */
  private registerSignalHandlers(): void {
    const handler = (signal: NodeJS.Signals) => {
      // Unified close() for consistent, idempotent teardown, then exit (Sprint 74, BL-003).
      void this.shutdownAndExit(`signal:${signal}`);
    };
    process.on('SIGTERM', handler);
    process.on('SIGINT', handler);
  }

  private buildHealthBody() {
    return {
      status: 'ok',
      service: this.serviceName,
      timestamp: new Date().toISOString(),
      uptimeSec: Math.round(process.uptime()),
    };
  }

  private registerHealth(healthPaths?: string[], readinessCheck?: () => boolean | Promise<boolean>, registerRootRoute = true) {
    let health = '/healthz';
    let ready = '/readyz';
    let live = '/livez';

    if (healthPaths && healthPaths.length > 0) {
      health = healthPaths[0];
      ready = healthPaths[1] || health;
      live = healthPaths[2] || health;
    }

    this.app.get(health, (_req: Request, res: Response) => {
      res.status(200).json(this.buildHealthBody());
    });
    this.app.get(ready, async (_req: Request, res: Response) => {
      try {
        let ok = true;
        if (typeof readinessCheck === 'function') {
          ok = await readinessCheck();
        }
        const body = { ...this.buildHealthBody(), ready: ok } as any;
        res.status(ok ? 200 : 503).json(body);
      } catch (e: any) {
        res.status(503).json({ ...this.buildHealthBody(), ready: false });
      }
    });
    this.app.get(live, (_req: Request, res: Response) => {
      res.status(200).json(this.buildHealthBody());
    });

    // Root route for quick sanity (a Bit that serves its own `/` sets registerRootRoute: false)
    if (registerRootRoute) {
      this.app.get('/', (_req: Request, res: Response) => {
        res.status(200).json({ message: `${this.serviceName} up`, ...this.buildHealthBody() });
      });
    }

    // Default debug endpoint for redacted configuration
    this.app.get('/_debug/config', (_req: Request, res: Response) => {
      try {
        const requiredEnv = Bit.computeRequiredKeysFromArchitecture(this.serviceName);
        res.status(200).json({
          service: this.serviceName,
          config: safeConfig(this.config),
          requiredEnv,
        });
      } catch (e: any) {
        this.logger.warn('debug_config_endpoint_error', { error: e?.message || String(e) });
        res.status(500).json({ error: 'debug_config_unavailable' });
      }
    });
  }

  // ---------- Static helpers: architecture.yaml + env validation ----------

  /**
   * Loads architecture.yaml from common candidate locations.
   * Returns the parsed YAML object or null if not found/failed.
   */
  static loadArchitectureYaml(): any | null {
    try {
      const candidates = [
        path.resolve(process.cwd(), 'architecture.yaml'),
        path.resolve(__dirname, '../../architecture.yaml'),
        path.resolve(__dirname, '../../../architecture.yaml'),
        path.resolve(__dirname, '../../../../architecture.yaml'),
      ];
      for (const p of candidates) {
        if (fs.existsSync(p)) {
          const src = fs.readFileSync(p, 'utf8');
          return yaml.load(src);
        }
      }
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.error('[Bit] Failed to read architecture.yaml:', e?.message || e);
    }
    return null;
  }

  /**
   * Computes required environment variable keys for a given service
   * from architecture.yaml: union(defaults.services.env, service.env, service.secrets)
   */
  static computeRequiredKeysFromArchitecture(serviceName?: string): string[] {
    const svc = serviceName || process.env.SERVICE_NAME || 'service';
    const arch = Bit.loadArchitectureYaml();
    if (!arch) return [];
    const svcNode = arch.services?.[svc] || {};
    const defaults = arch.defaults?.services || {};
    const defEnv = Array.isArray(defaults.env) ? defaults.env.map(String) : [];
    const svcEnv = Array.isArray(svcNode.env) ? svcNode.env.map(String) : [];
    const secrets = Array.isArray(svcNode.secrets) ? svcNode.secrets.map(String) : [];
    return Array.from(new Set<string>([...defEnv, ...svcEnv, ...secrets]));
  }

  /**
   * Ensures all required env keys (as computed from architecture.yaml) are present.
   * Exits the process with code 1 if any are missing.
   * In local development, some keys (Twilio, Discord, etc.) are treated as optional.
   */
  static ensureRequiredEnv(serviceName?: string): void {
    // Exclude runtime-provided keys (e.g., Cloud Run-provided) from required validation
    const runtimeProvided = new Set<string>(['K_REVISION']);

    // In local development, some integrations are optional even if listed in architecture.yaml
    const isLocal = process.env.BITBRAT_ENV === 'local' || !process.env.BITBRAT_ENV;
    const optionalLocally = isLocal ? new Set<string>([
      'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_API_KEY', 'TWILIO_API_SECRET', 'TWILIO_CHAT_SERVICE_SID',
      'DISCORD_BOT_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET',
    ]) : new Set<string>();

    const required = Bit
      .computeRequiredKeysFromArchitecture(serviceName)
      .filter((k) => !runtimeProvided.has(k) && !optionalLocally.has(k));

    if (!required || required.length === 0) return;
    const missing = required.filter((k) => !process.env[k] || String(process.env[k]).trim() === '');
    if (missing.length > 0) {
      // eslint-disable-next-line no-console
      console.error(
        `[${serviceName || process.env.SERVICE_NAME || 'service'}] Missing required environment variables: ${missing.join(', ')}. ` +
          'These should be provided via env configs or Secret Manager in Cloud Run. Check architecture.yaml definitions.'
      );
      process.exit(1);
    }
  }

  /**
   * Protected helper: advance the event to the next routing destination.
   * - Finds the first pending step (status not in OK|SKIP).
   * - If no pending step, falls back to egressDestination when present.
   * - Publishes with standard attributes and emits tracing/logging.
   * - Idempotent per in-memory event instance: subsequent calls are no-ops unless the prior publish failed.
   */
  protected async next(event: InternalEventV2, stepStatus?: RoutingStatus): Promise<void> {
    // Optionally update the current step before dispatching
    if (stepStatus) {
      try { (this as any).updateCurrentStep?.(event, { status: stepStatus }); } catch {}
    }
    const NEXT_MARK = Symbol.for('bb.routing.next.dispatched');
    if ((event as any)[NEXT_MARK]) {
      this.logger.debug('routing.next.idempotent_noop', { correlationId: event?.correlationId });
      return;
    }
    (event as any)[NEXT_MARK] = true;

    // Sprint 36: Clean up progress tracking before publishing response
    // IMPORTANT: Do this BEFORE checking routing slip, so it works for both
    // next-step dispatch AND fallback-to-egress paths
    if (this.feedbackMiddleware) {
      try {
        this.feedbackMiddleware.completeOperation(event.correlationId);
      } catch (feedbackError: any) {
        // Never break routing due to feedback failures
        this.logger.warn('routing.next.feedback_cleanup_failed', {
          error: feedbackError.message,
          correlationId: event.correlationId,
        });
      }
    }

    const slip: RoutingStep[] = Array.isArray(event.routing?.slip) ? (event.routing.slip as RoutingStep[]) : [];
    // Only consider explicitly PENDING steps as dispatch targets. Steps marked ERROR should not be retried here.
    const idxPending = slip.findIndex((s) => s && s.status === 'PENDING');
    // If no pending step, fallback to egress
    if (idxPending < 0) {
      const destRaw = event.egress?.destination;
      const cfg: any = (this as any).getConfig?.() || {};
      const prefix: string = String(cfg.busPrefix || process.env.BUS_PREFIX || '');
      const needsPrefix = (s: string) => !!prefix && !s.startsWith(prefix);
      const dest = destRaw ? (needsPrefix(destRaw) ? `${prefix}${destRaw}` : destRaw) : undefined;
      if (!dest) {
        this.logger.warn('routing.next.no_target', { correlationId: event?.correlationId });
        return;
      }

      // Standardize egress format: update type and mark selected candidate
      const egressEvent = markSelectedCandidate({
        ...event,
        type: 'egress.deliver.v1',
      });

      const pub = createMessagePublisher(dest);
      try {
        const spanOptions: any = {};
        if (egressEvent.qos?.tracer) {
          spanOptions.attributes = { 'bb.qos.tracer': true };
        }

        await startActiveSpan('routing.complete', spanOptions, async () => {
          // Tracer logging: Log full event before publication if qos.tracer is true
          if (egressEvent.qos?.tracer) {
            this.logger.debug('routing.complete.tracer.publish', { dest, event: egressEvent });
          }
          await pub.publishJson(egressEvent, this.buildRoutingAttributes(egressEvent));
        });
      } catch (e) {
        delete (event as any)[NEXT_MARK];
        throw e;
      }
      this.logger.info('routing.next.fallback_egress', { dest, correlationId: event?.correlationId });
      return;
    }

    // Determine which step to dispatch to: always the first pending step
    const step = slip[idxPending] as RoutingStep;
    // Minimal mutation for observability on the step we're dispatching to
    step.startedAt = step.startedAt || new Date().toISOString();
    // attempt is 0-based per contract
    step.attempt = (typeof step.attempt === 'number' ? step.attempt : -1) + 1;
    const subjectRaw = (step.nextTopic) as string;
    const cfg: any = (this as any).getConfig?.() || {};
    const prefix: string = String(cfg.busPrefix || process.env.BUS_PREFIX || '');
    const needsPrefix = (s: string) => !!prefix && !s.startsWith(prefix);
    const subject = subjectRaw ? (needsPrefix(subjectRaw) ? `${prefix}${subjectRaw}` : subjectRaw) : '';
    if (!subject) {
      this.logger.warn('routing.next.step_missing_subject', { correlationId: event?.correlationId });
      return;
    }
    const pub = createMessagePublisher(subject);

    // Sprint 371: Send debug progress update before publishing
    if (event.qos?.tracer && event.metadata?.debug?.enabled) {
      try {
        const debugChannel = event.metadata.debug.feedbackChannel;
        const connector = event.ingress?.connector || 'slack';

        // Determine current and next step names
        const currentStepId = step.id || 'unknown';
        const nextStepId = slip[idxPending + 1]?.id || 'egress';

        // Build progress update message
        const progressUpdate = `⚙️ **Stage: ${event.routing?.stage || 'unknown'}**\n` +
          `📍 Step: \`${currentStepId}\` → \`${nextStepId}\`\n` +
          `🔗 Topic: \`${subject}\``;

        await this.sendDebugUpdate(debugChannel, connector, progressUpdate, event.correlationId, 'progress');

        this.logger.debug('routing.next.debug', {
          correlationId: event.correlationId,
          currentStep: currentStepId,
          nextStep: nextStepId,
          topic: subject,
        });
      } catch (debugError: any) {
        // Never break routing due to debug failures
        this.logger.warn('routing.next.debug_failed', {
          error: debugError.message,
          correlationId: event.correlationId,
        });
      }
    }

    try {
      await startActiveSpan('routing.next', async () => {
        const spanOptions: any = {};
        if (event.qos?.tracer) {
          spanOptions.attributes = { 'bb.qos.tracer': true };
        }

        await startActiveSpan('routing.next', spanOptions, async () => {
          // Tracer logging: Log full event before publication if qos.tracer is true
          if (event.qos?.tracer) {
            this.logger.debug('routing.next.tracer.publish', { subject, event });
          }
          await pub.publishJson(event, this.buildRoutingAttributes(event, step));
        });
      });
    } catch (e) {
      // Clear idempotency mark to allow safe retry by caller
      delete (event as any)[NEXT_MARK];
      throw e;
    }

    this.logger.info('routing.next.published', {
      subject,
      stepIndex: slip.indexOf(step),
      attempt: step.attempt,
      correlationId: event?.correlationId,
    });
    await this.publishPersistenceSnapshot({
      kind: 'update',
      sourceTopic: subject,
      event,
      stepId: step.id,
      attempt: step.attempt,
      changeSummary: `routing advanced to ${subject}`,
      delivery: {
        destination: subject,
        status: 'ROUTED',
        deliveredAt: new Date().toISOString(),
      },
    });
  }

  /**
   * Protected helper: bypass routing slip and publish directly to egressDestination.
   * - Idempotent per in-memory event instance.
   */
  protected async complete(event: InternalEventV2, stepStatus?: RoutingStatus): Promise<void> {
    // Optionally update the current step before dispatching to egress
    if (stepStatus) {
      try { (this as any).updateCurrentStep?.(event, { status: stepStatus }); } catch {}
    }
    const COMPLETE_MARK = Symbol.for('bb.routing.complete.dispatched');
    if ((event as any)[COMPLETE_MARK]) {
      this.logger.debug('routing.complete.idempotent_noop', { correlationId: event?.correlationId });
      return;
    }
    (event as any)[COMPLETE_MARK] = true;

    const destRaw = event.egress?.destination;
    const cfg: any = (this as any).getConfig?.() || {};
    const prefix: string = String(cfg.busPrefix || process.env.BUS_PREFIX || '');
    const needsPrefix = (s: string) => !!prefix && !s.startsWith(prefix);
    const dest = destRaw ? (needsPrefix(destRaw) ? `${prefix}${destRaw}` : destRaw) : undefined;
    if (!dest) {
      this.logger.warn('routing.complete.no_egress', { correlationId: event?.correlationId });
      return;
    }

    // Standardize egress format: update type and mark selected candidate
    const egressEvent = markSelectedCandidate({
      ...event,
      type: 'egress.deliver.v1',
    });

    const pub = createMessagePublisher(dest);

    // Sprint 371: Send debug completion summary before publishing
    if (event.qos?.tracer && event.metadata?.debug?.enabled) {
      try {
        const debugChannel = event.metadata.debug.feedbackChannel;
        const connector = event.ingress?.connector || 'slack';

        // Calculate duration
        const startedAt = new Date(event.metadata.debug.startedAt);
        const now = new Date();
        const durationMs = now.getTime() - startedAt.getTime();
        const durationSec = (durationMs / 1000).toFixed(2);

        // Extract stage progression from routing history
        const stages = event.routing?.history?.map((h: any) => h.stage).filter(Boolean) || [];
        const uniqueStages = [...new Set(stages)];
        const stagesTraversed = uniqueStages.length > 0 ? uniqueStages.join(' → ') : 'none';

        // Build completion summary message
        const completionSummary = `✅ **Event Complete**\n` +
          `⏱️ Duration: ${durationSec}s\n` +
          `🛤️ Stages: ${stagesTraversed}\n` +
          `📊 Final Status: delivered`;

        await this.sendDebugUpdate(debugChannel, connector, completionSummary, event.correlationId, 'completion');

        this.logger.debug('routing.complete.debug', {
          correlationId: event.correlationId,
          durationMs,
          stagesTraversed: uniqueStages,
        });
      } catch (debugError: any) {
        // Never break egress due to debug failures
        this.logger.warn('routing.complete.debug_failed', {
          error: debugError.message,
          correlationId: event.correlationId,
        });
      }
    }

    try {
      await startActiveSpan('routing.complete', async () => {
        await pub.publishJson(egressEvent, this.buildRoutingAttributes(egressEvent));
      });
    } catch (e) {
      delete (event as any)[COMPLETE_MARK];
      throw e;
    }
    this.logger.info('routing.complete.published', { dest, correlationId: event?.correlationId });
    await this.publishPersistenceSnapshot({
      kind: 'update',
      sourceTopic: dest,
      event: egressEvent,
      changeSummary: `routing completed to ${dest}`,
      delivery: {
        destination: dest,
        status: 'ROUTED',
        deliveredAt: new Date().toISOString(),
      },
    });
  }

  /**
   * Story 2: Cleanup debug message cache by removing expired entries
   *
   * Removes entries older than DEBUG_MESSAGE_DEDUPE_TTL_MS (default 5 minutes).
   * Called periodically by debugCacheCleanupInterval.
   */
  private cleanupDebugMessageCache(): void {
    const now = Date.now();
    const ttlMs = this.getConfig('DEBUG_MESSAGE_DEDUPE_TTL_MS', { default: 300000 }); // 5 min

    for (const [key, timestamp] of this.debugMessageCache.entries()) {
      if (now - timestamp > ttlMs) {
        this.debugMessageCache.delete(key);
      }
    }

    if (this.debugMessageCache.size > 0) {
      this.logger.debug('debug.cache.cleanup', {
        entriesRemaining: this.debugMessageCache.size,
        ttlMs,
      });
    }
  }

  /**
   * Sprint 371: Send debug feedback message to user
   *
   * Protected helper for sending real-time progress updates to the user who initiated debug mode.
   * Creates a minimal egress event with the debug message and publishes directly to egress topic,
   * bypassing the routing slip to avoid feedback loops.
   *
   * Story 2: Enhanced with deduplication to prevent sending identical debug messages multiple times.
   *
   * @param channel - Feedback channel (from event.metadata.debug.feedbackChannel)
   * @param connector - Connector type (slack, twitch, discord)
   * @param updateText - Debug update message text
   * @param correlationId - Optional correlation ID for logging (from original event)
   * @param messageType - Type of debug message (progress or completion)
   *
   * @example
   * ```typescript
   * await this.sendDebugUpdate(
   *   'C9876543210',
   *   'slack',
   *   '⚙️ Stage: analysis | Step: llm-bot → internal.reflex.v1',
   *   'event-correlation-id',
   *   'progress'
   * );
   * ```
   *
   * Critical: Debug feedback events have qos.tracer=false to prevent infinite recursion.
   */
  protected async sendDebugUpdate(
    channel: string,
    connector: 'slack' | 'twitch' | 'discord' | string,
    updateText: string,
    correlationId?: string,
    messageType: 'progress' | 'completion' = 'progress'
  ): Promise<void> {
    try {
      const { randomUUID } = await import('crypto');
      const now = new Date().toISOString();

      // Import INTERNAL_EGRESS_V1 topic constant
      const { INTERNAL_EGRESS_V1 } = await import('../types/events');

      // Story 2: Check if deduplication is enabled and deduplicate if needed
      const dedupeEnabled = this.getConfig('DEBUG_MESSAGE_DEDUPE_ENABLED', {
        default: 'true'
      }).toLowerCase() === 'true';

      if (dedupeEnabled && correlationId) {
        const dedupeKey = `${correlationId}:${this.serviceName}:${messageType}`;

        if (this.debugMessageCache.has(dedupeKey)) {
          this.logger.debug('debug.feedback.deduplicated', {
            originalCorrelationId: correlationId,
            service: this.serviceName,
            messageType,
            dedupeKey,
          });
          return; // Skip duplicate
        }

        this.debugMessageCache.set(dedupeKey, Date.now());
      }

      // Create minimal egress event with debug message as candidate
      const debugFeedbackEvent: InternalEventV2 = {
        v: '2',
        correlationId: randomUUID(), // Unique ID for feedback event
        type: 'egress.deliver.v1',
        ingress: {
          ingressAt: now,
          source: `debug.${this.serviceName}`,
          connector: connector as any,
          channel,
        },
        identity: {
          external: {
            id: 'system',
            platform: connector,
            displayName: 'Debug System',
          },
        },
        egress: {
          destination: INTERNAL_EGRESS_V1,
          connector: connector as any,
          channel,
        },
        message: {
          id: `debug-${randomUUID()}`,
          role: 'system',
          text: updateText,
        },
        candidates: [
          {
            id: randomUUID(),
            kind: 'text',
            source: `debug.${this.serviceName}`,
            createdAt: now,
            status: 'selected', // Pre-selected to bypass selection logic
            priority: 0,
            text: updateText,
            format: 'plain',
          },
        ],
        routing: {
          stage: 'meta', // Meta stage - not part of normal routing flow
          slip: [],
          history: [],
        },
        qos: {
          tracer: false, // Critical: Prevent debug feedback loops
        },
        metadata: {
          originalCorrelationId: correlationId,
          debugMessageType: messageType,
          debugSource: this.serviceName,
        },
      };

      // Publish directly to egress topic
      const publisher = createMessagePublisher(INTERNAL_EGRESS_V1);
      await publisher.publishJson(debugFeedbackEvent, {});

      this.logger.debug('debug.feedback.sent', {
        channel,
        connector,
        originalCorrelationId: correlationId,
        feedbackEventId: debugFeedbackEvent.correlationId,
        textPreview: updateText.substring(0, 100),
      });
    } catch (error: any) {
      // Never throw from debug helpers - log warning and continue
      this.logger.warn('debug.feedback.send_failed', {
        error: error.message,
        channel,
        connector,
        correlationId,
      });
    }
  }

  protected async publishPersistenceSnapshot(params: {
    kind: SnapshotKind;
    sourceTopic: string;
    event: InternalEventV2;
    changeSummary?: string;
    delivery?: SnapshotDeliveryV1;
    deadletter?: SnapshotDeadletterV1;
    idempotencyKey?: string;
    capturedAt?: string;
    stepId?: string;
    attempt?: number;
  }): Promise<void> {
    try {
      const publisher = this.getResource<PublisherResource>('publisher');
      await publishPersistenceSnapshot({
        config: this.getConfig() as any,
        createPublisher: (subject: string) => publisher?.create(subject) || createMessagePublisher(subject),
        logger: this.logger as any,
        kind: params.kind,
        sourceService: this.serviceName,
        sourceTopic: params.sourceTopic,
        event: params.event,
        changeSummary: params.changeSummary,
        delivery: params.delivery,
        deadletter: params.deadletter,
        idempotencyKey: params.idempotencyKey,
        capturedAt: params.capturedAt,
        stepId: params.stepId,
        attempt: params.attempt,
      });
    } catch (error: any) {
      this.logger.warn('persistence.snapshot.publish_error', {
        correlationId: params.event?.correlationId,
        kind: params.kind,
        error: error?.message || String(error),
      });
    }
  }

  /**
   * Protected helper: update the current pending routing step with provided fields.
   * - Finds the first step whose status is not in OK|SKIP (i.e., pending in our semantics).
   * - Applies updates: status, error, notes/appendNote.
   * - If status transitions to a terminal state (OK|SKIP|ERROR), sets endedAt (if unset).
   * - Returns { index, step } or null when no pending step exists.
   */
  protected updateCurrentStep(
    event: InternalEventV2,
    update: {
      status?: 'PENDING' | 'OK' | 'ERROR' | 'SKIP';
      error?: { code: string; message?: string; retryable?: boolean } | null;
      notes?: string;
      appendNote?: string;
    }
  ): { index: number; step: RoutingStep } | null {
    const slip: RoutingStep[] = Array.isArray(event.routing?.slip) ? (event.routing.slip as RoutingStep[]) : [];
    if (!Array.isArray(slip) || slip.length === 0) {
      this.logger.debug('routing.step_update.no_slip', { correlationId: (event as any)?.correlationId });
      return null;
    }
    const idx = slip.findIndex((s) => s && s.status !== 'OK' && s.status !== 'SKIP');
    if (idx < 0) {
      this.logger.debug('routing.step_update.no_pending', { correlationId: (event as any)?.correlationId });
      return null;
    }
    const step = slip[idx] as RoutingStep;

    // Apply notes update
    if (typeof update.notes === 'string') {
      step.notes = update.notes;
    } else if (typeof update.appendNote === 'string' && update.appendNote) {
      step.notes = step.notes ? `${step.notes}\n${update.appendNote}` : update.appendNote;
    }

    // Apply error set/clear
    if (update.hasOwnProperty('error')) {
      (step as any).error = update.error ?? null;
    }

    // Apply status and manage endedAt for terminal
    if (update.status) {
      step.status = update.status as any;
      if (update.status === 'OK' || update.status === 'SKIP' || update.status === 'ERROR') {
        step.endedAt = step.endedAt || new Date().toISOString();
      }
    }

    this.logger.debug('routing.step_update.applied', {
      correlationId: (event as any)?.correlationId,
      stepIndex: idx,
      status: step.status,
    });
    return { index: idx, step };
  }

  // Internal: build standard message attributes for routing publishes
  private buildRoutingAttributes(event: InternalEventV2, step?: RoutingStep): AttributeMap {
    const attrs: AttributeMap = {
      correlationId: String((event as any).correlationId || ''),
      type: String((event as any).type || ''),
      source: this.serviceName,
    };
    // Inject current traceparent if tracing active; startActiveSpan should have set context. We also propagate any existing traceId.
    try {
      const tracer = this.getTracer();
      // Fall back to existing traceId if present via event
      const traceId = (event as any).traceId as string | undefined;
      if (tracer) {
        // startActiveSpan manages context injection during publish; we expose a hint via traceId if present
        if (traceId) attrs.traceparent = traceId;
      } else if (traceId) {
        attrs.traceparent = traceId;
      }
    } catch {
      // ignore tracing errors
    }
    if ((event as any).replyTo) attrs.replyTo = String((event as any).replyTo);
    if (step && step.attributes) {
      // Merge step attributes with last-writer-wins: step attrs first, then base overwrites reserved keys
      for (const [k, v] of Object.entries(step.attributes)) {
        attrs[k] = String(v);
      }
      // Ensure reserved keys are preserved
      attrs.correlationId = String((event as any).correlationId || '');
      attrs.type = String((event as any).type || '');
      attrs.source = this.serviceName;
    }
    return attrs;
  }

  /**
   * Sprint 377: Helper for publishing events (used by feedback middleware).
   * @private
   */
  private async publishEvent(topic: string, event: InternalEventV2): Promise<void> {
    const prefix = this.config.busPrefix || '';
    const subject = prefix ? `${prefix}${topic}` : topic;
    const pub = createMessagePublisher(subject);
    await pub.publishJson(event, this.buildRoutingAttributes(event));
  }

  // ==========================================================================
  // Bit model: MCP control plane (folded down from the former McpServer).
  // The MCP Server is always constructed; the HTTP transport (/sse + /message)
  // and registry self-publish are only wired when `mcpExposure` is set.
  // ==========================================================================

  /**
   * Resolve the Bit's effective MCP exposure (Bit model, sprint-324).
   * Precedence: explicit opts.mcpExposure (e.g. the McpServer shim) > the ratified
   * `services.<name>.mcp.exposure` in architecture.yaml > undefined (MCP-off). Only services that
   * explicitly declare an exposure are promoted, so test fixtures and unlisted Bits keep legacy
   * behavior. Subclasses may override to compute exposure differently.
   */
  protected resolveMcpExposure(opts: BaseServerOptions): McpExposure | undefined {
    // Explicit opts win (e.g. the McpServer shim selects platform+domain).
    if (opts.mcpExposure) return opts.mcpExposure;
    // Otherwise read the ratified declaration from architecture.yaml (Phase R / §6.3). Only services
    // that explicitly declare mcp.exposure are promoted; unlisted Bits (e.g. test fixtures) stay
    // MCP-off, preserving legacy behavior. Sensitive services were ratified as platform-only.
    try {
      const arch = (this.constructor as any).loadArchitectureYaml?.() || undefined;
      const svcNode = arch?.services?.[this.serviceName];
      const exposure = svcNode?.mcp?.exposure;
      if (exposure === 'platform-only' || exposure === 'platform+domain') return exposure;
    } catch { /* ignore — fall through to MCP-off */ }
    return undefined;
  }

  /** True when this Bit serves an MCP control-plane endpoint. */
  protected isMcpEnabled(): boolean {
    return this.mcpExposure === 'platform-only' || this.mcpExposure === 'platform+domain';
  }

  /** True when this Bit also serves its domain tools (not just the bit.* control plane). */
  protected isDomainExposed(): boolean {
    return this.mcpExposure === 'platform+domain';
  }

  /**
   * Construct the MCP Server and (when enabled) wire its HTTP transport. Called once at the end of
   * construction so the MCP routes are registered after any user-supplied setup(), matching the
   * historical McpServer ordering.
   */
  protected initializeMcp(opts: BaseServerOptions): void {
    // MCP SDK 2.0: Store exposure setting. Server instances created per-request via getMcpServer().
    this.mcpExposure = this.resolveMcpExposure(opts);

    if (this.isMcpEnabled()) {
      // Platform Ring: the mandatory bit.* control plane is registered before any Business-Ring
      // (domain) tools, so it is guaranteed present and identical across every Bit.
      this.registerPlatformTools();
      this.setupMcpRoutes();
    }
  }

  /**
   * Register the mandatory bit.* platform toolset (the universal control plane Brat administers).
   * Each tool is backed by an existing platform primitive and carries RBAC scopes: read-only tools
   * use the low `bit:read` scope; mutating/operator tools require the elevated `bit:operate` scope.
   * Secrets are never returned (config is redacted via the same safeConfig() used by /_debug/config).
   */
  protected registerPlatformTools(): void {
    const READ = ['bit:read'];
    const OPERATE = ['bit:operate'];
    const ok = (data: any): CallToolResult => ({
      content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
    });

    // bit.info — identity, version, declared profile/exposure, topics and secret *names* (no values).
    this.registerTool('bit.info', 'Bit identity: name, version, profile, exposure, declared topics and secret names.', z.object({}), async () => {
      const arch = (this.constructor as any).loadArchitectureYaml?.() || undefined;
      const svcNode = arch?.services?.[this.serviceName] || {};
      const defaults = arch?.defaults?.services || {};
      return ok({
        name: this.serviceName,
        version: arch?.project?.version || '0.0.0',
        profile: svcNode.profile || defaults.profile || 'core',
        exposure: this.mcpExposure,
        kind: svcNode.kind,
        topics: svcNode.topics || {},
        secrets: Array.isArray(svcNode.secrets) ? svcNode.secrets : [],
      });
    }, { scopes: READ });

    // bit.health / bit.readiness — structured status mirroring /healthz and /readyz.
    this.registerTool('bit.health', 'Structured health status (mirrors /healthz).', z.object({}), async () => ok(this.buildHealthBody()), { scopes: READ });
    this.registerTool('bit.readiness', 'Structured readiness status (mirrors /readyz).', z.object({}), async () => ok({ ...this.buildHealthBody(), ready: true }), { scopes: READ });

    // bit.config.get / bit.config.describe — effective config with secrets redacted.
    this.registerTool('bit.config.get', 'Effective configuration with secrets redacted.', z.object({}), async () => ok(safeConfig(this.config)), { scopes: READ });
    this.registerTool('bit.config.describe', 'Effective configuration plus the required env keys for this Bit (secrets redacted).', z.object({}), async () => ok({
      service: this.serviceName,
      config: safeConfig(this.config),
      requiredEnv: (this.constructor as any).computeRequiredKeysFromArchitecture?.(this.serviceName) || [],
    }), { scopes: READ });

    // bit.flags.get / bit.flags.set — live feature-flag inspect/toggle via the FeatureGate.
    this.registerTool('bit.flags.get', 'Inspect a feature flag (or list all known canonical keys).', z.object({ key: z.string().optional() }), async (args) => {
      if (args.key) return ok({ key: args.key, enabled: features.enabled(args.key), raw: features.rawValue(args.key) });
      return ok({ keys: features.keys() });
    }, { scopes: READ });
    this.registerTool('bit.flags.set', 'Set an in-memory feature-flag override (pass empty value to clear).', z.object({ key: z.string(), value: z.string() }), async (args) => {
      features.setOverride(args.key, args.value === '' ? undefined : args.value);
      return ok({ key: args.key, enabled: features.enabled(args.key) });
    }, { scopes: OPERATE });

    // bit.log.level — runtime log-level change.
    this.registerTool('bit.log.level', 'Change the runtime log level (error|warn|info|debug).', z.object({ level: z.enum(['error', 'warn', 'info', 'debug']) }), async (args) => {
      this.logger.setLevel(args.level as any);
      this.logger.info('bit.log.level.changed', { level: args.level });
      return ok({ level: args.level });
    }, { scopes: OPERATE });

    // bit.drain / bit.shutdown — graceful lifecycle via close(reason).
    this.registerTool('bit.drain', 'Gracefully drain and release resources (alias of shutdown).', z.object({ reason: z.string().optional() }), async (args) => {
      const reason = args.reason || 'bit.drain';
      setTimeout(() => { this.close(reason).catch(() => { /* ignore */ }); }, 0);
      return ok({ draining: true, reason });
    }, { scopes: OPERATE });
    this.registerTool('bit.shutdown', 'Gracefully shut the Bit down via close(reason).', z.object({ reason: z.string().optional() }), async (args) => {
      const reason = args.reason || 'bit.shutdown';
      setTimeout(() => { this.close(reason).catch(() => { /* ignore */ }); }, 0);
      return ok({ shuttingDown: true, reason });
    }, { scopes: OPERATE });

    // bit.restart — graceful close followed by a clean process exit so the orchestrator (Cloud Run
    // min-instances / local supervisor) respawns a fresh instance. Same RBAC as drain/shutdown.
    this.registerTool('bit.restart', 'Gracefully restart the Bit: close(reason) then exit for the orchestrator to respawn.', z.object({ reason: z.string().optional() }), async (args) => {
      const reason = args.reason || 'bit.restart';
      setTimeout(() => { this.restart(reason).catch(() => { /* ignore */ }); }, 0);
      return ok({ restarting: true, reason });
    }, { scopes: OPERATE });
  }

  /**
   * Graceful restart: release resources via close(reason), then exit the process so the orchestrator
   * (Cloud Run min-instances / local supervisor) starts a fresh instance. Overridable for tests or
   * for environments that perform an in-process re-exec. Set BIT_RESTART_NO_EXIT=1 to skip the exit
   * (e.g. in tests) and only perform the graceful close.
   */
  protected async restart(reason: string = 'bit.restart'): Promise<void> {
    this.logger.info('base_server.restart.start', { reason });
    try {
      await this.close(reason);
    } finally {
      if (String(process.env.BIT_RESTART_NO_EXIT || '') !== '1') {
        this.logger.info('base_server.restart.exit', { reason, code: 0 });
        process.exit(0);
      }
    }
  }

  /**
   * MCP SDK 2.0: Stateless server factory. Creates a new McpServer instance for each request,
   * registering all tools/resources/prompts from the Maps. No session state is maintained.
   */
  protected getMcpServer(): McpServer {
    try {
      const arch = (this.constructor as any).loadArchitectureYaml?.() || undefined;
      const svcNode = arch?.services?.[this.serviceName] || {};
      const description = svcNode.description || 'BitBrat MCP Server';
      const version = arch?.project?.version || '1.0.0';

      this.getLogger().debug('mcp_server.initializing', {
        service: this.serviceName,
        tools: this.registeredTools.size,
        resources: this.registeredResources.size,
        prompts: this.registeredPrompts.size
      });

      // Create a new stateless server instance
      const server = new McpServer(
        {
          name: this.serviceName,
          version: version,
        },
        {
          capabilities: {
            tools: this.registeredTools.size > 0 ? {} : undefined,
            resources: this.registeredResources.size > 0 ? {} : undefined,
            prompts: this.registeredPrompts.size > 0 ? {} : undefined,
          },
        }
      );

      // Register all tools from the Map using MCP SDK 2.0 API
      this.getLogger().debug('mcp_server.registering_tools_start', { count: this.registeredTools.size });
      for (const [name, tool] of this.registeredTools.entries()) {
        try {
          this.getLogger().trace?.('mcp_server.registering_tool', { name });
          server.registerTool(name, {
            description: tool.description,
            inputSchema: tool.schema,
          }, async (args, ctx) => {
            // Extract context from MCP v2.0 ctx
            const meta = (args as any)._meta;
            const combinedExtra = {
              ...ctx,
              userId: meta?.userId || (ctx as any)?.http?.req?.headers?.['x-user-id'] || (ctx as any)?.http?.req?.headers?.['x-bitbrat-user-id'],
              userRoles: meta?.userRoles || (ctx as any)?.http?.req?.headers?.['x-roles'] || (ctx as any)?.http?.req?.headers?.['x-bitbrat-roles'],
              correlationId: meta?.correlationId || (ctx as any)?.http?.req?.headers?.['x-correlation-id'],
              sessionId: meta?.sessionId || (ctx as any)?.http?.req?.headers?.['x-session-id'],
            };
            return await this.traceMcpOperation(`tool:${name}`, () => tool.handler(args, combinedExtra), combinedExtra);
          });
        } catch (toolErr: any) {
          this.getLogger().error('mcp_server.tool_registration_failed', {
            tool: name,
            error: toolErr.message,
            stack: toolErr.stack
          });
          throw new Error(`Failed to register tool "${name}": ${toolErr.message}`);
        }
      }

      // Register all resources from the Map using MCP SDK 2.0 API
      this.getLogger().debug('mcp_server.registering_resources_start', { count: this.registeredResources.size });
      for (const [uri, resource] of this.registeredResources.entries()) {
        try {
          this.getLogger().trace?.('mcp_server.registering_resource', { name: resource.name, uri });
          server.registerResource(resource.name, uri, {
            description: resource.description,
          }, async (uriParam: URL, ctx: ServerContext) => {
            const combinedExtra = {
              ...ctx,
              userId: (ctx as any)?.http?.req?.headers?.['x-user-id'] || (ctx as any)?.http?.req?.headers?.['x-bitbrat-user-id'],
              userRoles: (ctx as any)?.http?.req?.headers?.['x-roles'] || (ctx as any)?.http?.req?.headers?.['x-bitbrat-roles'],
              correlationId: (ctx as any)?.http?.req?.headers?.['x-correlation-id'],
              sessionId: (ctx as any)?.http?.req?.headers?.['x-session-id'],
            };
            return await this.traceMcpOperation(`resource:${resource.name}`, () => resource.handler(uri, combinedExtra), combinedExtra);
          });
        } catch (resourceErr: any) {
          this.getLogger().error('mcp_server.resource_registration_failed', {
            resource: resource.name,
            uri: uri,
            error: resourceErr.message,
            stack: resourceErr.stack
          });
          throw new Error(`Failed to register resource "${resource.name}": ${resourceErr.message}`);
        }
      }

      // Register all prompts from the Map using MCP SDK 2.0 API
      this.getLogger().debug('mcp_server.registering_prompts_start', { count: this.registeredPrompts.size });
      for (const [name, prompt] of this.registeredPrompts.entries()) {
        try {
          this.getLogger().trace?.('mcp_server.registering_prompt', { name });
          server.registerPrompt(name, {
            description: prompt.description,
            argsSchema: prompt.args.length > 0 ? prompt.args as any : undefined,
          }, async (promptArgs, ctx) => {
            const combinedExtra = {
              ...ctx,
              userId: (ctx as any)?.http?.req?.headers?.['x-user-id'] || (ctx as any)?.http?.req?.headers?.['x-bitbrat-user-id'],
              userRoles: (ctx as any)?.http?.req?.headers?.['x-roles'] || (ctx as any)?.http?.req?.headers?.['x-bitbrat-roles'],
              correlationId: (ctx as any)?.http?.req?.headers?.['x-correlation-id'],
              sessionId: (ctx as any)?.http?.req?.headers?.['x-session-id'],
            };
            return await this.traceMcpOperation(`prompt:${name}`, () => prompt.handler(name, promptArgs, combinedExtra), combinedExtra);
          });
        } catch (promptErr: any) {
          this.getLogger().error('mcp_server.prompt_registration_failed', {
            prompt: name,
            error: promptErr.message,
            stack: promptErr.stack
          });
          throw new Error(`Failed to register prompt "${name}": ${promptErr.message}`);
        }
      }

      this.getLogger().debug('mcp_server.initialized_successfully', {
        tools: this.registeredTools.size,
        resources: this.registeredResources.size,
        prompts: this.registeredPrompts.size
      });

      return server;
    } catch (err: any) {
      this.getLogger().error('mcp_server.initialization_failed', {
        service: this.serviceName,
        error: err.message,
        stack: err.stack
      });
      throw err;
    }
  }

  // MCP SDK 2.0: Discovery is automatic - setupDiscoveryHandlersOnServer removed

  /**
   * MCP SDK 2.0: Register a tool with type-safe Zod schema validation.
   * Stores tool definition in Map; actual registration happens in getMcpServer().
   */
  public registerTool<T extends z.ZodType>(
    name: string,
    description: string,
    schema: T,
    handler: (args: z.infer<T>, extra?: any) => Promise<CallToolResult>,
    options?: { scopes?: string[] }
  ) {
    // MCP SDK 2.0: Validate schema is z.object() (required by v2.0)
    // Check using _def property which exists in all Zod schemas
    const def = (schema as any)._def;
    if (def && def.typeName && def.typeName !== 'ZodObject') {
      this.getLogger().warn(`Tool "${name}": MCP SDK 2.0 prefers z.object() schemas. Primitive schemas may need wrapping.`);
    }

    this.registeredTools.set(name, { description, schema, handler, scopes: options?.scopes });
    this.getLogger().info("mcp_server.tool_registered", { name });
  }

  /**
   * MCP SDK 2.0: Register a resource.
   * Stores resource definition in Map; actual registration happens in getMcpServer().
   */
  public registerResource(
    uri: string,
    name: string,
    description: string,
    handler: (uri: string, extra?: any) => Promise<ReadResourceResult>
  ) {
    this.registeredResources.set(uri, { name, description, handler });
    this.getLogger().info("mcp_server.resource_registered", { name, uri });
  }

  // ---------- Just-in-Time Context Provisioning (sprint-328) ----------

  /**
   * Contribute a Context Pack from this Bit. Packs are advertised on the MCP registration event and
   * exposed via getContextProvider(); they are NOT auto-registered as MCP Resources (a service may
   * still call registerResource to expose a pack body for tool turns).
   */
  public registerContextPack(pack: ContextPack): void {
    this.registeredContextPacks.set(pack.id, pack);
    this.getLogger().info('context.pack_registered', { id: pack.id, version: pack.version });
  }

  /**
   * Record a Context Pack binding (by tool / task / eventType). Used directly for task/eventType
   * bindings; tool bindings are usually recorded via registerToolWithContext.
   */
  public registerContextBinding(binding: ContextBinding): void {
    this.registeredContextBindings.push(binding);
  }

  /**
   * Register an MCP tool AND bind one or more Context Packs to it (by tool name). Behaves exactly
   * like registerTool when packIds is empty (no binding recorded), so existing callers are
   * unaffected. The bound packs are surfaced just-in-time when this tool is in the active set.
   */
  public registerToolWithContext<T extends z.ZodType>(
    name: string,
    description: string,
    schema: T,
    handler: (args: z.infer<T>, extra?: any) => Promise<CallToolResult>,
    packIds: string[] = [],
    options?: { scopes?: string[] }
  ): void {
    this.registerTool(name, description, schema, handler, options);
    for (const packId of packIds) {
      this.registeredContextBindings.push({ pack: packId, when: { tools: [name] } });
    }
  }

  /** All Context Packs contributed by this Bit. */
  public listContextPacks(): ContextPack[] {
    return Array.from(this.registeredContextPacks.values());
  }

  /** All Context Pack bindings recorded on this Bit. */
  public listContextBindings(): ContextBinding[] {
    return [...this.registeredContextBindings];
  }

  /** A ContextProvider view over this Bit's registered packs + bindings. */
  public getContextProvider(): ContextProvider {
    return new StaticContextProvider(this.listContextPacks(), this.listContextBindings());
  }

  /** Introspection: descriptors of the MCP Tools registered on this Bit (name/description). */
  public listToolDescriptors(): { name: string; description: string }[] {
    return Array.from(this.registeredTools.entries()).map(([name, { description }]) => ({ name, description }));
  }

  /** Introspection: descriptors of the MCP Resources registered on this Bit (uri/name/description). */
  public listResourceDescriptors(): { uri: string; name: string; description: string }[] {
    return Array.from(this.registeredResources.entries()).map(([uri, { name, description }]) => ({ uri, name, description }));
  }

  /** Introspection: read a registered MCP Resource body by uri (returns the ReadResourceResult). */
  public async readRegisteredResource(uri: string, extra?: any): Promise<ReadResourceResult> {
    const resource = this.registeredResources.get(uri);
    if (!resource) throw new Error(`Resource not found: ${uri}`);
    return resource.handler(uri, extra);
  }

  /**
   * MCP SDK 2.0: Register a prompt.
   * Stores prompt definition in Map; actual registration happens in getMcpServer().
   */
  public registerPrompt(
    name: string,
    description: string,
    args: { name: string; description?: string; required?: boolean }[],
    handler: (
      name: string,
      args: Record<string, string>,
      extra?: any
    ) => Promise<GetPromptResult>
  ) {
    this.registeredPrompts.set(name, { description, args, handler });
    this.getLogger().info("mcp_server.prompt_registered", { name });
  }

  /**
   * Publish an MCP registration event to the internal message bus so the tool-gateway can
   * automatically discover this Bit. Runs on start when the control plane is enabled.
   */
  /**
   * The MCP endpoint URL this Bit advertises to discovery consumers. Single source for both
   * internal.mcp.registration.v1 (`url`) and internal.bit.started.v1 (`mcpEndpoint`), so the two
   * discovery paths always converge on the same server record (Sprint 70, D8).
   */
  protected resolveAdvertisedMcpUrl(): string {
    const port = (this.getApp().locals as any).port ?? 3000;
    const defaultUrl = `http://${this.serviceName}.bitbrat.local:${port}/mcp`;
    return process.env.MCP_EXTERNAL_URL || defaultUrl;
  }

  /**
   * Publish a Bit lifecycle event: internal.bit.started.v1 / internal.bit.stopped.v1 (Sprint 70, BL-003)
   * and internal.bit.heartbeat.v1 (Sprint 71, BL-005).
   *
   * - Gated by feature flag `bit.lifecycle.events.enabled` (ENABLE_BIT_LIFECYCLE_EVENTS, default false).
   * - Fail-open: errors and timeouts are logged and never thrown; startup/shutdown/heartbeats continue.
   * - Bounded by BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS (default 3000) so a stalled bus cannot hang close().
   * - Heartbeats log success at debug; failures warn on the first of a streak and every 10th after.
   * - Heartbeats are published with a message TTL of max(5 min, 3 × interval) (BL-018), so the bus
   *   does not keep them; started/stopped keep the stream's normal retention.
   *
   * @returns true when the event was published, false when skipped or failed.
   */
  private async publishBitLifecycleEvent(
    eventType: 'started' | 'stopped' | 'heartbeat',
    metadata?: BitStoppedEventV1['metadata']
  ): Promise<boolean> {
    if (!features.enabled(FF_BIT_LIFECYCLE_EVENTS)) return false;

    const topic = eventType === 'started'
      ? INTERNAL_BIT_STARTED_V1
      : eventType === 'stopped' ? INTERNAL_BIT_STOPPED_V1 : INTERNAL_BIT_HEARTBEAT_V1;
    const timeoutMs = Number(process.env.BIT_LIFECYCLE_PUBLISH_TIMEOUT_MS) || 3000;
    const isHeartbeat = eventType === 'heartbeat';
    try {
      const port = Number((this.getApp().locals as any).port ?? 3000);
      const mcpEnabled = this.isMcpEnabled();

      let bitCategory: BitCategory = 'platform';
      try {
        const arch = (this.constructor as any).loadArchitectureYaml?.() || undefined;
        const declared = arch?.services?.[this.serviceName]?.category ?? arch?.defaults?.services?.category;
        if (declared === 'domain' || declared === 'platform') bitCategory = declared;
      } catch { /* default to platform */ }

      const base: BitLifecycleEventV1 = {
        v: '1',
        eventType,
        // Heartbeats need a unique id: Redis idempotency keys on topic + correlationId and would drop
        // every repeat for its TTL (see BitLifecycleEventV1.correlationId).
        correlationId: isHeartbeat
          ? `bit-${this.serviceName}-${this.lifecycleInstanceId}-heartbeat-${++this.heartbeatSeq}`
          : `bit-${this.serviceName}-${this.lifecycleInstanceId}-${eventType}`,
        instanceId: this.lifecycleInstanceId,
        bitName: this.serviceName,
        bitCategory,
        bitProfile: this.resolveProfile(),
        mcpExposure: this.mcpExposure ?? 'none',
        host: `${this.serviceName}.bitbrat.local`,
        port,
        ...(mcpEnabled && { mcpEndpoint: this.resolveAdvertisedMcpUrl() }),
        healthEndpoint: `http://${this.serviceName}:${port}/healthz`,
        timestamp: new Date().toISOString(),
        // Sprint 71 (BL-013): lets tool-orchestrator order instances when a started event was lost.
        ...(eventType !== 'stopped' && this.lifecycleStartedAt !== undefined && {
          instanceStartedAt: new Date(this.lifecycleStartedAt).toISOString(),
        }),
      };

      let event: BitStartedEventV1 | BitStoppedEventV1 | BitHeartbeatEventV1;
      if (eventType === 'started') {
        event = {
          ...base,
          eventType: 'started',
          // Sprint 71: lets tool-orchestrator monitor this Bit and size its timeout (absent = not monitored).
          ...(this.heartbeatIntervalMs > 0 && { heartbeatIntervalMs: this.heartbeatIntervalMs }),
          // Same condition publishRegistration uses for its Authorization reference; never the value.
          ...(mcpEnabled && process.env.MCP_AUTH_TOKEN && { mcpAuth: 'bearer' as const }),
          ...(mcpEnabled && {
            mcpCapabilities: {
              tools: this.registeredTools.size,
              resources: this.registeredResources.size,
              prompts: this.registeredPrompts.size,
            },
          }),
        };
      } else if (eventType === 'stopped') {
        event = {
          ...base,
          eventType: 'stopped',
          metadata: metadata ?? { reason: 'manual', graceful: true },
        };
      } else {
        event = {
          ...base,
          eventType: 'heartbeat',
          heartbeatIntervalMs: this.heartbeatIntervalMs,
          // Same condition as `started`, so a promoted heartbeat (BL-013) can record the auth reference.
          ...(mcpEnabled && process.env.MCP_AUTH_TOKEN && { mcpAuth: 'bearer' as const }),
          metadata: {
            uptime: this.lifecycleStartedAt !== undefined ? Date.now() - this.lifecycleStartedAt : 0,
            health: await this.computeHeartbeatHealth(timeoutMs),
            toolCount: mcpEnabled ? this.registeredTools.size : 0,
          },
        };
      }

      const prefix = this.config.busPrefix || '';
      const pub = createMessagePublisher(`${prefix}${topic}`);
      const attrs = { source: this.serviceName, type: topic };
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          // BL-018: heartbeats expire from the bus (JetStream would otherwise keep every one forever).
          isHeartbeat
            ? pub.publishJson(event, attrs, { ttlSeconds: heartbeatMessageTtlSeconds(this.heartbeatIntervalMs) })
            : pub.publishJson(event, attrs),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`publish timed out after ${timeoutMs}ms`)), timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }

      const logCtx = {
        eventType,
        topic,
        instanceId: this.lifecycleInstanceId,
        correlationId: event.correlationId,
        mcpEndpoint: event.mcpEndpoint,
      };
      if (isHeartbeat) {
        if (this.heartbeatConsecutiveFailures > 0) {
          this.getLogger().info('bit_lifecycle.heartbeat_recovered', {
            ...logCtx, failedHeartbeats: this.heartbeatConsecutiveFailures,
          });
        }
        this.heartbeatConsecutiveFailures = 0;
        this.getLogger().debug('bit_lifecycle.event_published', {
          ...logCtx, health: (event as BitHeartbeatEventV1).metadata.health,
        });
      } else {
        this.getLogger().info('bit_lifecycle.event_published', logCtx);
      }
      return true;
    } catch (err: any) {
      const failCtx = {
        eventType,
        topic,
        instanceId: this.lifecycleInstanceId,
        error: err?.message || String(err),
      };
      if (isHeartbeat) {
        const n = ++this.heartbeatConsecutiveFailures;
        if (n === 1 || n % 10 === 0) {
          this.getLogger().warn('bit_lifecycle.event_publish_failed', { ...failCtx, consecutiveFailures: n });
        } else {
          this.getLogger().debug('bit_lifecycle.event_publish_failed', { ...failCtx, consecutiveFailures: n });
        }
      } else {
        this.getLogger().warn('bit_lifecycle.event_publish_failed', failCtx);
      }
      return false;
    }
  }

  protected async publishRegistration() {
    const externalUrl = this.resolveAdvertisedMcpUrl();

    // Read requiredRoles from architecture.yaml if present
    const arch = (this.constructor as any).loadArchitectureYaml?.() || undefined;
    const serviceConfig = arch?.services?.[this.serviceName];
    const requiredRoles = serviceConfig?.mcp?.requiredRoles;

    // Just-in-Time Context Provisioning (sprint-328): advertise this Bit's context packs + bindings
    // ADDITIVELY. Older consumers ignore unknown fields; the field is only present when non-empty so
    // a Bit with no packs produces a byte-for-byte unchanged payload (back-compat / envelope rules).
    const contextPacks = this.listContextPacks();
    const contextBindings = this.listContextBindings();
    const contextAdvertisement = (contextPacks.length > 0 || contextBindings.length > 0)
      ? { context: { packs: contextPacks, bindings: contextBindings } }
      : {};

    const registrationEvent = {
      v: '2',
      correlationId: `reg-${this.serviceName}-${Date.now()}`,
      type: INTERNAL_MCP_REGISTRATION_V1,
      payload: {
        name: this.serviceName,
        transport: 'sse',
        url: externalUrl,
        status: 'active',
        // Sprint 27: Send variable reference, not resolved value (security fix).
        // Tool-gateway's client-manager.ts:resolveConfig() will interpolate at runtime.
        env: process.env.MCP_AUTH_TOKEN ? {
          Authorization: 'Bearer ${MCP_AUTH_TOKEN}'
        } : {},
        ...(requiredRoles && { requiredRoles }),
        ...contextAdvertisement,
      },
      ingress: {
        ingressAt: new Date().toISOString(),
        source: this.serviceName,
        connector: 'system'
      },
      identity: {
        external: {
          id: this.serviceName,
          platform: 'system'
        }
      },
      egress: {
        destination: 'system',
        connector: 'system'
      },
      routing: {
        stage: 'meta',
        slip: [],
        history: []
      }
    };

    try {
      // Apply busPrefix to match subscriber expectations
      const prefix = this.config.busPrefix || '';
      const subject = `${prefix}${INTERNAL_MCP_REGISTRATION_V1}`;
      const pub = createMessagePublisher(subject);
      await pub.publishJson(registrationEvent, {
        source: this.serviceName,
        type: INTERNAL_MCP_REGISTRATION_V1
      });
      this.getLogger().info("mcp_server.registration.published", { url: externalUrl });
    } catch (error) {
      this.getLogger().error("mcp_server.registration.publish_failed", { error });
    }
  }

  // MCP SDK 2.0: setupDiscoveryHandlers removed - discovery handled automatically by the SDK

  /**
   * Helper to wrap MCP operations in OpenTelemetry spans if available.
   * Also logs tool invocations with correlationId for distributed tracing.
   * Sprint 48: Added correlationId logging for MCP tool observability.
   */
  protected async traceMcpOperation<T>(
    operation: string,
    fn: () => Promise<T>,
    extra?: { correlationId?: string; userId?: string; sessionId?: string }
  ): Promise<T> {
    const logger = this.getLogger();
    const correlationId = extra?.correlationId;
    const userId = extra?.userId;
    const sessionId = extra?.sessionId;
    const startTime = Date.now();

    // Log tool invocation start (debug level)
    logger.debug('mcp_operation.started', {
      operation,
      correlationId,
      userId,
      sessionId,
    });

    const tracer = (this as any).getTracer?.();
    if (tracer && typeof tracer.startActiveSpan === "function") {
      return await tracer.startActiveSpan(
        `mcp.${operation}`,
        async (span: any) => {
          try {
            const result = await fn();
            const duration = Date.now() - startTime;

            // Log successful completion
            logger.debug('mcp_operation.succeeded', {
              operation,
              correlationId,
              userId,
              sessionId,
              duration,
            });

            return result;
          } catch (error) {
            const duration = Date.now() - startTime;

            // Log failure
            logger.error('mcp_operation.failed', {
              operation,
              correlationId,
              userId,
              sessionId,
              duration,
              error: error instanceof Error ? error.message : String(error),
              stack: error instanceof Error ? error.stack : undefined,
            });

            span.recordException(error as Error);
            throw error;
          } finally {
            span.end();
          }
        }
      );
    }

    // No tracer - just execute with logging
    try {
      const result = await fn();
      const duration = Date.now() - startTime;

      // Log successful completion
      logger.debug('mcp_operation.succeeded', {
        operation,
        correlationId,
        userId,
        sessionId,
        duration,
      });

      return result;
    } catch (error) {
      const duration = Date.now() - startTime;

      // Log failure
      logger.error('mcp_operation.failed', {
        operation,
        correlationId,
        userId,
        sessionId,
        duration,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });

      throw error;
    }
  }

  /**
   * Execute a registered tool by name with arguments.
   * Useful for internal calls and testing without going through SSE.
   */
  public async executeTool(name: string, args: any, extra?: { correlationId?: string; userId?: string; sessionId?: string }): Promise<CallToolResult> {
    const tool = this.registeredTools.get(name);
    if (!tool) throw new Error(`Tool not found: ${name}`);
    const validatedArgs = tool.schema.parse(args);
    return await this.traceMcpOperation(`tool:${name}`, () => tool.handler(validatedArgs, extra), extra);
  }

  /**
   * MCP_AUTH_TOKEN check for MCP HTTP endpoints. When the variable is set, a request must carry the token
   * as `x-mcp-token`, `?token=` or `Authorization: Bearer <token>`, otherwise it gets 401. Sprint 73:
   * shared with tool-orchestrator's `/mcp/<namespace>` endpoints so they enforce the same check as `/mcp`.
   */
  protected mcpAuthMiddleware(): RequestHandler {
    return (req, res, next) => {
      const authToken = process.env.MCP_AUTH_TOKEN;
      if (authToken) {
        let providedToken = req.headers["x-mcp-token"] || req.query.token;

        // Also support Authorization: Bearer <token>
        const authHeader = req.headers["authorization"];
        if (!providedToken && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
          providedToken = authHeader.substring(7);
        }

        if (providedToken !== authToken) {
          this.getLogger().warn("mcp_server.auth_failed", {
            path: req.path,
            ip: req.ip,
          });
          res.status(401).json({ error: "Unauthorized" });
          return;
        }
      }
      next();
    };
  }

  /**
   * MCP SDK 2.0: Setup HTTP routes for MCP server.
   * Uses toNodeHandler() to create a stateless Express handler that creates a new server per request.
   */
  private setupMcpRoutes() {
    // Auth middleware - support Bearer token and custom headers
    const authMiddleware = this.mcpAuthMiddleware();

    // MCP SDK 2.0: Single /mcp endpoint using createMcpHandler + toNodeHandler
    // createMcpHandler wraps the server factory with a .fetch method compatible with toNodeHandler
    const mcpHandler = toNodeHandler(createMcpHandler(() => this.getMcpServer()));

    // Streamable HTTP transport requires both GET and POST on same endpoint:
    // - POST: Client-to-server requests (including initialize)
    // - GET: Server-to-client SSE connection for notifications
    // Use app.all() to handle both methods with the same handler
    // Pass req.body (parsed by express.json()) as the third argument to toNodeHandler
    this.app.all("/mcp", authMiddleware, (req, res) => {
      mcpHandler(req, res, req.body);
    });

    this.getLogger().info("mcp_server.routes_initialized", {
      endpoint: "/mcp",
      exposure: this.mcpExposure,
    });
  }
}

// Bit model (sprint-324, Phase 3 / BL-401): the deprecated `BaseServer` alias has been retired at the
// end of the migration window. All production and test code now extends/imports `Bit` directly. The
// `BaseServerOptions` constructor-options interface is retained as the canonical Bit options shape.
