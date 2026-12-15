/**
 * admin-ui: the platform's administrative web UI and read API (Sprint 75, technical-architecture.md 6).
 *
 * A generic Bit with a module system; the first module is the tool workbench. It serves the web application,
 * one read HTTP API under `/api/v1` and the universal `bit.*` control plane over MCP. Wiring only: settings,
 * routes and modules live in `src/services/admin-ui`.
 */
import type { Request, Response } from 'express';
import { Bit } from '../common/base-server';
import { AuthService } from '../common/auth/api-token-auth';
import { DocumentStoreUserRepo } from '../services/auth/user-repo';
import type { IDocumentStore } from '../common/persistence/interfaces';
import { TokenAuthenticator, type TokenVerifier } from '../services/admin-ui/auth/api-token-auth';
import { JtiStore } from '../services/admin-ui/auth/jti-store';
import { mountAuthRoutes } from '../services/admin-ui/auth/login-routes';
import { PermissionResolver, type UserLookup } from '../services/admin-ui/auth/permission-resolver';
import { createPrincipalResolver } from '../services/admin-ui/auth/principal';
import { AdminUiConfigError, loadAdminUiSettings, redactedSettings, type AdminUiSettings, type SettingsWarning } from '../services/admin-ui/config';
import { mountApi } from '../services/admin-ui/http/api-router';
import { mountStatic } from '../services/admin-ui/http/static';
import type { AdminModule } from '../services/admin-ui/modules/module';
import { toolsModule } from '../services/admin-ui/modules/tools';

const SERVICE_NAME = 'admin-ui';

export interface AdminUiServerOptions {
  /** Settings source; defaults to `process.env`. Tests pass their own. */
  env?: Record<string, string | undefined>;
  /** Modules to mount; defaults to the tool workbench. */
  modules?: AdminModule[];
  /** API-token verifier; defaults to the shared AuthService over the document store (created on first use). */
  tokenVerifier?: TokenVerifier;
  /** Reads `auth_users` rows to resolve a signed-in human's roles; defaults to the document store (created on first use). */
  users?: UserLookup;
}

/** How long a validated token, and so a session's permissions, is remembered (technical-architecture.md 7.5). */
const TOKEN_CACHE_TTL_MS = 60_000;

export class AdminUiServer extends Bit {
  readonly settings: AdminUiSettings;
  private readonly modules: AdminModule[];
  private verifier?: TokenVerifier;
  private users?: UserLookup;

  constructor(options: AdminUiServerOptions = {}) {
    // Settings are read and validated once, before anything is served. A missing key stops startup, named.
    const loaded = loadAdminUiSettings(options.env ?? process.env);
    // registerRootRoute: false, so `GET /` is the web application and not the base class's JSON (D-20).
    super({ serviceName: SERVICE_NAME, mcpExposure: 'platform-only', registerRootRoute: false });
    this.settings = loaded.settings;
    this.modules = options.modules ?? [toolsModule];
    this.verifier = options.tokenVerifier;
    this.users = options.users;
    this.reportSettings(loaded.warnings);
    this.mountHttp();
  }

  private reportSettings(warnings: SettingsWarning[]): void {
    const logger = this.getLogger();
    for (const w of warnings) logger.warn(w.event, w.fields);
    logger.info('admin_ui.config_loaded', redactedSettings(this.settings));
    if (this.settings.devAutoGrant) {
      // Local development only (env/local/admin-ui.yaml). A request with no credentials acts as dev:local.
      logger.warn('admin_ui.dev_auto_grant_enabled', { uid: 'dev:local', message: 'Requests without credentials get every module permission. Never enable this outside local development.' });
    }
  }

  /** The token verifier: injected, or the shared AuthService over the document store (resources start asynchronously). */
  private tokenVerifier(): TokenVerifier {
    if (!this.verifier) {
      const store = this.getResource<IDocumentStore>('documentStore');
      if (!store) throw new Error('documentStore resource is not available');
      this.verifier = new AuthService(store, this.getLogger(), (store as { pool?: unknown }).pool, { cacheTtlMs: TOKEN_CACHE_TTL_MS });
    }
    return this.verifier;
  }

  /** `auth_users` over the document store; read only (`getById`). Created on first use, like the token verifier. */
  private userLookup(): UserLookup {
    if (!this.users) {
      const store = this.getResource<IDocumentStore>('documentStore');
      if (!store) throw new Error('documentStore resource is not available');
      this.users = new DocumentStoreUserRepo(store);
    }
    return this.users;
  }

  private mountHttp(): void {
    const app = this.getApp();
    const logger = this.getLogger();
    const tokens = new TokenAuthenticator(() => this.tokenVerifier(), logger);
    const permissions = new PermissionResolver({ settings: this.settings, modules: this.modules, users: () => this.userLookup(), logger });
    const resolvePrincipal = createPrincipalResolver({ settings: this.settings, modules: this.modules, tokens, permissions });
    // The base class has registered /healthz, /readyz, /livez, /_debug/* and /mcp. Everything below is after them.
    mountAuthRoutes(app, { settings: this.settings, logger, tokens, jtis: new JtiStore() });
    mountApi(app, { settings: this.settings, logger, modules: this.modules, resolvePrincipal });
    mountStatic(app, { staticDir: this.settings.staticDir, logger });
    // Anything else (a POST to an unknown path, for instance) is a plain 404.
    app.use((_req: Request, res: Response) => {
      res.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
    });
  }
}

if (require.main === module) {
  let server: AdminUiServer;
  try {
    server = new AdminUiServer();
  } catch (err) {
    // A missing or unusable setting is named in the message; values and secrets never are.
    // eslint-disable-next-line no-console
    console.error(`[${SERVICE_NAME}] ${err instanceof AdminUiConfigError ? err.message : `failed to start: ${(err as Error)?.message ?? err}`}`);
    process.exit(1);
  }
  const port = parseInt(process.env.PORT || '3000', 10);
  server.start(port).catch((err) => {
    // eslint-disable-next-line no-console
    console.error(`[${SERVICE_NAME}] failed to start`, err);
    process.exit(1);
  });
}
