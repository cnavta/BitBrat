import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { sessionSchema, type Session } from '@contracts';
import { z } from 'zod';
import { apiGet, apiPost } from '../lib/api';

export const SESSION_KEY = ['session'] as const;

/** `GET /api/v1/session`. A visitor who is not signed in gets `authenticated: false`, not an error. */
export function useSession() {
  return useQuery({
    queryKey: SESSION_KEY,
    queryFn: ({ signal }) => apiGet('/api/v1/session', sessionSchema, { signal }),
    staleTime: 30_000,
    retry: false,
  });
}

const signOutAnswer = z.object({ authenticated: z.boolean() });

export function useSignOut() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiPost('/auth/logout', {}, signOutAnswer),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SESSION_KEY }),
  });
}

/** The first module the session may use, for the page shown at `/`. */
export function firstPermittedModule(session: Session): Session['modules'][number] | undefined {
  return session.modules.find((m) => m.permitted);
}

/** The name shown for the signed-in principal. */
export function principalLabel(session: Session): string {
  const p = session.principal;
  return p ? (p.displayName ?? p.uid) : '';
}
