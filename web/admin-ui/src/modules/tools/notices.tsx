import { ApiRequestError, CatalogUnavailableError, EnvironmentMismatchError } from '../../lib/api';

/**
 * A failed read, in words (technical-architecture.md 8.3). Two outcomes are never merged: the registry or a service
 * could not be read (this component, with Retry) and a read that worked but found nothing (the view's own text).
 */
export function Failure(props: { title: string; fallback: string; error: unknown; linkEnvironment: string; onRetry(): void }) {
  const { title, fallback, error, linkEnvironment, onRetry } = props;
  if (error instanceof EnvironmentMismatchError) {
    return (
      <div role="alert" className="notice">
        <h2>Wrong environment</h2>
        <p>
          This link is for environment {linkEnvironment}; you are on {error.serverEnvironment ?? 'this server'}.
        </p>
      </div>
    );
  }
  const detail = error instanceof ApiRequestError ? error.message : fallback;
  const registry = error instanceof CatalogUnavailableError && error.registryCode ? ` (${error.registryCode})` : '';
  return (
    <div role="alert" className="notice notice-error">
      <h2>{title}</h2>
      <p>
        {detail}
        {registry}
      </p>
      <button type="button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}
