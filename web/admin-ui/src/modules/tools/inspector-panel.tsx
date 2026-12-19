import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { inspectionSchema, type Inspection } from '@contracts';
import { ApiRequestError, apiGet } from '../../lib/api';
import { inquiryApiPath } from '../../lib/inquiry';
import { formatTime } from './format';
import { Failure } from './notices';
import { FieldValue, pretty } from './schema-view';
import { ShareMenu } from './share-menu';
import { useInquiry } from './use-inquiry';
import { WhyAbsent } from './why-absent';

const ACCESS_NOTE = 'This is what the registry records. It is not a decision about whether a call would be authorized.';
const INSPECTION_KEYS = ['sel', 'a', 'b'] as const;

/** What the browser's Back control remembers when the panel follows a reference. */
interface BackState {
  backTo?: string;
}

/**
 * The inspector: a side panel driven by `sel` on both views (technical-architecture.md 8.2 and 8.3), so the search or
 * comparison it was opened from stays on screen. Opening it moves focus to its heading; closing returns focus to the
 * row it was opened from.
 */
export function InspectorPanel() {
  const { inquiry, environment, linkEnvironment, update } = useInquiry();
  const navigate = useNavigate();
  const location = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  const sel = inquiry.sel;

  useEffect(() => {
    if (sel !== undefined) heading.current?.focus();
  }, [sel]);

  const path = sel === undefined ? '' : inquiryApiPath('/api/v1/tools/inspection', inquiry, linkEnvironment, { keys: INSPECTION_KEYS });
  const query = useQuery({
    queryKey: ['tools', 'inspection', path],
    queryFn: ({ signal }) => apiGet(path, inspectionSchema, { signal }),
    retry: false,
    enabled: environment !== '' && sel !== undefined,
  });

  if (sel === undefined) return null;
  const backTo = (location.state as BackState | null)?.backTo;

  const close = () => {
    // The row the panel was opened from keeps its place in the page; it is found before the selection is cleared.
    const origin = document.querySelector<HTMLElement>('[aria-current="true"] button');
    update({ sel: undefined }, 'replace');
    requestAnimationFrame(() => origin?.focus());
  };

  return (
    <aside className="inspector" aria-labelledby="inspector-title">
      <div className="inspector-bar">
        <h2 id="inspector-title" tabIndex={-1} ref={heading}>
          Inspector
        </h2>
        {backTo !== undefined && (
          <button type="button" onClick={() => void navigate(-1)}>
            Back to {backTo}
          </button>
        )}
        <button type="button" onClick={close}>
          Close
        </button>
      </div>
      <ShareMenu view="inspect" label="this inspection" />
      <p className="muted">{sel}</p>
      {query.isError ? (
        query.error instanceof ApiRequestError && (query.error.code === 'forbidden' || query.error.code === 'not_found') ? (
          <p role="alert" className="notice">
            Not accessible or no longer present
          </p>
        ) : (
          <Failure title="Inspection unavailable" fallback="The selection could not be read." error={query.error} linkEnvironment={linkEnvironment} onRetry={() => void query.refetch()} />
        )
      ) : query.data ? (
        <Details data={query.data} environment={environment} onFollow={(toolId) => update({ sel: `tool:${toolId}` }, 'push', { backTo: query.data.tool?.canonicalName ?? sel } satisfies BackState)} />
      ) : (
        <p className="muted">Loading…</p>
      )}
    </aside>
  );
}

const EXPECTED_REASON_TEXT: Record<NonNullable<NonNullable<Inspection['tool']>['expectedReason']>, string> = {
  mapped: 'mapped',
  'control-plane': 'control plane, held in fleet',
  external: 'external server, held in external',
  'no-match': 'no entry maps it',
  ambiguous: 'two capabilities match it',
};

/**
 * Sprint 381 (BL-015): the namespaces architecture.yaml assigns next to the ones the row has. Nothing is shown when
 * admin-ui has no valid mapping (no `expectedNamespaces`), so a missing mapping never looks like drift.
 */
function NamespaceDrift({ tool }: { tool: NonNullable<Inspection['tool']> }) {
  const expected = tool.expectedNamespaces;
  if (expected === undefined) return null;
  const actual = new Set(tool.namespaces);
  const wanted = new Set(expected);
  const extra = tool.namespaces.filter((n) => !wanted.has(n));
  const missing = expected.filter((n) => !actual.has(n));
  const reason = tool.expectedReason ? ` (${EXPECTED_REASON_TEXT[tool.expectedReason]})` : '';
  return (
    <>
      <dt>Expected (architecture.yaml)</dt>
      <dd>
        {expected.join(', ') || 'None'}
        {reason}{' '}
        {extra.length === 0 && missing.length === 0 ? (
          <span className="badge">Matches</span>
        ) : (
          <>
            <span className="badge">Drift</span>
            <ul aria-label="Namespace drift">
              {missing.map((n) => (
                <li key={`+${n}`}>Missing: {n}</li>
              ))}
              {extra.map((n) => (
                <li key={`-${n}`}>Not in the mapping: {n}</li>
              ))}
            </ul>
            {tool.namespaceAssignment === 'manual' ? (
              <p className="muted">Set by a person: the namespace sync reports this drift but does not change the row.</p>
            ) : (
              <p className="muted">tool-orchestrator rewrites this row when TOOL_NAMESPACE_SYNC is apply.</p>
            )}
          </>
        )}
      </dd>
    </>
  );
}

function Details({ data, environment, onFollow }: { data: Inspection; environment: string; onFollow(toolId: string): void }) {
  const { tool, fields } = data;
  const advertisedEndpoints = new Set(data.advertisements.map((a) => a.endpoint));
  const absentFrom = data.observations.filter((o) => !advertisedEndpoints.has(o.endpoint));

  return (
    <>
      <section aria-labelledby="insp-identity">
        <h3 id="insp-identity">Identity</h3>
        {data.resolution === 'not-found' && <p className="notice">The selected item is no longer advertised</p>}
        {data.resolution === 'unresolved-advertisement' && (
          <p>
            Unresolved advertisement: no registry ID is asserted by the endpoint
            {data.identityEvidence?.kind === 'unresolved' ? ` (${data.identityEvidence.reason})` : ''}.
          </p>
        )}
        {tool ? (
          <dl>
            <dt>Canonical name</dt>
            <dd>{tool.canonicalName}</dd>
            <dt>Registry ID</dt>
            <dd>{tool.id}</dd>
            <dt>Source</dt>
            <dd>{tool.source}</dd>
            <dt>Namespaces</dt>
            <dd>{tool.namespaces.join(', ') || 'None'}</dd>
            <NamespaceDrift tool={tool} />
            {data.identityEvidence?.kind === 'endpoint-asserted' && (
              <>
                <dt>Evidence</dt>
                <dd>registry ID asserted by endpoint</dd>
              </>
            )}
            <dt>Description</dt>
            <dd>{fields.description === 'present' && tool.description ? tool.description : 'Not recorded'}</dd>
          </dl>
        ) : (
          data.resolution !== 'not-found' && <p className="muted">No registry record</p>
        )}
      </section>

      <section aria-labelledby="insp-names">
        <h3 id="insp-names">Advertised names</h3>
        {data.advertisements.length === 0 ? (
          <p className="muted">Not advertised by any observed endpoint</p>
        ) : (
          <table className="data" aria-label="Advertised names by endpoint">
            <thead>
              <tr>
                <th scope="col">Endpoint</th>
                <th scope="col">Advertised name</th>
                <th scope="col">Captured</th>
              </tr>
            </thead>
            <tbody>
              {data.advertisements.map((a) => (
                <tr key={`${a.endpoint}|${a.name}`}>
                  <td>{a.endpoint}</td>
                  <td>{a.name}</td>
                  <td>{formatTime(a.capturedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tool &&
          absentFrom.map((o) => (
            <div key={o.endpoint}>
              <p>
                Not advertised by {o.endpoint} (captured {formatTime(o.capturedAt)}).
              </p>
              <WhyAbsent toolId={tool.id} endpoint={o.endpoint} environment={environment} />
            </div>
          ))}
      </section>

      <section aria-labelledby="insp-input">
        <h3 id="insp-input">Input schema</h3>
        <FieldValue state={fields.inputSchema} value={tool?.inputSchema} />
      </section>
      <section aria-labelledby="insp-output">
        <h3 id="insp-output">Output schema</h3>
        <FieldValue state={fields.outputSchema} value={tool?.outputSchema} />
      </section>

      {tool && (
        <section aria-labelledby="insp-status">
          <h3 id="insp-status">Registry status and lifecycle</h3>
          <dl>
            <dt>Status</dt>
            <dd>{tool.status}</dd>
            {tool.importedAt && (
              <>
                <dt>Imported</dt>
                <dd>{formatTime(tool.importedAt)}</dd>
              </>
            )}
            {tool.lastUpdatedAt && (
              <>
                <dt>Last updated</dt>
                <dd>{formatTime(tool.lastUpdatedAt)}</dd>
              </>
            )}
          </dl>
          {tool.lifecycle !== undefined && <pre className="json">{pretty(tool.lifecycle)}</pre>}
          {tool.health !== undefined && <pre className="json">{pretty(tool.health)}</pre>}
        </section>
      )}

      <section aria-labelledby="insp-access">
        <h3 id="insp-access">Recorded access requirements</h3>
        <p className="muted">{ACCESS_NOTE}</p>
        <FieldValue state={fields.accessRequirements} value={tool?.accessRequirements} />
      </section>

      <section aria-labelledby="insp-provenance">
        <h3 id="insp-provenance">Provenance</h3>
        <FieldValue state={fields.provenance} value={tool?.provenance} />
      </section>

      {tool?.source === 'composition' && (
        <section aria-labelledby="insp-composition">
          <h3 id="insp-composition">Composition</h3>
          {data.composition ? (
            <>
              <p>
                <strong>Declared in definition</strong>: {data.composition.name}
                {data.composition.version !== undefined ? `, version ${data.composition.version}` : ''}
                {data.composition.strategy ? `, strategy ${data.composition.strategy}` : ''}
              </p>
              <ol className="steps">
                {data.composition.steps.map((s) => (
                  <li key={s.id}>
                    <strong>{s.id}</strong> ({s.kind})
                    {s.call && (
                      <p>
                        Calls{' '}
                        {s.call.found && s.call.toolId ? (
                          <button type="button" className="link" onClick={() => onFollow(s.call!.toolId as string)}>
                            {s.call.ref}
                          </button>
                        ) : (
                          <span>{s.call.ref} (not in the registry)</span>
                        )}
                      </p>
                    )}
                    {s.condition !== undefined && (
                      <>
                        <p>Condition</p>
                        <pre className="json">{pretty(s.condition)}</pre>
                      </>
                    )}
                    {s.bindings !== undefined && (
                      <>
                        <p>Bindings</p>
                        <pre className="json">{pretty(s.bindings)}</pre>
                      </>
                    )}
                  </li>
                ))}
              </ol>
              {data.composition.returns !== undefined && (
                <>
                  <p>Returns</p>
                  <pre className="json">{pretty(data.composition.returns)}</pre>
                </>
              )}
            </>
          ) : (
            <p className="muted">Unavailable</p>
          )}
        </section>
      )}
    </>
  );
}
