import type { Inspection } from '@contracts';

type FieldState = Inspection['fields'][string];

/** A value of the record as indented JSON. */
export const pretty = (value: unknown): string => JSON.stringify(value, null, 2) ?? '';

/**
 * One recorded field: its value when the registry has one, "Not recorded" when it does not, "Unavailable" when it
 * could not be read (technical-architecture.md 8.3). Never an empty box that could mean either.
 */
export function FieldValue(props: { state: FieldState | undefined; value: unknown }) {
  const { state, value } = props;
  if (state === 'unavailable') return <p className="muted">Unavailable</p>;
  if (state === 'not-recorded' || value === undefined || value === null) return <p className="muted">Not recorded</p>;
  return <pre className="json">{pretty(value)}</pre>;
}
