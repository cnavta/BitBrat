import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { catalogResponseSchema, type CatalogResponse } from '@contracts';
import { ApiRequestError, CatalogUnavailableError, EnvironmentMismatchError } from '../../lib/api';
import { apiGet } from '../../lib/api';
import { inquiryApiPath } from '../../lib/inquiry';
import { describeIdentity, formatTime } from './format';
import { useInquiry } from './use-inquiry';

const CATALOG_KEYS = ['q', 'ns', 'source', 'status', 'a', 'b'] as const;

/** The registry as a searchable table (technical-architecture.md 8.3, UIS `catalog`). All state is in the URL. */
export function CatalogView() {
  const { inquiry, environment, linkEnvironment, update } = useInquiry();
  const path = inquiryApiPath('/api/v1/tools/catalog', inquiry, linkEnvironment, { keys: CATALOG_KEYS });
  const query = useQuery({
    queryKey: ['tools', 'catalog', path],
    queryFn: ({ signal }) => apiGet(path, catalogResponseSchema, { signal }),
    placeholderData: keepPreviousData,
    retry: false,
    enabled: environment !== '',
  });

  return (
    <section aria-labelledby="catalog-title">
      <h1 id="catalog-title">Tool catalog</h1>
      <form
        role="search"
        className="filters"
        key={inquiry.q ?? ''}
        onSubmit={(e) => {
          e.preventDefault();
          const value = new FormData(e.currentTarget).get('q');
          update({ q: typeof value === 'string' ? value.trim() : undefined }, 'replace');
        }}
      >
        <label>
          Search tools
          <input type="search" name="q" defaultValue={inquiry.q ?? ''} maxLength={200} />
        </label>
        <button type="submit">Search</button>
      </form>

      {query.isError && !query.data ? (
        <Failure error={query.error} linkEnvironment={linkEnvironment} onRetry={() => void query.refetch()} />
      ) : query.data ? (
        <Results
          data={query.data}
          selected={inquiry.sel}
          source={inquiry.source}
          ns={inquiry.ns}
          status={inquiry.status}
          onFilter={(c) => update(c, 'replace')}
          onSelect={(sel) => update({ sel }, 'push')}
        />
      ) : (
        <p className="muted">Loading…</p>
      )}
    </section>
  );
}

function Failure({ error, linkEnvironment, onRetry }: { error: unknown; linkEnvironment: string; onRetry: () => void }) {
  if (error instanceof EnvironmentMismatchError) {
    const served = error.serverEnvironment ?? 'this server';
    return (
      <div role="alert" className="notice">
        <h2>Wrong environment</h2>
        <p>
          This link is for environment {linkEnvironment}; you are on {served}.
        </p>
      </div>
    );
  }
  const detail = error instanceof ApiRequestError ? error.message : 'The catalog could not be read.';
  const registry = error instanceof CatalogUnavailableError && error.registryCode ? ` (${error.registryCode})` : '';
  return (
    <div role="alert" className="notice notice-error">
      <h2>Catalog unavailable</h2>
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

interface ResultsProps {
  data: CatalogResponse;
  selected: string | undefined;
  source: string | undefined;
  ns: string | undefined;
  status: string | undefined;
  onFilter(changes: { ns?: string | undefined; source?: string | undefined; status?: string | undefined }): void;
  onSelect(sel: string): void;
}

function Results({ data, selected, source, ns, status, onFilter, onSelect }: ResultsProps) {
  return (
    <>
      <div className="filters">
        <FacetSelect label="Namespace" value={ns} facets={data.facets.namespaces} onChange={(v) => onFilter({ ns: v })} />
        <FacetSelect label="Source" value={source} facets={data.facets.sources} onChange={(v) => onFilter({ source: v })} />
        <FacetSelect label="Status" value={status} facets={data.facets.statuses} onChange={(v) => onFilter({ status: v })} />
      </div>
      <p className="muted">
        {data.total} {data.total === 1 ? 'tool' : 'tools'}, registry read {formatTime(data.registry.snapshotAt)}
      </p>

      {data.observedNames && data.observedNames.length > 0 && (
        <table className="data" aria-label="Observed names">
          <caption>Observed names: advertised by an endpoint of the active comparison</caption>
          <thead>
            <tr>
              <th scope="col">Advertised name</th>
              <th scope="col">Endpoint</th>
              <th scope="col">Captured</th>
              <th scope="col">Identity</th>
            </tr>
          </thead>
          <tbody>
            {data.observedNames.map((o) => {
              const sel = `adv:${o.endpoint}|${o.name}`;
              return (
                <tr key={sel} aria-current={selected === sel ? 'true' : undefined}>
                  <td>
                    <button type="button" className="link" onClick={() => onSelect(sel)}>
                      {o.name}
                    </button>
                  </td>
                  <td>{o.endpoint}</td>
                  <td>{formatTime(o.capturedAt)}</td>
                  <td>{describeIdentity(o.identity)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {data.records.length === 0 ? (
        <p className="notice">
          No tools match
        </p>
      ) : (
        <table className="data">
          <caption>Registry tools</caption>
          <thead>
            <tr>
              <th scope="col">Registry ID</th>
              <th scope="col">Canonical name</th>
              <th scope="col">Description</th>
              <th scope="col">Source</th>
              <th scope="col">Status</th>
              <th scope="col">Namespaces</th>
            </tr>
          </thead>
          <tbody>
            {data.records.map((r) => {
              const sel = `tool:${r.id}`;
              return (
                <tr key={r.id} aria-current={selected === sel ? 'true' : undefined}>
                  <td>{r.id}</td>
                  <td>
                    <button type="button" className="link" onClick={() => onSelect(sel)}>
                      {r.canonicalName}
                    </button>
                  </td>
                  <td>{r.description ?? ''}</td>
                  <td>{r.source}</td>
                  <td>{r.status}</td>
                  <td>{r.namespaces.join(', ')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

function FacetSelect(props: { label: string; value: string | undefined; facets: { value: string; count: number }[]; onChange(v: string | undefined): void }) {
  const { label, value, facets, onChange } = props;
  // A value from the link that the registry no longer has stays selectable, so the filter in force is always visible.
  const known = value === undefined || facets.some((f) => f.value === value);
  return (
    <label>
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}>
        <option value="">All</option>
        {!known && <option value={value}>{value}</option>}
        {facets.map((f) => (
          <option key={f.value} value={f.value}>
            {f.value} ({f.count})
          </option>
        ))}
      </select>
    </label>
  );
}
