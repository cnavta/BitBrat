import { useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ApiRequestError, apiPost } from '../lib/api';
import { safeReturnTo } from '../lib/return-to';
import { SESSION_KEY, useSession } from './session';

const PROVIDER_LABEL = { twitch: 'Twitch', discord: 'Discord' } as const;
const tokenAnswer = z.object({ authenticated: z.boolean(), uid: z.string() });

/**
 * What `/login?error=<code>` says. The code comes from the address bar after a redirect from `/auth/callback`, so it is
 * untrusted: only these fixed texts are ever shown, and any other value reads as `invalid_login`.
 */
const INVALID_LOGIN_MESSAGE = 'That sign-in could not be completed. Start again from this page.';
const SIGN_IN_ERRORS: Record<string, string> = {
  access_denied: 'The sign-in was cancelled at the provider.',
  login_failed: 'The provider could not sign you in. Try again.',
  invalid_login: INVALID_LOGIN_MESSAGE,
};

function signInErrorMessage(code: string | null): string | null {
  if (!code) return null;
  const known = Object.prototype.hasOwnProperty.call(SIGN_IN_ERRORS, code) ? SIGN_IN_ERRORS[code] : undefined;
  return known ?? INVALID_LOGIN_MESSAGE;
}

/**
 * `/login`: the sign-in methods the session route reports (technical-architecture.md 7.2, 8.2). OAuth providers are
 * links (a full-page navigation: the provider answers with redirects); the token form posts to `/auth/token`.
 * The token lives only in the input while it is typed: it is not kept in state after the post, in storage or in the URL.
 */
export function LoginPage() {
  const session = useSession();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get('return_to'), '/');
  const redirectedError = signInErrorMessage(params.get('error'));
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (session.isPending) {
    return (
      <main className="centered">
        <p role="status">Loading…</p>
      </main>
    );
  }
  if (session.isError) {
    return (
      <main className="centered">
        <section className="card">
          <h1>Sign in</h1>
          <p role="alert">{session.error instanceof ApiRequestError ? session.error.message : 'The sign-in methods could not be read.'}</p>
          <button type="button" onClick={() => void session.refetch()}>
            Retry
          </button>
        </section>
      </main>
    );
  }
  if (session.data.authenticated) return <Navigate to={returnTo} replace />;

  const methods = session.data.loginMethods;
  const providers = methods.filter((m): m is keyof typeof PROVIDER_LABEL => m === 'twitch' || m === 'discord');

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const token = new FormData(form).get('token');
    form.reset(); // the value does not stay in the input once it has been sent
    if (typeof token !== 'string' || token === '') return;
    setBusy(true);
    setFailure(null);
    try {
      await apiPost('/auth/token', { token }, tokenAnswer);
      await queryClient.invalidateQueries({ queryKey: SESSION_KEY });
    } catch (err) {
      setFailure(err instanceof ApiRequestError ? err.message : 'The token could not be checked.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="centered">
      <section className="card" aria-labelledby="login-title">
        <h1 id="login-title">Sign in</h1>
        <p className="muted">
          BitBrat admin, environment <strong>{session.data.environment}</strong>
        </p>
        {providers.length > 0 && (
          <ul className="login-methods" aria-label="Sign in with">
            {providers.map((p) => (
              <li key={p}>
                <a className="button" href={`/auth/login/${p}?return_to=${encodeURIComponent(returnTo)}`}>
                  Sign in with {PROVIDER_LABEL[p]}
                </a>
              </li>
            ))}
          </ul>
        )}
        {methods.includes('token') && (
          <form onSubmit={(e) => void onSubmit(e)} aria-labelledby="token-title">
            <h2 id="token-title">API token</h2>
            <label htmlFor="token">Token</label>
            <input id="token" name="token" type="password" autoComplete="off" spellCheck={false} required />
            <button type="submit" disabled={busy}>
              Sign in with token
            </button>
          </form>
        )}
        {(failure ?? redirectedError) && (
          <p role="alert" className="error">
            {failure ?? redirectedError}
          </p>
        )}
      </section>
    </main>
  );
}
