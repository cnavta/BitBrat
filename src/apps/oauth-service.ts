import { mountTwitchOAuthRoutes } from '../services/twitch-oauth';
import { createTokenStore } from '../services/firestore-token-store';
import { IConfig, ITokenStore } from '../types';
import { assertRequiredSecrets, buildConfig } from '../common/config';
import { Bit } from '../common/base-server';
import type { Logger } from '../common/logging';
import { api } from '../common/tracing';
import { mountOAuthRoutes, mountOperatorLoginRoutes, ProviderRegistry, TwitchAdapter, DiscordAdapter } from '../services/oauth';
import { createAuthTokenStore } from '../services/oauth/auth-token-store';

// Avoid direct env usage in app code; use a stable service name and central Config for port
const SERVICE_NAME = 'oauth-flow';

class OauthServer extends Bit {
  constructor(private readonly options?: { botStore?: ITokenStore; broadcasterStore?: ITokenStore; config?: Partial<IConfig> }) {
    super({
      serviceName: SERVICE_NAME,
      configOverrides: { ...((options && options.config) || {}) },
    });
    // Perform setup after BaseServer is constructed
    this.setupApp(this.getApp() as any, this.getConfig());
  }

  private setupApp(app: any, cfg: IConfig) {
    try {
      // Trace each OAuth HTTP request when tracing is enabled, so logs correlate with Cloud Trace
      app.use('/oauth', (req: any, res: any, next: any) => {
        try {
          const tracer = (this as any).getTracer?.();
          if (!tracer || typeof tracer.startActiveSpan !== 'function') return next();
          tracer.startActiveSpan(`http ${req.method} ${req.path || req.url}`, (span: api.Span) => {
            // End span when response finishes to cover the entire handler path
            res.on('finish', () => {
              try { span.end(); } catch {}
            });
            next();
          });
        } catch {
          next();
        }
      });

      // Get documentStore for OAuth token storage (uses PostgreSQL when PERSISTENCE_DRIVER=postgres)
      // Falls back to Firestore if documentStore not available
      const documentStore = this.getResource('documentStore') || this.getResource('firestore');

      const botStore: ITokenStore = this.options?.botStore || createTokenStore(cfg.tokenDocPath || 'oauth/twitch/bot', documentStore);
      const broadcasterStore: ITokenStore = this.options?.broadcasterStore || createTokenStore(cfg.broadcasterTokenDocPath || 'oauth/twitch/broadcaster', documentStore);

      // Providers are registered first: operator sign-in (Sprint 75) uses them and is mounted before everything else.
      const registry = new ProviderRegistry();
      registry.register(new TwitchAdapter(cfg));
      registry.register(new DiscordAdapter(cfg));

      // 1) Operator sign-in at /oauth/login/<provider>/..., before the legacy and generic routes so nothing else can
      //    claim the path. It answers 503 until OPERATOR_LOGIN_SECRET is set, and it never touches a token store.
      mountOperatorLoginRoutes(app, registry, {
        secret: cfg.operatorLoginSecret,
        redirectBase: cfg.operatorLoginRedirectBase,
        clients: cfg.operatorLoginClients,
      });

      // 2) Preserve legacy Twitch routes for backward compatibility
      mountTwitchOAuthRoutes(app, cfg, botStore, '/oauth/twitch/bot');
      mountTwitchOAuthRoutes(app, cfg, broadcasterStore, '/oauth/twitch/broadcaster');

      // 3) Mount new generic provider routes via ProviderRegistry (Twitch and Discord adapters registered)
      const v2Store = createAuthTokenStore(documentStore, {
        legacyFallback: {
          twitch: {
            bot: cfg.tokenDocPath || 'oauth/twitch/bot',
            broadcaster: cfg.broadcasterTokenDocPath || 'oauth/twitch/broadcaster',
          },
        },
      });
      mountOAuthRoutes(app, cfg, registry, '/oauth', v2Store);
    } catch (e) {
      const log: Logger | undefined = (app as any).locals?.logger;
      if (log) {
        log.error('Failed to mount OAuth routes', { error: (e as any)?.message || String(e) });
      } else {
        // eslint-disable-next-line no-console
        console.error('[oauth-flow] Failed to mount OAuth routes', e);
      }
    }
  }
}

export function createApp(options?: { botStore?: ITokenStore; broadcasterStore?: ITokenStore; config?: Partial<IConfig> }) {
  const server = new OauthServer(options);
  return server.getApp();
}

if (require.main === module) {
  const server = new OauthServer();
  const cfg: IConfig = buildConfig(process.env);
  // Validate required secrets using the same logic
  try { assertRequiredSecrets(cfg); } catch (e: any) { console.error('[oauth-flow] missing secrets', e?.message || e); process.exit(1); }
  server.start(cfg.port).catch((err) => {
    try {
      server.getLogger().error('failed to start', { error: (err as any)?.message || String(err) });
    } catch {
      // eslint-disable-next-line no-console
      console.error(`[${SERVICE_NAME}] failed to start`, err);
    }
    process.exit(1);
  });
}
