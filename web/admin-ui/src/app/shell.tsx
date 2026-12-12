import { NavLink, Navigate, Outlet, useLocation } from 'react-router';
import { ApiRequestError } from '../lib/api';
import { loginPath } from '../lib/return-to';
import { NoAccess } from './no-access';
import { firstPermittedModule, principalLabel, useSession, useSignOut } from './session';

/**
 * The frame of every signed-in page: the environment, who is signed in, the modules, and one polite live region
 * for status messages (technical-architecture.md 8.4). Visitors who are not signed in are sent to `/login` and come
 * back to the same address afterwards (8.2).
 */
export function Shell() {
  const session = useSession();
  const location = useLocation();
  const signOut = useSignOut();

  if (session.isPending) {
    return (
      <main className="centered">
        <p role="status">Loading…</p>
      </main>
    );
  }
  if (session.isError) {
    const detail = session.error instanceof ApiRequestError ? session.error.message : 'The session could not be read.';
    return (
      <main className="centered">
        <section className="card" aria-labelledby="session-error-title">
          <h1 id="session-error-title">The session could not be read</h1>
          <p role="alert">{detail}</p>
          <button type="button" onClick={() => void session.refetch()}>
            Retry
          </button>
        </section>
      </main>
    );
  }

  const data = session.data;
  if (!data.authenticated) return <Navigate to={loginPath(location)} replace />;

  const anyModule = firstPermittedModule(data) !== undefined;
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="shell-header">
        <p className="brand">BitBrat admin</p>
        <p className="env-badge" data-environment={data.environment}>
          Environment: <strong>{data.environment}</strong>
        </p>
        <nav aria-label="Modules">
          <ul className="module-nav">
            {data.modules.map((m) => (
              <li key={m.id}>
                {m.permitted ? (
                  <NavLink to={m.basePath}>{m.title}</NavLink>
                ) : (
                  <span aria-disabled="true" className="muted">
                    {m.title} (no access)
                  </span>
                )}
              </li>
            ))}
          </ul>
        </nav>
        <p className="who">
          Signed in as <strong>{principalLabel(data)}</strong>
          {data.principal && <span className="muted"> ({data.principal.method})</span>}
        </p>
        <button type="button" onClick={() => signOut.mutate()} disabled={signOut.isPending}>
          Sign out
        </button>
      </header>
      <main id="main" tabIndex={-1}>
        {anyModule ? <Outlet /> : <NoAccess session={data} what="any module of this application" />}
      </main>
      {/* The one live region for status changes (capture finished, failed, ...). */}
      <div id="status-region" role="status" aria-live="polite" className="visually-hidden" />
    </div>
  );
}
