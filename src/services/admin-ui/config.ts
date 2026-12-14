/**
 * admin-ui settings (Sprint 75, technical-architecture.md 6.1 and 10.1).
 *
 * Read and validated once at startup. A missing required key stops startup with the key NAMED (never its
 * value). Empty strings count as unset, because compose expands an unset `${VAR}` to an empty string.
 * Secrets are held in the returned object but never appear in an error message or in `redactedSettings`.
 */
import * as path from 'path';
import { readNumericSetting, type EnvSource, type NumericSettingSpec } from '../../common/tool-lifecycle-config';

export const REQUIRED_SETTINGS = [
  'TOOL_ORCHESTRATOR_URL',
  'LLM_BOT_URL',
  'DATABASE_URL',
  'ADMIN_UI_ENVIRONMENT',
  'ADMIN_UI_PUBLIC_URL',
] as const;
export const REQUIRED_SECRETS = ['MCP_AUTH_TOKEN', 'ADMIN_UI_SESSION_SECRET'] as const;

export type LoginProvider = 'twitch' | 'discord';
const KNOWN_PROVIDERS: readonly LoginProvider[] = ['twitch', 'discord'];

export const DEFAULT_ROLE_PERMISSIONS: Record<string, string[]> = { admin: ['tool:inspect'] };

const SESSION_TTL_HOURS: NumericSettingSpec = { name: 'ADMIN_UI_SESSION_TTL_HOURS', defaultValue: 12, min: 1 };
const OBSERVE_TIMEOUT_MS: NumericSettingSpec = { name: 'ADMIN_UI_OBSERVE_TIMEOUT_MS', defaultValue: 10_000, min: 1000 };
const OBSERVATION_TTL_MS: NumericSettingSpec = { name: 'ADMIN_UI_OBSERVATION_TTL_MS', defaultValue: 15_000, min: 0, allowZero: true };
const REGISTRY_TTL_MS: NumericSettingSpec = { name: 'ADMIN_UI_REGISTRY_TTL_MS', defaultValue: 15_000, min: 0, allowZero: true };

export interface AdminUiSettings {
  toolOrchestratorUrl: string;
  llmBotUrl: string;
  databaseUrl: string;
  /** Environment name used in `env` query values; equals the execution context name. */
  environment: string;
  /** Browser-facing base URL, without a trailing slash. */
  publicUrl: string;
  mcpAuthToken: string;
  sessionSecret: string;
  /** OAuth sign-in is on only when both are set. */
  operatorLoginSecret?: string;
  oauthFlowPublicUrl?: string;
  loginProviders: LoginProvider[];
  operators: string[];
  rolePermissions: Record<string, string[]>;
  devAutoGrant: boolean;
  sessionTtlHours: number;
  observeTimeoutMs: number;
  observationTtlMs: number;
  registryTtlMs: number;
  staticDir: string;
}

export interface SettingsWarning {
  event: string;
  fields: Record<string, unknown>;
}

export class AdminUiConfigError extends Error {
  constructor(
    message: string,
    /** Setting names that are missing. */
    readonly missing: string[] = [],
    /** Setting names that are present but unusable. */
    readonly invalid: string[] = [],
  ) {
    super(message);
    this.name = 'AdminUiConfigError';
  }
}

const read = (env: EnvSource, key: string): string | undefined => {
  const raw = env[key];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
};

const list = (raw: string | undefined): string[] =>
  (raw ?? '').split(',').map((v) => v.trim()).filter((v) => v.length > 0);

const isHttpUrl = (value: string): boolean => {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Reads the settings. Throws {@link AdminUiConfigError} naming every missing required key and every
 * unusable value. Optional values that cannot be used fall back to their default and are reported as
 * `warnings`, so the caller can log them once the logger exists.
 */
export function loadAdminUiSettings(env: EnvSource = process.env): { settings: AdminUiSettings; warnings: SettingsWarning[] } {
  const missing = [...REQUIRED_SETTINGS, ...REQUIRED_SECRETS].filter((key) => read(env, key) === undefined);
  if (missing.length > 0) {
    throw new AdminUiConfigError(`admin-ui: missing required settings: ${missing.join(', ')}`, missing);
  }
  const get = (key: string): string => read(env, key) as string;

  const invalid: string[] = [];
  const publicUrl = get('ADMIN_UI_PUBLIC_URL');
  if (!isHttpUrl(publicUrl)) invalid.push('ADMIN_UI_PUBLIC_URL');
  const oauthFlowPublicUrl = read(env, 'OAUTH_FLOW_PUBLIC_URL');
  if (oauthFlowPublicUrl !== undefined && !isHttpUrl(oauthFlowPublicUrl)) invalid.push('OAUTH_FLOW_PUBLIC_URL');
  if (invalid.length > 0) {
    throw new AdminUiConfigError(`admin-ui: settings must be absolute http(s) URLs: ${invalid.join(', ')}`, [], invalid);
  }

  const warnings: SettingsWarning[] = [];
  const warnLogger = { warn: (event: string, fields?: Record<string, unknown>) => warnings.push({ event, fields: fields ?? {} }) };

  const requestedProviders = list(read(env, 'ADMIN_UI_LOGIN_PROVIDERS') ?? KNOWN_PROVIDERS.join(','));
  const loginProviders = requestedProviders.filter((p): p is LoginProvider => (KNOWN_PROVIDERS as readonly string[]).includes(p));
  const unknownProviders = requestedProviders.filter((p) => !(KNOWN_PROVIDERS as readonly string[]).includes(p));
  if (unknownProviders.length > 0) {
    warnings.push({ event: 'admin_ui.config.unknown_login_providers', fields: { setting: 'ADMIN_UI_LOGIN_PROVIDERS', ignored: unknownProviders } });
  }

  // OAuth sign-in needs both halves; one alone leaves it off, which is easy to miss.
  const operatorLoginSecret = read(env, 'OPERATOR_LOGIN_SECRET');
  if ((operatorLoginSecret === undefined) !== (oauthFlowPublicUrl === undefined)) {
    warnings.push({
      event: 'admin_ui.config.oauth_sign_in_incomplete',
      fields: { missing: operatorLoginSecret === undefined ? 'OPERATOR_LOGIN_SECRET' : 'OAUTH_FLOW_PUBLIC_URL', effect: 'OAuth sign-in is off' },
    });
  }
  // The session secret stays private to admin-ui; the login secret is shared with oauth-flow.
  if (operatorLoginSecret !== undefined && operatorLoginSecret === read(env, 'ADMIN_UI_SESSION_SECRET')) {
    warnings.push({ event: 'admin_ui.config.login_secret_reused', fields: { settings: ['OPERATOR_LOGIN_SECRET', 'ADMIN_UI_SESSION_SECRET'], advice: 'use two different secrets' } });
  }

  let rolePermissions = DEFAULT_ROLE_PERMISSIONS;
  const rawRoles = read(env, 'ADMIN_UI_ROLE_PERMISSIONS');
  if (rawRoles !== undefined) {
    const parsed = parseRolePermissions(rawRoles);
    if (parsed) rolePermissions = parsed;
    else warnings.push({ event: 'admin_ui.config.invalid_role_permissions', fields: { setting: 'ADMIN_UI_ROLE_PERMISSIONS', usingDefault: DEFAULT_ROLE_PERMISSIONS } });
  }

  const settings: AdminUiSettings = {
    toolOrchestratorUrl: get('TOOL_ORCHESTRATOR_URL'),
    llmBotUrl: get('LLM_BOT_URL'),
    databaseUrl: get('DATABASE_URL'),
    environment: get('ADMIN_UI_ENVIRONMENT'),
    publicUrl: publicUrl.replace(/\/+$/, ''),
    mcpAuthToken: get('MCP_AUTH_TOKEN'),
    sessionSecret: get('ADMIN_UI_SESSION_SECRET'),
    operatorLoginSecret,
    oauthFlowPublicUrl: oauthFlowPublicUrl?.replace(/\/+$/, ''),
    loginProviders,
    operators: list(read(env, 'ADMIN_UI_OPERATORS')),
    rolePermissions,
    devAutoGrant: read(env, 'ADMIN_UI_DEV_AUTO_GRANT')?.toLowerCase() === 'true',
    sessionTtlHours: readNumericSetting(SESSION_TTL_HOURS, env, warnLogger),
    observeTimeoutMs: readNumericSetting(OBSERVE_TIMEOUT_MS, env, warnLogger),
    observationTtlMs: readNumericSetting(OBSERVATION_TTL_MS, env, warnLogger),
    registryTtlMs: readNumericSetting(REGISTRY_TTL_MS, env, warnLogger),
    staticDir: path.resolve(read(env, 'ADMIN_UI_STATIC_DIR') ?? path.join('web', 'admin-ui', 'dist')),
  };
  return { settings, warnings };
}

function parseRolePermissions(raw: string): Record<string, string[]> | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const out: Record<string, string[]> = {};
    for (const [role, perms] of Object.entries(value as Record<string, unknown>)) {
      if (!Array.isArray(perms) || !perms.every((p) => typeof p === 'string' && p.length > 0)) return null;
      out[role] = perms as string[];
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Everything that is safe to log: no secret, no database URL, no operator list. Key names must not match the shared
 * logger's sensitive-key pattern (`key|token|secret|password|authorization|cookie|auth`), or the logger masks the value
 * (`oauthSignIn` was logged as "***" until it was renamed `providerSignIn`).
 */
export function redactedSettings(s: AdminUiSettings): Record<string, unknown> {
  return {
    environment: s.environment,
    publicUrl: s.publicUrl,
    toolOrchestratorUrl: s.toolOrchestratorUrl,
    llmBotUrl: s.llmBotUrl,
    providerSignIn: !!(s.operatorLoginSecret && s.oauthFlowPublicUrl),
    loginProviders: s.loginProviders,
    operatorCount: s.operators.length,
    roles: Object.keys(s.rolePermissions),
    devAutoGrant: s.devAutoGrant,
    sessionTtlHours: s.sessionTtlHours,
    observeTimeoutMs: s.observeTimeoutMs,
    observationTtlMs: s.observationTtlMs,
    registryTtlMs: s.registryTtlMs,
    staticDir: s.staticDir,
  };
}
