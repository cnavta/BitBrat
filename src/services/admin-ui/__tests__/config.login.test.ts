import { loadAdminUiSettings } from '../config';

const VALID = {
  TOOL_ORCHESTRATOR_URL: 'http://tool-orchestrator:3000/mcp',
  LLM_BOT_URL: 'http://llm-bot:3000',
  DATABASE_URL: 'postgres://u:p@db:5432/x',
  ADMIN_UI_ENVIRONMENT: 'staging',
  ADMIN_UI_PUBLIC_URL: 'http://staging.example.test:3020',
  MCP_AUTH_TOKEN: 'mcp-token-fake',
  ADMIN_UI_SESSION_SECRET: 'session-secret-fake',
};

describe('admin-ui settings: OAuth sign-in (BL-031)', () => {
  const events = (env: Record<string, string>) => loadAdminUiSettings({ ...VALID, ...env }).warnings.map((w) => w.event);

  it('says nothing when both halves are set, or neither', () => {
    expect(events({ OPERATOR_LOGIN_SECRET: 'login-secret-fake', OAUTH_FLOW_PUBLIC_URL: 'http://oauth:3001' })).toEqual([]);
    expect(events({})).toEqual([]);
  });

  it('warns, naming the missing half, when only one is set; sign-in stays off', () => {
    const noUrl = loadAdminUiSettings({ ...VALID, OPERATOR_LOGIN_SECRET: 'login-secret-fake' });
    expect(noUrl.warnings).toEqual([{ event: 'admin_ui.config.oauth_sign_in_incomplete', fields: { missing: 'OAUTH_FLOW_PUBLIC_URL', effect: 'OAuth sign-in is off' } }]);
    const noSecret = loadAdminUiSettings({ ...VALID, OAUTH_FLOW_PUBLIC_URL: 'http://oauth:3001' });
    expect(noSecret.warnings).toEqual([{ event: 'admin_ui.config.oauth_sign_in_incomplete', fields: { missing: 'OPERATOR_LOGIN_SECRET', effect: 'OAuth sign-in is off' } }]);
  });

  it('a blank value counts as unset', () => {
    expect(events({ OPERATOR_LOGIN_SECRET: '  ', OAUTH_FLOW_PUBLIC_URL: '' })).toEqual([]);
  });

  it('warns when the login secret is the session secret, without printing either', () => {
    const { warnings } = loadAdminUiSettings({ ...VALID, OPERATOR_LOGIN_SECRET: 'session-secret-fake', OAUTH_FLOW_PUBLIC_URL: 'http://oauth:3001' });
    expect(warnings.map((w) => w.event)).toEqual(['admin_ui.config.login_secret_reused']);
    expect(JSON.stringify(warnings)).not.toContain('session-secret-fake');
  });

  it('keeps the settings as before', () => {
    const { settings } = loadAdminUiSettings({ ...VALID, OPERATOR_LOGIN_SECRET: 'login-secret-fake', OAUTH_FLOW_PUBLIC_URL: 'http://oauth:3001/' });
    expect(settings.operatorLoginSecret).toBe('login-secret-fake');
    expect(settings.oauthFlowPublicUrl).toBe('http://oauth:3001');
  });
});
