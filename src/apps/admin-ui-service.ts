/**
 * admin-ui: the platform's administrative web UI and read API (Sprint 75, technical-architecture.md 6).
 *
 * A generic Bit with a module system; the first module is the tool workbench. It serves the web application,
 * one read HTTP API under `/api/v1` and the universal `bit.*` control plane over MCP. Wiring only: settings,
 * routes and modules live in `src/services/admin-ui`.
 */
import type { Request, Response } from 'express';
import { Bit } from '../common/base-server';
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
}

export class AdminUiServer extends Bit {
  readonly settings: AdminUiSettings;
  private readonly modules: AdminModule[];

  constructor(options: AdminUiServerOptions = {}) {
    // Settings are read and validated once, before anything is served. A missing key stops startup, named.
    const loaded = loadAdminUiSettings(options.env ?? process.env);
    // registerRootRoute: false, so `GET /` is the web application and not the base class's JSON (D-20).
    super({ serviceName: SERVICE_NAME, mcpExposure: 'platform-only', registerRootRoute: false });
    this.settings = loaded.settings;
    this.modules = options.modules ?? [toolsModule];
    this.reportSettings(loaded.warnings);
    this.mountHttp();
  }

  private reportSettings(warnings: SettingsWarning[]): void {
    const logger = this.getLogger();
    for (const w of warnings) logger.warn(w.event, w.fields);
    logger.info('admin_ui.config_loaded', redactedSettings(this.settings));
  }

  private mountHttp(): void {
    const app = this.getApp();
    const logger = this.getLogger();
    // The base class has registered /healthz, /readyz, /livez, /_debug/* and /mcp. Everything below is after them.
    mountApi(app, { settings: this.settings, logger, modules: this.modules });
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
