/**
 * Shared types for BitBrat
 */

export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'trace';

/**
 * Central application configuration object.
 * All services should obtain runtime configuration via the config framework (src/common/config.ts)
 * and use this interface to ensure type safety and traceability.
 */
export interface IConfig {
  /** Service HTTP port */
  port: number;
  /** Log verbosity */
  logLevel: LogLevel;

  commandSigil?: string;
  /** Twitch integration master switch */
  twitchEnabled?: boolean;
  /** Disable live Twitch connections (useful for tests/CI) */
  twitchDisableConnect?: boolean;
  /** Optional bot username (IRC) */
  twitchBotUsername?: string;
  /** Bot access token for IRC-capable identity (secret) */
  twitchBotAccessToken?: string; // secret
  /** Bot Twitch user id */
  twitchBotUserId?: string;
  /** Twitch application client id */
  twitchClientId?: string;
  /** Twitch application client secret (sensitive) */
  twitchClientSecret?: string; // secret
  /** Explicit redirect URI override for OAuth callbacks */
  twitchRedirectUri?: string;
  /** Requested OAuth scopes for Twitch authorization */
  twitchScopes: string[]; // for OAuth
  /** Twitch channel list (e.g., ["#mychannel"]) */
  twitchChannels: string[];

  /** Whitelisted commands (if permissions are enforced upstream) */
  commandWhitelist?: string[];

  /** Secret used to sign OAuth state HMAC */
  oauthStateSecret?: string; // secret for state HMAC
  /** Operator sign-in (Sprint 75): HMAC key shared with admin-ui; sign-in answers 503 when unset */
  operatorLoginSecret?: string;
  /** Public base URL of oauth-flow; the provider redirect URI is `<base>/oauth/login/<provider>/callback` */
  operatorLoginRedirectBase?: string;
  /** Comma-separated `name=url` pairs: the clients that may start a sign-in and the URL they are handed back to */
  operatorLoginClients?: string;

  /** Enable Firestore usage for token storage and other persistence */
  firestoreEnabled?: boolean;
  /** Firestore logical document path for the bot token (without trailing '/token') */
  tokenDocPath?: string;
  /** Firestore logical document path for the broadcaster token (without trailing '/token') */
  broadcasterTokenDocPath?: string;
  /** Firestore logical document path for the Discord broadcaster token (without trailing '/token') */
  discordBroadcasterTokenDocPath?: string;

  /** Message bus prefix, e.g., "dev." */
  busPrefix?: string;
  /** Default max retries for publishers */
  publishMaxRetries?: number;

  /** Discord integration master switch */
  discordEnabled?: boolean;
  /** Discord bot token (sensitive) */
  discordBotToken?: string; // secret
  /** Single Discord guild (server) to operate in */
  discordGuildId?: string;
  /** Allowlisted Discord channel IDs to listen in */
  discordChannels?: string[];
  /** If true, Discord ingress will read bot token from token store V2 (authTokens/discord/bot) */
  discordUseTokenStore?: boolean;
  /** If true, and store does not have a token, fallback to env discordBotToken */
  discordAllowEnvFallback?: boolean;
  /** Optional poll interval in ms to check for Discord bot token rotation; default 60000 */
  discordTokenPollMs?: number;

  /** Optional Discord OAuth client id (used for adapter skeleton) */
  discordClientId?: string;
  /** Optional Discord OAuth client secret (used for adapter skeleton) */
  discordClientSecret?: string;
  /** Optional Discord OAuth redirect URI (used for adapter skeleton) */
  discordRedirectUri?: string;
  /** Optional Discord OAuth scopes (used for adapter skeleton) */
  discordOauthScopes?: string[];
  /** Optional Discord OAuth permissions (bitmask, used for bot authorization) */
  discordOauthPermissions?: number;
  /** Discord application public key for Interactions API webhook signature verification (Ed25519) */
  discordPublicKey?: string;

  /** Twilio integration master switch */
  twilioEnabled?: boolean;
  /** Twilio Account SID */
  twilioAccountSid?: string;
  /** Twilio Auth Token (sensitive) */
  twilioAuthToken?: string;
  /** Twilio API Key */
  twilioApiKey?: string;
  /** Twilio API Secret (sensitive) */
  twilioApiSecret?: string;
  /** Twilio Chat Service SID */
  twilioChatServiceSid?: string;
  /** Twilio identity for the bot */
  twilioIdentity?: string;
  /** Authorized debug users (connector:username list) - DEPRECATED: Use platform-specific fields */
  debugUsers?: string[];

  /** Slack integration master switch */
  slackEnabled?: boolean;
  /** Slack Bot Token (xoxb-..., OAuth2) */
  slackBotToken?: string; // secret
  /** Slack App Token (xapp-..., Socket Mode) */
  slackAppToken?: string; // secret
  /** Slack Signing Secret (webhook signature verification) */
  slackSigningSecret?: string; // secret

  /**
   * Debug Mode Configuration (Sprint 371)
   * Platform-specific comma-separated lists of authorized debug users.
   * User identifiers are platform-specific:
   * - Slack: User IDs (e.g., "U0123456789,U9876543210")
   * - Twitch: Usernames (e.g., "christophernavta,admin_user")
   * - Discord: User IDs (snowflakes, e.g., "123456789012345678,987654321098765432")
   *
   * @since Sprint 371
   */
  debugUsersSlack?: string;
  debugUsersTwitch?: string;
  debugUsersDiscord?: string;

  /**
   * Long-Running Task Feedback Configuration (Sprint 377)
   *
   * Controls automatic progress feedback for operations that exceed configured thresholds.
   *
   * @since Sprint 377
   */
  /** Enable progress feedback feature (default: true) */
  progressEnabled?: boolean;
  /** Use custom LLM-generated messages instead of templates (default: false, Phase 1) */
  progressUseCustom?: boolean;
  /** Time threshold (ms) before sending initial progress message (default: 2000) */
  progressInitialThresholdMs?: number;
  /** Interval (ms) between subsequent progress updates (default: 5000) */
  progressUpdateIntervalMs?: number;
  /** Time threshold (ms) before sending timeout warning (default: 30000) */
  progressTimeoutThresholdMs?: number;

  /**
   * Redis Configuration (Sprint 1: Distributed Idempotency Layer)
   *
   * Redis is used for distributed idempotency and deduplication across service instances.
   * This prevents duplicate message processing during platform restarts, deploys, or crashes.
   *
   * @since Sprint 1
   */
  /** Redis connection URL (format: redis://host:port or redis://user:pass@host:port) */
  redisUrl?: string;
  /** Enable Redis-backed idempotency middleware (default: false, opt-in per service) */
  redisIdempotencyEnabled?: boolean;
  /** Default TTL (seconds) for idempotency keys (default: 300 = 5 minutes) */
  redisIdempotencyDefaultTtlSeconds?: number;
}

export interface TwitchTokenData {
  accessToken: string;
  refreshToken?: string | null;
  scope?: string[];
  expiresIn?: number | null; // seconds
  obtainmentTimestamp?: number | null; // epoch ms
  userId?: string | null; // Twitch user ID associated with the token
}

export interface ITokenStore {
  getToken(): Promise<TwitchTokenData | null>;
  setToken(token: TwitchTokenData): Promise<void>;
}


//export * from './gateways';
export * from './events';

/**
 * Event Context Types
 *
 * AsyncLocalStorage-based context propagation for automatic correlation
 * across async operations. See documentation/technical-architecture/agent-centric-logging-v1.md
 */
export type { EventContext } from '../common/event-context';
export {
  runWithEventContext,
  getEventContext,
  getContextField,
  updateEventContext,
  hasEventContext,
} from '../common/event-context';
