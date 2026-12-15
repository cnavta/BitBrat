import { buildConfig, safeConfig } from './config';

describe('operator sign-in settings in the shared config (Sprint 75)', () => {
  it('reads the three optional settings from the environment', () => {
    const cfg = buildConfig({
      OPERATOR_LOGIN_SECRET: 'shh-secret',
      OPERATOR_LOGIN_REDIRECT_BASE: 'http://staging.example.test:3001',
      OPERATOR_LOGIN_CLIENTS: 'admin-ui=http://staging.example.test:3020/auth/callback',
    } as NodeJS.ProcessEnv);
    expect(cfg.operatorLoginSecret).toBe('shh-secret');
    expect(cfg.operatorLoginRedirectBase).toBe('http://staging.example.test:3001');
    expect(cfg.operatorLoginClients).toBe('admin-ui=http://staging.example.test:3020/auth/callback');
  });

  it('leaves them unset when absent or empty, so sign-in stays off', () => {
    for (const env of [{}, { OPERATOR_LOGIN_SECRET: '', OPERATOR_LOGIN_REDIRECT_BASE: '', OPERATOR_LOGIN_CLIENTS: '' }]) {
      const cfg = buildConfig(env as NodeJS.ProcessEnv);
      expect(cfg.operatorLoginSecret).toBeUndefined();
      expect(cfg.operatorLoginRedirectBase).toBeUndefined();
      expect(cfg.operatorLoginClients).toBeUndefined();
    }
  });

  it('accepts the settings as overrides (used by tests and by the app factory)', () => {
    const cfg = buildConfig({} as NodeJS.ProcessEnv, { operatorLoginSecret: 's', operatorLoginRedirectBase: 'http://x.test', operatorLoginClients: 'a=http://y.test/cb' });
    expect(cfg.operatorLoginSecret).toBe('s');
    expect(cfg.operatorLoginRedirectBase).toBe('http://x.test');
    expect(cfg.operatorLoginClients).toBe('a=http://y.test/cb');
  });

  it('redacts the secret, and only the secret, in the loggable form', () => {
    const cfg = buildConfig({
      OPERATOR_LOGIN_SECRET: 'shh-secret',
      OPERATOR_LOGIN_REDIRECT_BASE: 'http://staging.example.test:3001',
      OPERATOR_LOGIN_CLIENTS: 'admin-ui=http://staging.example.test:3020/auth/callback',
    } as NodeJS.ProcessEnv);
    const safe = safeConfig(cfg);
    expect(safe.operatorLoginSecret).toBe('***REDACTED***');
    expect(JSON.stringify(safe)).not.toContain('shh-secret');
    expect(safe.operatorLoginRedirectBase).toBe('http://staging.example.test:3001');
    expect(safe.operatorLoginClients).toBe('admin-ui=http://staging.example.test:3020/auth/callback');
    expect(safeConfig(buildConfig({} as NodeJS.ProcessEnv)).operatorLoginSecret).toBeUndefined();
  });
});
