import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Session } from '@contracts';
import { anonymousSession, installFetch, renderAt, sessionFixture } from '../test/helpers';
import { App } from './app';

const withSession = (session: Session, extra: Parameters<typeof installFetch>[0] = {}) =>
  installFetch({ 'GET /api/v1/session': { body: session }, ...extra });

describe('the shell', () => {
  it('shows the environment, the signed-in principal and the modules from the session route', async () => {
    withSession(sessionFixture());
    renderAt(<App />, '/tools');

    const header = await screen.findByRole('banner');
    expect(within(header).getByText('staging')).toBeInTheDocument();
    expect(header).toHaveTextContent('Environment: staging');
    expect(header).toHaveTextContent('Signed in as Operator');
    expect(header).toHaveTextContent('(oauth:twitch)');
    const nav = within(header).getByRole('navigation', { name: 'Modules' });
    expect(within(nav).getByRole('link', { name: 'Tool workbench' })).toHaveAttribute('href', '/tools');
    expect(await screen.findByRole('heading', { name: 'Tool catalog' })).toBeInTheDocument();
  });

  it('shows the uid when the principal has no display name', async () => {
    withSession(sessionFixture({ principal: { uid: 'dev:local', method: 'dev' } }));
    renderAt(<App />, '/tools');
    expect(await screen.findByText('dev:local')).toBeInTheDocument();
  });

  it('lists a module the person may not use as plain text, not a link', async () => {
    withSession(sessionFixture({ modules: [{ id: 'tools', title: 'Tool workbench', basePath: '/tools', permitted: true }, { id: 'ops', title: 'Operations', basePath: '/ops', permitted: false }] }));
    renderAt(<App />, '/tools');
    const nav = await screen.findByRole('navigation', { name: 'Modules' });
    expect(within(nav).queryByRole('link', { name: /Operations/ })).toBeNull();
    expect(within(nav).getByText('Operations (no access)')).toHaveAttribute('aria-disabled', 'true');
  });

  it('opens the first permitted module at "/"', async () => {
    withSession(sessionFixture());
    renderAt(<App />, '/');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/tools'));
    expect(await screen.findByRole('heading', { name: 'Tool catalog' })).toBeInTheDocument();
  });

  it('says "No access" for a module the session may not use, and does not render it', async () => {
    withSession(sessionFixture({ permissions: [], modules: [{ id: 'tools', title: 'Tool workbench', basePath: '/tools', permitted: false }] }));
    renderAt(<App />, '/tools');
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument();
    expect(screen.getByText(/does not have access to any module of this application/)).toBeInTheDocument();
    expect(screen.queryByText(/catalog and comparison views/)).toBeNull();
  });

  it('shows a signed-in person without access their platform ID and how access is granted', async () => {
    withSession(
      sessionFixture({
        principal: { uid: 'twitch:55501', displayName: 'Newcomer', method: 'oauth:twitch' },
        permissions: [],
        modules: [{ id: 'tools', title: 'Tool workbench', basePath: '/tools', permitted: false }],
      }),
    );
    renderAt(<App />, '/tools');
    const heading = await screen.findByRole('heading', { name: 'No access' });
    const card = heading.closest('section') as HTMLElement;
    expect(within(card).getByText('Newcomer')).toBeInTheDocument(); // the name
    expect(within(card).getByText('twitch:55501').tagName).toBe('CODE'); // and, separately, the ID an administrator needs
    expect(card).toHaveTextContent('Platform ID: twitch:55501');
    expect(card).toHaveTextContent('ask an administrator of the staging environment to add this ID to the operators or to give the account the admin role');
  });

  it('shows the same page at "/" when no module is permitted at all, with the ID', async () => {
    withSession(sessionFixture({ principal: { uid: 'discord:777', method: 'oauth:discord' }, permissions: [], modules: [{ id: 'tools', title: 'Tool workbench', basePath: '/tools', permitted: false }] }));
    renderAt(<App />, '/');
    const heading = await screen.findByRole('heading', { name: 'No access' });
    expect(heading.closest('section')).toHaveTextContent('Platform ID: discord:777');
  });

  it('says "No access" for one module when another one is permitted', async () => {
    withSession(sessionFixture({ modules: [{ id: 'tools', title: 'Tool workbench', basePath: '/tools', permitted: false }, { id: 'ops', title: 'Operations', basePath: '/ops', permitted: true }] }));
    renderAt(<App />, '/tools');
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument();
    expect(screen.getByText(/does not have access to Tool workbench/)).toBeInTheDocument();
  });

  it('shows "Page not found" for an unknown address inside the shell', async () => {
    withSession(sessionFixture());
    renderAt(<App />, '/nothing/here');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });

  it('sends a visitor who is not signed in to /login with the address to come back to', async () => {
    withSession(anonymousSession());
    renderAt(<App />, '/tools/compare?a=root&b=ns:utility');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login?return_to='));
    expect(screen.getByTestId('location').textContent).toBe(`/login?return_to=${encodeURIComponent('/tools/compare?a=root&b=ns:utility')}`);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows a failed session read with the server message and retries on request', async () => {
    let attempts = 0;
    installFetch({
      'GET /api/v1/session': () => {
        attempts += 1;
        return attempts === 1 ? { status: 500, body: { error: { code: 'internal_error', message: 'Unexpected error' } } } : { body: sessionFixture() };
      },
    });
    renderAt(<App />, '/tools');
    expect(await screen.findByRole('alert')).toHaveTextContent('Unexpected error');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Tool catalog' })).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it('signs out with a JSON POST and returns to the sign-in page', async () => {
    let signedIn = true;
    const { callsTo } = installFetch({
      'GET /api/v1/session': () => ({ body: signedIn ? sessionFixture() : anonymousSession() }),
      'POST /auth/logout': () => {
        signedIn = false;
        return { body: { authenticated: false } };
      },
    });
    renderAt(<App />, '/tools');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('/login'));
    const [call] = callsTo('POST /auth/logout');
    expect(call?.headers['content-type']).toBe('application/json');
  });

  it('has one polite live region, a skip link and a labelled main landmark target', async () => {
    withSession(sessionFixture());
    renderAt(<App />, '/tools');
    await screen.findByRole('banner');
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
  });
});
