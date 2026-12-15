import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { comparisonSchema, configurationsResponseSchema, type Comparison, type ComparisonRow, type Difference, type SidePresence } from '@contracts';
import { apiGet } from '../../lib/api';
import { inquiryApiPath } from '../../lib/inquiry';
import { ConfigurationPicker } from './configuration-picker';
import { formatTime } from './format';
import { Failure } from './notices';
import { SideHeader } from './observation-status';
import { announce } from './announce';
import { ShareMenu } from './share-menu';
import { useInquiry } from './use-inquiry';

const COMPARISON_KEYS = ['a', 'b', 'diff'] as const;

const DIFFERENCE_TEXT: Record<Difference, string> = {
  same: 'Same',
  spelling: 'Different spelling',
  'only-a': 'Only on A',
  'only-b': 'Only on B',
  indeterminate: 'Indeterminate',
};

/** Rows whose name or registry ID contains the fragment (case-insensitive). The server always sends every row. */
export function filterRows(rows: ComparisonRow[], q: string | undefined, differencesOnly: boolean): ComparisonRow[] {
  const needle = q?.trim().toLowerCase() ?? '';
  return rows.filter((r) => {
    if (differencesOnly && r.difference === 'same') return false;
    if (needle === '') return true;
    const names = [r.key, ...(r.identity.kind === 'registry' ? [r.identity.toolId, r.identity.canonicalName ?? ''] : [r.identity.name]), ...r.a.advertisements.map((x) => x.name), ...r.b.advertisements.map((x) => x.name)];
    return names.some((n) => n.toLowerCase().includes(needle));
  });
}

/** Does a selection from the URL still name something in this comparison? */
export function selectionPresent(sel: string, rows: ComparisonRow[]): boolean {
  if (sel.startsWith('tool:')) return rows.some((r) => r.key === sel || (r.identity.kind === 'registry' && `tool:${r.identity.toolId}` === sel));
  const bar = sel.indexOf('|');
  const endpoint = sel.slice('adv:'.length, bar);
  const name = sel.slice(bar + 1);
  return rows.some((r) => [...r.a.advertisements, ...r.b.advertisements].some((x) => x.endpoint === endpoint && x.name === name));
}

/** The comparison of two configurations (technical-architecture.md 8.3, UIS `comparison`). All state is in the URL. */
export function ComparisonView() {
  const { inquiry, environment, linkEnvironment, update } = useInquiry();
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const bothChosen = inquiry.a !== undefined && inquiry.b !== undefined;

  const configurations = useQuery({
    queryKey: ['tools', 'configurations', linkEnvironment],
    queryFn: ({ signal }) => apiGet(inquiryApiPath('/api/v1/tools/configurations', {}, linkEnvironment), configurationsResponseSchema, { signal }),
    retry: false,
    enabled: environment !== '',
  });

  const path = inquiryApiPath('/api/v1/tools/comparison', inquiry, linkEnvironment, { keys: COMPARISON_KEYS });
  const key = ['tools', 'comparison', path] as const;
  const comparison = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => apiGet(path, comparisonSchema, { signal }),
    placeholderData: keepPreviousData,
    retry: false,
    enabled: environment !== '' && bothChosen,
  });

  /** Reads again with `refresh` (which bypasses the server's caches); earlier results stay on screen meanwhile. */
  const refresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await apiGet(inquiryApiPath('/api/v1/tools/comparison', inquiry, linkEnvironment, { keys: COMPARISON_KEYS, refresh: true }), comparisonSchema);
      queryClient.setQueryData(key, fresh);
    } catch {
      // The view keeps what it has; the next ordinary read reports the failure.
      await comparison.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  const data: Comparison | undefined = comparison.data;

  // A finished capture, and a failed endpoint, are announced through the shell's one live region.
  const generatedAt = data?.generatedAt;
  const failedEndpoints = data ? [...data.sides.a.observations, ...data.sides.b.observations].filter((o) => o.state === 'failed').length : 0;
  useEffect(() => {
    if (generatedAt === undefined) return;
    announce(failedEndpoints === 0 ? 'Comparison captured' : `Comparison captured; ${failedEndpoints} ${failedEndpoints === 1 ? 'endpoint' : 'endpoints'} failed`);
  }, [generatedAt, failedEndpoints]);
  const rows = data ? filterRows(data.rows, inquiry.q, inquiry.diff === true) : [];

  return (
    <section aria-labelledby="compare-title">
      <h1 id="compare-title">Compare configurations</h1>
      <ShareMenu view="compare" label="this comparison" />
      <div className="pickers">
        <ConfigurationPicker side="A" value={inquiry.a} configurations={configurations.data} onChange={(a) => update({ a }, 'replace')} />
        <ConfigurationPicker side="B" value={inquiry.b} configurations={configurations.data} onChange={(b) => update({ b }, 'replace')} />
      </div>
      {configurations.isError && <p className="error">The configuration choices could not be read; the presets and namespaces are not offered.</p>}

      {!bothChosen ? (
        <p className="notice">Choose a configuration for both sides to compare them.</p>
      ) : comparison.isError && !data ? (
        <Failure title="Comparison unavailable" fallback="The comparison could not be read." error={comparison.error} linkEnvironment={linkEnvironment} onRetry={() => void comparison.refetch()} />
      ) : data ? (
        <>
          <div className="filters">
            <label className="inline">
              <input type="checkbox" checked={inquiry.diff === true} onChange={(e) => update({ diff: e.target.checked ? '1' : undefined }, 'replace')} />
              Differences only
            </label>
            <form
              role="search"
              className="filters"
              key={inquiry.q ?? ''}
              onSubmit={(e) => {
                e.preventDefault();
                const v = new FormData(e.currentTarget).get('q');
                update({ q: typeof v === 'string' ? v.trim() : undefined }, 'replace');
              }}
            >
              <label>
                Filter rows
                <input type="search" name="q" defaultValue={inquiry.q ?? ''} maxLength={200} />
              </label>
              <button type="submit">Filter</button>
            </form>
            <button type="button" disabled={refreshing} onClick={() => void refresh()}>
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>

          <div className="sides">
            <SideHeader side="A" data={data.sides.a} busy={refreshing} onRetry={() => void refresh()} />
            <SideHeader side="B" data={data.sides.b} busy={refreshing} onRetry={() => void refresh()} />
          </div>

          <p className="muted">
            Same {data.summary.same}, different spelling {data.summary.spelling}, only on A {data.summary.onlyA}, only on B {data.summary.onlyB}, indeterminate{' '}
            {data.summary.indeterminate}. Generated {formatTime(data.generatedAt)}.
          </p>
          {!data.registry.available && <p className="error">The registry could not be read; rows are matched by advertised name only.</p>}
          {inquiry.sel !== undefined && !selectionPresent(inquiry.sel, data.rows) && (
            <p role="status" className="notice">
              The selected item is no longer advertised
            </p>
          )}

          {rows.length === 0 ? (
            <p className="notice">No rows match</p>
          ) : (
            <table className="data">
              <caption>Tools by identity, side A against side B</caption>
              <thead>
                <tr>
                  <th scope="col">Tool</th>
                  <th scope="col">Side A</th>
                  <th scope="col">Side B</th>
                  <th scope="col">Difference</th>
                  <th scope="col">Identity evidence</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} aria-current={inquiry.sel !== undefined && selectionMatchesRow(inquiry.sel, r) ? 'true' : undefined}>
                    <td>
                      {r.identity.kind === 'registry' ? (
                        <button type="button" className="link" onClick={() => update({ sel: `tool:${(r.identity as { toolId: string }).toolId}` }, 'push')}>
                          {r.identity.canonicalName ?? r.identity.toolId}
                        </button>
                      ) : (
                        r.identity.name
                      )}
                    </td>
                    <td>
                      <Presence side={r.a} onSelect={(sel) => update({ sel }, 'push')} />
                    </td>
                    <td>
                      <Presence side={r.b} onSelect={(sel) => update({ sel }, 'push')} />
                    </td>
                    <td>
                      <span className="badge">{DIFFERENCE_TEXT[r.difference]}</span>
                    </td>
                    <td>{r.identity.kind === 'registry' ? `registry ID asserted by endpoint${r.identity.registryRecord === 'missing' ? ' (no registry record)' : ''}` : 'unresolved'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      ) : (
        <p className="muted">Loading…</p>
      )}
    </section>
  );
}

function selectionMatchesRow(sel: string, r: ComparisonRow): boolean {
  if (sel.startsWith('tool:')) return r.key === sel || (r.identity.kind === 'registry' && `tool:${r.identity.toolId}` === sel);
  return selectionPresent(sel, [r]);
}

/** One side's cell: the advertised names by endpoint, "Absent", or "Unknown (capture incomplete)", never one for the other. */
function Presence({ side, onSelect }: { side: SidePresence; onSelect(sel: string): void }) {
  if (side.state === 'unknown') return <>Unknown (capture incomplete)</>;
  if (side.state === 'absent') return <>Absent</>;
  return (
    <ul className="plain">
      {side.advertisements.map((a) => (
        <li key={`${a.endpoint}|${a.name}`}>
          <button type="button" className="link" onClick={() => onSelect(`adv:${a.endpoint}|${a.name}`)}>
            {a.endpoint}: {a.name}
          </button>
        </li>
      ))}
    </ul>
  );
}
