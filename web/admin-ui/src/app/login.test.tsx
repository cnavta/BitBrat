import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { anonymousSession, installFetch, renderAt, sessionFixture } from '../test/helpers';
import { App } from './app';

const TOKEN = 'tok_super_secret_value_123';

/** A session route whose answer changes once `/auth/token` has accepted a token. */
function tokenServer(opts: { accept: boolean; methods?: Array<'twitch' | 'discord' | 'token'> }) {
  let signedIn = false;
  return installFetch({
    'GET /api/v1/session': () => ({
      body: signedIn ? sessionFixture() : anonymousSession({ loginMethods: opts.methods ?? ['token'] }),
    }),
    'POST /auth/token': () => {
      if (!opts.accept) return { status: 401, body: { error: { code: 'unauthenticated', message: 'The token is not valid' } } };
      signedIn = true;
      return { body: { authenticated: true, uid: 'agent:1' } };
    },
  });
}

describe('the login page', () => {
  it('lists exactly the methods the session route reports: providers as links, the token as a form', async () => {
    tokenServer({ accept: true, methods: ['twitch', 'discord', 'token'] });
    renderAt(<App />, '/login?return_to=%2Ftools%2Fcompare%3Fa%3Droot');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    const twitch = screen.getByRole('link', { name: 'Sign in with Twitch' });
    expect(twitch).toHaveAttribute('href', `/auth/login/twitch?return_to=${encodeURIComponent('/tools/compare?a=root')}`);
    expect(screen.getByRole('link', { name: 'Sign in with Discord' })).toHaveAttribute('href', `/auth/login/discord?return_to=${encodeURIComponent('/tools/compare?a=root')}`);
    expect(screen.getByLabelText('Token')).toHaveAttribute('type', 'password');
    expect(screen.getByText(/environment/)).toHaveTextContent('staging');
  });

  it('shows only the token form when no provider is reported', async () => {
    tokenServer({ accept: true, methods: ['token'] });
    renderAt(<App />, '/login');
    await screen.findByLabelText('Token');
    expect(screen.queryByRole('link', { name: /Sign in with/ })).toBeNull();
  });

  it('shows no token form when the session does not offer one', async () => {
    tokenServer({ accept: true, methods: ['twitch'] });
    renderAt(<App />, '/login');
    await screen.findByRole('link', { name: 'Sign in with Twitch' });
    expect(screen.queryByLabelText('Token')).toBeNull();
    expect(screen.queryByRole('button', { name: /token/i })).toBeNull();
  });

  it('sends the token to POST /auth/token as JSON, and nowhere else', async () => {
    const { calls } = tokenServer({ accept: true });
    renderAt(<App />, '/login');
    await userEvent.type(await screen.findByLabelText('Token'), TOKEN);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with token' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ url: '/auth/token', body: { token: TOKEN } });
    expect(posts[0]?.headers['content-type']).toBe('application/json');
    // No other request carries it: not in a URL, not in a header.
    for (const c of calls) {
      expect(c.url).not.toContain(TOKEN);
      expect(JSON.stringify(c.headers)).not.toContain(TOKEN);
    }
  });

  it('does not write the token to web storage, a cookie, the address or the page', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    tokenServer({ accept: false });
    renderAt(<App />, '/login');
    await userEvent.type(await screen.findByLabelText('Token'), TOKEN);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with token' }));
    await screen.findByRole('alert');

    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain(TOKEN);
    expect(window.location.href).not.toContain(TOKEN);
    expect(screen.getByTestId('location').textContent).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect((screen.getByLabelText('Token') as HTMLInputElement).value).toBe('');
  });

  it('shows the server message for a token that is not valid, and stays on the page', async () => {
    tokenServer({ accept: false });
    renderAt(<App />, '/login');
    await userEvent.type(await screen.findByLabelText('Token'), TOKEN);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with token' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The token is not valid');
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('reports an unreachable server with fixed text', async () => {
    installFetch({
      'GET /api/v1/session': { body: anonymousSession() },
      'POST /auth/token': () => {
        throw new TypeError('connect ECONNREFUSED 10.0.0.7:3000');
      },
    });
    renderAt(<App />, '/login');
    await userEvent.type(await screen.findByLabelText('Token'), TOKEN);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with token' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The server could not be reached.');
    expect(alert.textContent).not.toContain('10.0.0.7');
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument(); // still on the sign-in page
  });

  it('after a good token, reads the session again and opens the page the visitor came for', async () => {
    const { callsTo } = tokenServer({ accept: true });
    renderAt(<App />, `/login?return_to=${encodeURIComponent('/tools/catalog?q=a')}`);
    await userEvent.type(await screen.findByLabelText('Token'), TOKEN);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with token' }));
    expect(await screen.findByRole('heading', { name: 'Tool workbench' })).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('/tools/catalog?q=a');
    expect(callsTo('GET /api/v1/session').length).toBeGreaterThanOrEqual(2);
  });

  it('sends a visitor who is already signed in straight to the return address', async () => {
    installFetch({ 'GET /api/v1/session': { body: sessionFixture() } });
    // A deeper address than the one "/" leads to, so only a real return redirect can end up here.
    renderAt(<App />, `/login?return_to=${encodeURIComponent('/tools/compare?a=root&b=ns:utility')}`);
    expect(await screen.findByRole('heading', { name: 'Tool workbench' })).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('/tools/compare?a=root&b=ns:utility');
  });

  it('ignores a return address that leaves the application', async () => {
    installFetch({ 'GET /api/v1/session': { body: sessionFixture() } });
    renderAt(<App />, `/login?return_to=${encodeURIComponent('//evil.example/x')}`);
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('login'));
    expect(screen.getByTestId('location').textContent).not.toContain('evil');
  });

  it('does not put a hostile return address into the provider links', async () => {
    tokenServer({ accept: true, methods: ['twitch'] });
    renderAt(<App />, `/login?return_to=${encodeURIComponent('https://evil.example/')}`);
    const link = await screen.findByRole('link', { name: 'Sign in with Twitch' });
    expect(link).toHaveAttribute('href', `/auth/login/twitch?return_to=${encodeURIComponent('/')}`);
  });

  it('shows a failed session read on the login page with Retry', async () => {
    installFetch({ 'GET /api/v1/session': { status: 500, body: { error: { code: 'internal_error', message: 'Unexpected error' } } } });
    renderAt(<App />, '/login');
    expect(await screen.findByRole('alert')).toHaveTextContent('Unexpected error');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
