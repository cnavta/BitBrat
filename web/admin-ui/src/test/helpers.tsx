import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { vi } from 'vitest';
import type { Session } from '@contracts';

export const TOOLS_MODULE = { id: 'tools', title: 'Tool workbench', basePath: '/tools', permitted: true } as const;

export function sessionFixture(overrides: Partial<Session> = {}): Session {
  return {
    authenticated: true,
    principal: { uid: 'twitch:91960688', displayName: 'Operator', method: 'oauth:twitch' },
    permissions: ['tool:inspect'],
    environment: 'staging',
    loginMethods: ['twitch', 'discord', 'token'],
    modules: [{ ...TOOLS_MODULE }],
    ...overrides,
  };
}

export const anonymousSession = (overrides: Partial<Session> = {}): Session =>
  sessionFixture({ authenticated: false, principal: undefined, permissions: [], modules: [{ ...TOOLS_MODULE, permitted: false }], ...overrides });

export interface RecordedCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  init: RequestInit;
}
export interface Reply {
  status?: number;
  body?: unknown;
}
type Handler = Reply | ((call: RecordedCall) => Reply | Promise<Reply>);

/** Replaces `fetch`. Keys are `"METHOD /path"` (query string ignored); an unlisted request fails the test loudly. */
export function installFetch(handlers: Record<string, Handler>) {
  const calls: RecordedCall[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const call: RecordedCall = {
      method,
      url,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      init,
    };
    calls.push(call);
    const handler = handlers[`${method} ${url.split('?')[0]}`];
    if (!handler) throw new Error(`Unexpected request: ${method} ${url}`);
    const reply = typeof handler === 'function' ? await handler(call) : handler;
    const text = reply.body === undefined ? '' : typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
    return new Response(text, { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return { calls, fn, callsTo: (key: string) => calls.filter((c) => `${c.method} ${c.url.split('?')[0]}` === key) };
}

/** Shows where the router is, so a test can assert a redirect. */
export function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</p>;
}

export function renderAt(ui: ReactElement, path = '/') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          {ui}
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}
