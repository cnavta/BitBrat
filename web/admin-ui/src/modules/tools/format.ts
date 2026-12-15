import type { CatalogResponse } from '@contracts';

/** A capture or snapshot time as plain text, always UTC, so what is read aloud and what is tested agree. */
export function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

type Identity = NonNullable<CatalogResponse['observedNames']>[number]['identity'];

/** How an observed name is tied to the registry: the evidence in words, never a bare guess. */
export function describeIdentity(identity: Identity): string {
  if (identity.kind === 'unresolved') return 'unresolved';
  const missing = identity.registryRecord === 'missing' ? '; no registry record' : '';
  return `${identity.toolId} (registry ID asserted by endpoint${missing})`;
}
