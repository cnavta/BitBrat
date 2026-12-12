import type { Session } from '@contracts';
import { principalLabel } from './session';

/** A signed-in person whose account may not use this part of the application (technical-architecture.md 8.3). */
export function NoAccess({ session, what }: { session: Session; what: string }) {
  return (
    <section aria-labelledby="no-access-title" className="card">
      <h1 id="no-access-title">No access</h1>
      <p>
        You are signed in as <strong>{principalLabel(session)}</strong>, but this account does not have access to {what}.
      </p>
      <p className="muted">Ask an administrator of the {session.environment} environment to grant it.</p>
    </section>
  );
}
