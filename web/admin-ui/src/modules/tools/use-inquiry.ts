/**
 * The inquiry of the current page, read from and written to the address bar (technical-architecture.md 8.2).
 * Nothing about the inquiry lives anywhere else: a filter change replaces the history entry, a selection pushes one,
 * parameters this page does not change (for example `a` and `b` on the catalog) are carried along untouched, and
 * every write names the environment.
 */
import { useCallback } from 'react';
import { useSearchParams } from 'react-router';
import type { Inquiry } from '@contracts';
import { useSession } from '../../app/session';
import { parseInquiry, type InquiryKey } from '../../lib/inquiry';

export type InquiryChanges = Partial<Record<Exclude<InquiryKey, 'env'>, string | undefined>>;

export interface InquiryState {
  inquiry: Inquiry;
  /** The environment this application serves ('' until the session is read). */
  environment: string;
  /** The environment the link names; the server answers a mismatch, so it is what API requests carry. */
  linkEnvironment: string;
  /** Sets or (with `undefined` or '') removes parameters. `replace` for filters, `push` for a selection. */
  update(changes: InquiryChanges, mode: 'replace' | 'push', state?: unknown): void;
}

export function useInquiry(): InquiryState {
  const [params, setParams] = useSearchParams();
  const session = useSession();
  const environment = session.data?.environment ?? '';
  const { inquiry } = parseInquiry(params);

  const update = useCallback(
    (changes: InquiryChanges, mode: 'replace' | 'push', state?: unknown) => {
      const next = new URLSearchParams(params);
      if (environment !== '' && !next.has('env')) next.set('env', environment);
      for (const [key, value] of Object.entries(changes)) {
        if (value === undefined || value === '') next.delete(key);
        else next.set(key, value);
      }
      setParams(next, { replace: mode === 'replace', ...(state !== undefined && { state }) });
    },
    [params, setParams, environment],
  );

  return { inquiry, environment, linkEnvironment: inquiry.env ?? environment, update };
}
