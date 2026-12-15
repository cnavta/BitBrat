/**
 * An HTTP harness for the tools module routes: the real `mountApi` (no-store header, permission gate, error handler)
 * with the real settings loader, a fixed principal, and collaborators the test supplies. No Bit, no database.
 * The listener is bound to 127.0.0.1 and is listening before the harness is returned (see loopback-client.ts for why).
 */
import express from 'express';
import type request from 'supertest';
import { closeLoopbackServers, loopbackClient } from '../../../../../../common/__tests__/support/loopback-client';
import { mountApi } from '../../../../http/api-router';
import { loadAdminUiSettings } from '../../../../config';
import type { Principal } from '../../../../auth/principal';
import { createToolsModule } from '../../index';
import type { ToolsServices } from '../../services';

export const HARNESS_ENV: Record<string, string> = {
  TOOL_ORCHESTRATOR_URL: 'http://tool-orchestrator:3000/mcp',
  LLM_BOT_URL: 'http://llm-bot:3000',
  DATABASE_URL: 'postgres://dbuser:dbpass-fake@db:5432/bitbrat',
  ADMIN_UI_ENVIRONMENT: 'staging',
  ADMIN_UI_PUBLIC_URL: 'http://staging.bitbrat.lan:3010',
  MCP_AUTH_TOKEN: 'mcp-token-fake-value',
  ADMIN_UI_SESSION_SECRET: 'session-secret-fake-value',
  ADMIN_UI_STATIC_DIR: '/nonexistent-admin-ui-static',
};

export const INSPECTOR: Principal = { uid: 'twitch:91960688', method: 'oauth:twitch', permissions: ['tool:inspect'] };

export interface ApiHarness {
  /** `GET <path>` with the harness principal. */
  get(path: string): request.Test;
  close(): Promise<void>;
  /** Everything the module logged: `[level, event, fields]`. */
  logs: Array<[string, string, unknown]>;
}

export async function createApiHarness(options: { overrides?: Partial<ToolsServices>; env?: Record<string, string>; principal?: Principal | null } = {}): Promise<ApiHarness> {
  const logs: ApiHarness['logs'] = [];
  const logger = Object.fromEntries(
    (['debug', 'info', 'warn', 'error'] as const).map((level) => [level, (event: string, fields?: unknown) => { logs.push([level, event, fields]); }]),
  ) as never;
  const { settings } = loadAdminUiSettings({ ...HARNESS_ENV, ...options.env });
  const principal = options.principal === undefined ? INSPECTOR : options.principal;
  const app = express();
  mountApi(app, {
    settings,
    logger,
    modules: [createToolsModule(options.overrides)],
    resolvePrincipal: async () => principal,
  });
  const client = await loopbackClient(app);
  return {
    get: (path) => client.get(path),
    close: () => closeLoopbackServers(app),
    logs,
  };
}
