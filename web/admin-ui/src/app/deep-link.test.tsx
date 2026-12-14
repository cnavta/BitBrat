import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { INQUIRY_URL_KEYS, type Inquiry } from '@contracts';
import { inquiryLink } from '../lib/inquiry';
import { anonymousSession, installFetch, renderAt, sessionFixture } from '../test/helpers';
import { App } from './app';

const TOKEN = 'tok_deep_link_value_456';

/** An inquiry that uses every parameter a link may carry, with characters that need escaping. */
const FULL: Inquiry = {
  q: 'ping & pong',
  ns: 'admin/tools',
  source: 'mcp',
  status: 'active',
  a: 'ns:admin,domain',
  b: 'consumer:llm-bot',
  diff: true,
  sel: 'adv:ns:admin/tools|echo',
};

function server() {
  let signedIn = false;
  return installFetch({
    'GET /api/v1/session': () => ({ body: signedIn ? sessionFixture() : anonymousSession({ loginMethods: ['token'] }) }),
    'POST /auth/token': () => {
      signedIn = true;
      return { body: { authenticated: true, uid: 'agent:1' } };
    },
  });
}

describe('a deep link opened by a visitor who is not signed in', () => {
  it.each([
    ['the comparison with every parameter', inquiryLink('/tools/compare', FULL, 'staging')],
    ['the catalogue with a filter', inquiryLink('/tools/catalog', { q: 'tavily', source: 'mcp' }, 'staging')],
    ['a path with a fragment', `${inquiryLink('/tools/inspect', { sel: 'tool:mcp:tavily-search' }, 'staging')}#fields`],
  ])('goes to /login?return_to=<path and query> and, after sign-in, returns to the same URL: %s', async (_name, deepLink) => {
    server();
    renderAt(<App />, deepLink);

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(`/login?return_to=${encodeURIComponent(deepLink)}`));
    await userEvent.type(await screen.findByLabelText('Token'), TOKEN);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with token' }));

    expect(await screen.findByRole('heading', { name: /Tool (catalog|workbench)|Compare configurations/ })).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe(deepLink);
  });

  it('uses a link that carries all nine parameters of an inquiry', () => {
    const link = inquiryLink('/tools/compare', FULL, 'staging');
    expect([...new URLSearchParams(link.split('?')[1]).keys()]).toEqual([...INQUIRY_URL_KEYS]);
  });
});
