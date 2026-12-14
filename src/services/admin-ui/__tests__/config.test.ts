import {
  AdminUiConfigError,
  DEFAULT_ROLE_PERMISSIONS,
  REQUIRED_SECRETS,
  REQUIRED_SETTINGS,
  loadAdminUiSettings,
  redactedSettings,
} from '../config';
import { redactSecrets } from '../../../common/logging';

const VALID: Record<string, string> = {
  TOOL_ORCHESTRATOR_URL: 'http://tool-orchestrator:3000/mcp',
  LLM_BOT_URL: 'http://llm-bot:3000',
  DATABASE_URL: 'postgres://dbuser:dbpass-fake@db:5432/bitbrat',
  ADMIN_UI_ENVIRONMENT: 'staging',
  ADMIN_UI_PUBLIC_URL: 'http://staging.bitbrat.lan:3010/',
  MCP_AUTH_TOKEN: 'mcp-token-fake-value',
  ADMIN_UI_SESSION_SECRET: 'session-secret-fake-value',
};

describe('admin-ui settings: required keys', () => {
  it.each([...REQUIRED_SETTINGS, ...REQUIRED_SECRETS])('a missing %s stops startup and the key is named', (key) => {
    const env = { ...VALID };
    delete env[key];
    let error: AdminUiConfigError | undefined;
    try { loadAdminUiSettings(env); } catch (e) { error = e as AdminUiConfigError; }
    expect(error).toBeInstanceOf(AdminUiConfigError);
    expect(error!.message).toContain(key);
    expect(error!.missing).toEqual([key]);
  });

  it('an empty or blank value counts as missing (compose expands an unset variable to "")', () => {
    expect(() => loadAdminUiSettings({ ...VALID, MCP_AUTH_TOKEN: '' })).toThrow(/MCP_AUTH_TOKEN/);
    expect(() => loadAdminUiSettings({ ...VALID, LLM_BOT_URL: '   ' })).toThrow(/LLM_BOT_URL/);
  });

  it('names every missing key at once', () => {
    let error: AdminUiConfigError | undefined;
    try { loadAdminUiSettings({}); } catch (e) { error = e as AdminUiConfigError; }
    expect(error!.missing).toEqual([...REQUIRED_SETTINGS, ...REQUIRED_SECRETS]);
  });

  it('an error never contains a value, a secret or a database URL', () => {
    for (const env of [{ ...VALID, ADMIN_UI_ENVIRONMENT: '' }, { ...VALID, ADMIN_UI_PUBLIC_URL: 'not a url' }]) {
      let message = '';
      try { loadAdminUiSettings(env); } catch (e) { message = (e as Error).message; }
      expect(message).not.toBe('');
      for (const secret of [VALID.MCP_AUTH_TOKEN, VALID.ADMIN_UI_SESSION_SECRET, VALID.DATABASE_URL, 'dbpass-fake', 'not a url']) {
        expect(message).not.toContain(secret);
      }
    }
  });

  it.each(['ADMIN_UI_PUBLIC_URL', 'OAUTH_FLOW_PUBLIC_URL'])('%s must be an absolute http(s) URL, and is named when it is not', (key) => {
    let error: AdminUiConfigError | undefined;
    try { loadAdminUiSettings({ ...VALID, [key]: 'ftp://host/x' }); } catch (e) { error = e as AdminUiConfigError; }
    expect(error!.invalid).toEqual([key]);
    expect(error!.message).toContain(key);
  });
});

describe('admin-ui settings: values and defaults', () => {
  it('reads the required values and strips trailing slashes from URLs the browser sees', () => {
    const { settings, warnings } = loadAdminUiSettings({ ...VALID, OAUTH_FLOW_PUBLIC_URL: 'http://staging.bitbrat.lan:3001//', OPERATOR_LOGIN_SECRET: 'login-secret-fake' });
    expect(settings).toMatchObject({
      toolOrchestratorUrl: VALID.TOOL_ORCHESTRATOR_URL,
      llmBotUrl: VALID.LLM_BOT_URL,
      environment: 'staging',
      publicUrl: 'http://staging.bitbrat.lan:3010',
      oauthFlowPublicUrl: 'http://staging.bitbrat.lan:3001',
    });
    expect(warnings).toEqual([]);
  });

  it('defaults the optional settings (TA 10.1)', () => {
    const { settings } = loadAdminUiSettings(VALID);
    expect(settings).toMatchObject({
      loginProviders: ['twitch', 'discord'],
      operators: [],
      rolePermissions: DEFAULT_ROLE_PERMISSIONS,
      devAutoGrant: false,
      sessionTtlHours: 12,
      observeTimeoutMs: 10_000,
      observationTtlMs: 15_000,
      registryTtlMs: 15_000,
    });
    expect(settings.operatorLoginSecret).toBeUndefined();
    expect(settings.oauthFlowPublicUrl).toBeUndefined();
    expect(settings.staticDir.endsWith('web/admin-ui/dist')).toBe(true);
  });

  it('reads the optional settings', () => {
    const { settings, warnings } = loadAdminUiSettings({
      ...VALID,
      ADMIN_UI_LOGIN_PROVIDERS: 'twitch',
      ADMIN_UI_OPERATORS: ' twitch:91960688 , discord:1 ,',
      ADMIN_UI_ROLE_PERMISSIONS: '{"admin":["tool:inspect","x:y"],"viewer":[]}',
      ADMIN_UI_DEV_AUTO_GRANT: 'TRUE',
      ADMIN_UI_SESSION_TTL_HOURS: '2',
      ADMIN_UI_OBSERVATION_TTL_MS: '0',
      OPERATOR_LOGIN_SECRET: 'login-secret-fake',
      OAUTH_FLOW_PUBLIC_URL: 'http://staging.bitbrat.lan:3001',
      ADMIN_UI_STATIC_DIR: '/srv/web',
    });
    expect(settings).toMatchObject({
      loginProviders: ['twitch'],
      operators: ['twitch:91960688', 'discord:1'],
      rolePermissions: { admin: ['tool:inspect', 'x:y'], viewer: [] },
      devAutoGrant: true,
      sessionTtlHours: 2,
      observationTtlMs: 0,
      operatorLoginSecret: 'login-secret-fake',
      staticDir: '/srv/web',
    });
    expect(warnings).toEqual([]);
  });

  it('falls back to the default and reports a warning for an unusable optional value', () => {
    const { settings, warnings } = loadAdminUiSettings({
      ...VALID,
      ADMIN_UI_SESSION_TTL_HOURS: 'soon',
      ADMIN_UI_OBSERVE_TIMEOUT_MS: '5',
      ADMIN_UI_ROLE_PERMISSIONS: '{not json',
      ADMIN_UI_LOGIN_PROVIDERS: 'twitch,myspace',
    });
    expect(settings.sessionTtlHours).toBe(12);
    expect(settings.observeTimeoutMs).toBe(10_000);
    expect(settings.rolePermissions).toEqual(DEFAULT_ROLE_PERMISSIONS);
    expect(settings.loginProviders).toEqual(['twitch']);
    expect(warnings.map((w) => w.event).sort()).toEqual([
      'admin_ui.config.invalid_role_permissions',
      'admin_ui.config.unknown_login_providers',
      'config.numeric_setting.invalid',
      'config.numeric_setting.invalid',
    ]);
  });

  it.each(['[]', '"admin"', '{"admin":"tool:inspect"}', '{"admin":[1]}', '{"admin":[""]}'])('rejects the role map %s', (raw) => {
    const { settings, warnings } = loadAdminUiSettings({ ...VALID, ADMIN_UI_ROLE_PERMISSIONS: raw });
    expect(settings.rolePermissions).toEqual(DEFAULT_ROLE_PERMISSIONS);
    expect(warnings.map((w) => w.event)).toContain('admin_ui.config.invalid_role_permissions');
  });

  it('the redacted view holds no secret, database URL or operator ID', () => {
    const { settings } = loadAdminUiSettings({ ...VALID, OPERATOR_LOGIN_SECRET: 'login-secret-fake', ADMIN_UI_OPERATORS: 'twitch:91960688', OAUTH_FLOW_PUBLIC_URL: 'http://x:3001' });
    const text = JSON.stringify(redactedSettings(settings));
    for (const secret of [VALID.MCP_AUTH_TOKEN, VALID.ADMIN_UI_SESSION_SECRET, 'login-secret-fake', 'dbpass-fake', 'postgres://', 'twitch:91960688']) {
      expect(text).not.toContain(secret);
    }
    expect(redactedSettings(settings)).toMatchObject({ providerSignIn: true, operatorCount: 1, environment: 'staging' });
  });

  it('the redacted view passes through the shared logger unmasked', () => {
    const { settings } = loadAdminUiSettings({ ...VALID, OPERATOR_LOGIN_SECRET: 'login-secret-fake', OAUTH_FLOW_PUBLIC_URL: 'http://x:3001' });
    const view = redactedSettings(settings);
    // The logger masks values under keys that look sensitive; the startup summary must stay readable.
    expect(redactSecrets(view)).toEqual(view);
  });
});
