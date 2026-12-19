import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { useNavigate } from 'react-router';
import type { Inspection } from '@contracts';
import { App } from '../../app/app';
import { installFetch, renderAt, sessionFixture } from '../../test/helpers';

const AT = '2026-12-14T15:00:00.000Z';
const EMPTY_CATALOG = { records: [], total: 0, facets: { namespaces: [], sources: [], statuses: [] }, registry: { snapshotAt: AT } };
const CATALOG = {
  ...EMPTY_CATALOG,
  records: [
    { id: 'composition:grockle', canonicalName: 'grockle', source: 'composition', status: 'active', namespaces: ['domain'] },
    { id: 'mcp:get_state', canonicalName: 'get_state', source: 'mcp', status: 'active', namespaces: ['utility'] },
  ],
  total: 2,
};

const obs = (endpoint: string) => ({ endpoint, path: endpoint === 'root' ? '/mcp' : `/mcp/${endpoint.slice(3)}`, startedAt: AT, capturedAt: AT, durationMs: 5, state: 'complete' as const, pages: 1, count: 3, fromCache: false });

const GROCKLE: Inspection = {
  selection: 'tool:composition:grockle',
  resolution: 'registry-tool',
  identityEvidence: { kind: 'endpoint-asserted', toolId: 'composition:grockle', derivation: 'canonical', registryRecord: 'found' },
  tool: {
    id: 'composition:grockle',
    canonicalName: 'grockle',
    description: 'Generates an image.',
    source: 'composition',
    status: 'active',
    namespaces: ['domain'],
    inputSchema: { type: 'object', required: ['description'] },
    provenance: { composition: { toolIds: ['mcp:get_state', 'mcp:generate_image'], strategy: 'sequential' } },
    accessRequirements: { userRoles: { required: ['admin'], denied: [] } },
    health: { status: 'unhealthy' },
    importedAt: AT,
    lastUpdatedAt: AT,
  },
  fields: { description: 'present', inputSchema: 'present', outputSchema: 'not-recorded', accessRequirements: 'present', provenance: 'present', composition: 'present' },
  advertisements: [{ endpoint: 'ns:domain', name: 'domain.grockle', capturedAt: AT, observationState: 'complete' }],
  observations: [obs('ns:domain'), obs('ns:utility')],
  composition: {
    name: 'grockle',
    version: 1,
    strategy: 'sequential',
    relationship: 'declared',
    steps: [
      { id: 'retrieve_notes', kind: 'call', call: { ref: 'mcp:get_state', toolId: 'mcp:get_state', found: true }, bindings: { keys: ['notes'] } },
      { id: 'prepare', kind: 'value', condition: { exists: { $ref: 'steps.retrieve_notes' } } },
      { id: 'generate', kind: 'call', call: { ref: 'mcp:generate_image', found: false } },
      { id: 'stale', kind: 'call', call: { ref: 'mcp:stale', toolId: 'mcp:stale', found: false } },
    ],
    returns: { imageUrl: 'x' },
  },
  missing: [],
};

const GET_STATE: Inspection = {
  selection: 'tool:mcp:get_state',
  resolution: 'registry-tool',
  tool: { id: 'mcp:get_state', canonicalName: 'get_state', source: 'mcp', status: 'active', namespaces: ['utility'], provenance: {}, accessRequirements: {} },
  fields: { description: 'not-recorded', inputSchema: 'unavailable', outputSchema: 'not-recorded', accessRequirements: 'not-recorded', provenance: 'present' },
  advertisements: [],
  observations: [obs('root')],
  missing: [],
};

const serve = (inspect: (url: string) => { status?: number; body?: unknown }, extra: Parameters<typeof installFetch>[0] = {}) =>
  installFetch({
    'GET /api/v1/session': { body: sessionFixture() },
    'GET /api/v1/tools/catalog': { body: CATALOG },
    'GET /api/v1/tools/inspection': (call) => inspect(call.url),
    ...extra,
  });

const byTool = (url: string) => {
  const sel = new URL(url, 'http://x').searchParams.get('sel');
  return { body: sel === 'tool:mcp:get_state' ? GET_STATE : GROCKLE };
};

const OPEN = '/tools/catalog?env=staging&q=g&sel=tool%3Acomposition%3Agrockle';

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      Browser back
    </button>
  );
}

describe('the inspector panel', () => {
  it('stays closed without a selection, and opens beside the catalog it came from', async () => {
    serve(byTool);
    renderAt(<App />, '/tools/catalog?env=staging');
    await screen.findByRole('table', { name: 'Registry tools' });
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('opens from sel, keeps the originating table on screen, and moves focus to its heading', async () => {
    serve(byTool);
    renderAt(<App />, OPEN);
    const panel = await screen.findByRole('complementary', { name: 'Inspector' });
    expect(await screen.findByRole('table', { name: 'Registry tools' })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Inspector' })).toHaveFocus();
    expect(await within(panel).findByRole('heading', { name: 'Identity' })).toBeInTheDocument();
  });

  it('has the sections of the specification, in order', async () => {
    serve(byTool);
    renderAt(<App />, OPEN);
    const panel = await screen.findByRole('complementary', { name: 'Inspector' });
    await within(panel).findByRole('heading', { name: 'Identity' });
    expect(within(panel).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Identity', 'Advertised names', 'Input schema', 'Output schema', 'Registry status and lifecycle', 'Recorded access requirements', 'Provenance', 'Composition',
    ]);
    expect(panel).toHaveTextContent('Canonical name');
    expect(panel).toHaveTextContent('composition:grockle');
    expect(panel).toHaveTextContent('Generates an image.');
    expect(panel).toHaveTextContent('registry ID asserted by endpoint');
  });

  it('lists the advertised names by endpoint with their capture time', async () => {
    serve(byTool);
    renderAt(<App />, OPEN);
    const table = await screen.findByRole('table', { name: 'Advertised names by endpoint' });
    const row = within(table).getByRole('row', { name: /domain.grockle/ });
    expect(row).toHaveTextContent('ns:domain');
    expect(row).toHaveTextContent('2026-12-14 15:00:00 UTC');
  });

  it('titles access "Recorded access requirements" with the fixed note, and does not decide authorization', async () => {
    serve(byTool);
    renderAt(<App />, OPEN);
    const heading = await screen.findByRole('heading', { name: 'Recorded access requirements' });
    const section = heading.closest('section') as HTMLElement;
    expect(section).toHaveTextContent('This is what the registry records. It is not a decision about whether a call would be authorized.');
    expect(section).toHaveTextContent('"required"');
  });

  it('says "Not recorded" for a missing field and "Unavailable" for an unreadable one', async () => {
    serve(byTool);
    renderAt(<App />, OPEN);
    const output = (await screen.findByRole('heading', { name: 'Output schema' })).closest('section') as HTMLElement;
    expect(output).toHaveTextContent('Not recorded');
    expect(output).not.toHaveTextContent('Unavailable');

    const user = userEvent.setup();
    await user.click(within(await screen.findByRole('table', { name: 'Registry tools' })).getByRole('button', { name: 'get_state' }));
    const input = (await screen.findByRole('heading', { name: 'Input schema' })).closest('section') as HTMLElement;
    await waitFor(() => expect(input).toHaveTextContent('Unavailable'));
    expect(input).not.toHaveTextContent('Not recorded');
  });

  it('shows composition steps with condition, call and bindings, labelled "Declared in definition"', async () => {
    serve(byTool);
    renderAt(<App />, OPEN);
    const section = (await screen.findByRole('heading', { name: 'Composition' })).closest('section') as HTMLElement;
    expect(section).toHaveTextContent('Declared in definition');
    expect(section).toHaveTextContent('grockle, version 1, strategy sequential');
    const steps = within(section).getAllByRole('listitem');
    expect(steps).toHaveLength(4);
    expect(steps[0]).toHaveTextContent('retrieve_notes');
    expect(steps[0]).toHaveTextContent('Bindings');
    expect(steps[1]).toHaveTextContent('Condition');
    expect(steps[1]).toHaveTextContent('"exists"');
    // A call that resolved to a registry tool is a link; one that did not is plain text.
    expect(within(steps[0] as HTMLElement).getByRole('button', { name: 'mcp:get_state' })).toBeInTheDocument();
    expect(within(steps[2] as HTMLElement).queryByRole('button')).toBeNull();
    expect(steps[2]).toHaveTextContent('mcp:generate_image (not in the registry)');
    // Even with a registry ID in the definition, a call the registry did not confirm is not offered as a link.
    expect(within(steps[3] as HTMLElement).queryByRole('button')).toBeNull();
  });

  it('following a call pushes sel; the panel Back control and the browser Back both return to the first selection', async () => {
    serve(byTool);
    const user = userEvent.setup();
    renderAt(
      <>
        <App />
        <BackButton />
      </>,
      OPEN,
    );
    await user.click(await screen.findByRole('button', { name: 'mcp:get_state' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=tool%3Amcp%3Aget_state'));
    const back = await screen.findByRole('button', { name: 'Back to grockle' });
    await user.click(back);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=tool%3Acomposition%3Agrockle'));
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();

    // And the browser's own Back does the same from a second hop.
    await user.click(await screen.findByRole('button', { name: 'mcp:get_state' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('mcp%3Aget_state'));
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=tool%3Acomposition%3Agrockle'));
  });

  it('"Why absent here?" asks tool-orchestrator and shows its explanation with the time it was evaluated', async () => {
    const fetched = serve(byTool, {
      'GET /api/v1/tools/explanation': { body: { toolId: 'composition:grockle', endpoint: 'ns:utility', outcome: 'omitted', reason: 'not-in-namespace', evaluatedAt: '2026-12-14T15:05:00.000Z' } },
    });
    const user = userEvent.setup();
    renderAt(<App />, OPEN);
    await screen.findByText(/Not advertised by ns:utility/);
    expect(fetched.callsTo('GET /api/v1/tools/explanation')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Why absent here?' }));
    expect(await screen.findByText(/Omitted: it is not in this endpoint's namespace/)).toBeInTheDocument();
    expect(screen.getByText("tool-orchestrator's explanation, evaluated 2026-12-14 15:05:00 UTC")).toBeInTheDocument();
    const url = new URL(fetched.callsTo('GET /api/v1/tools/explanation')[0]!.url, 'http://x');
    expect(url.searchParams.get('tool')).toBe('composition:grockle');
    expect(url.searchParams.get('endpoint')).toBe('ns:utility');
  });

  it('shows the cause as "Unknown" when the explanation read fails, and never a made-up reason', async () => {
    serve(byTool, { 'GET /api/v1/tools/explanation': { status: 200, body: { outcome: 'unknown', message: 'The explanation could not be read: tool-orchestrator could not be asked' } } });
    const user = userEvent.setup();
    renderAt(<App />, OPEN);
    await user.click(await screen.findByRole('button', { name: 'Why absent here?' }));
    expect(await screen.findByText(/Cause: Unknown\. The explanation could not be read/)).toBeInTheDocument();
    expect(screen.queryByText(/Omitted:/)).toBeNull();
  });

  it('also shows "Unknown" when the request itself fails', async () => {
    serve(byTool, { 'GET /api/v1/tools/explanation': { status: 500, body: { error: { code: 'internal_error', message: 'x' } } } });
    const user = userEvent.setup();
    renderAt(<App />, OPEN);
    await user.click(await screen.findByRole('button', { name: 'Why absent here?' }));
    expect(await screen.findByText('Cause: Unknown. The explanation could not be read.')).toBeInTheDocument();
  });

  it('Close removes sel and returns focus to the row it was opened from', async () => {
    serve(byTool);
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging&q=g');
    const table = await screen.findByRole('table', { name: 'Registry tools' });
    await user.click(within(table).getByRole('button', { name: 'grockle' }));
    const panel = await screen.findByRole('complementary', { name: 'Inspector' });
    await within(panel).findByRole('heading', { name: 'Identity' });
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
    expect(screen.getByTestId('location')).not.toHaveTextContent('sel=');
    await waitFor(() => expect(within(table).getByRole('button', { name: 'grockle' })).toHaveFocus());
  });

  it('reads only sel, a and b, and carries the environment of the link', async () => {
    const fetched = serve(byTool);
    renderAt(<App />, `${OPEN}&a=root&b=consumer:llm-bot&source=composition&diff=1`);
    await screen.findByRole('complementary', { name: 'Inspector' });
    await waitFor(() => expect(fetched.callsTo('GET /api/v1/tools/inspection')).toHaveLength(1));
    const params = new URL(fetched.callsTo('GET /api/v1/tools/inspection')[0]!.url, 'http://x').searchParams;
    expect([...params.keys()].sort()).toEqual(['a', 'b', 'env', 'sel']);
    expect(params.get('env')).toBe('staging');
  });

  it('opens beside the comparison too', async () => {
    serve(byTool, {
      'GET /api/v1/tools/configurations': { body: { presets: [], namespaces: [], registry: { available: true } } },
      'GET /api/v1/tools/comparison': { status: 503, body: { error: { code: 'upstream_unavailable', message: 'down' } } },
    });
    renderAt(<App />, '/tools/compare?env=staging&sel=tool%3Acomposition%3Agrockle');
    expect(await screen.findByRole('complementary', { name: 'Inspector' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Compare configurations' })).toBeInTheDocument();
  });

  it('says the selection is no longer advertised when the read finds nothing', async () => {
    serve(() => ({ body: { selection: 'adv:root|gone', resolution: 'not-found', fields: {}, advertisements: [], observations: [], missing: ['identity'] } }));
    renderAt(<App />, '/tools/catalog?env=staging&sel=adv%3Aroot%7Cgone');
    expect(await screen.findByText('The selected item is no longer advertised')).toBeInTheDocument();
  });

  it('labels an advertisement without a registry assertion as unresolved', async () => {
    serve(() => ({
      body: { selection: 'adv:root|mystery', resolution: 'unresolved-advertisement', identityEvidence: { kind: 'unresolved', reason: 'no-assertion' }, fields: {}, advertisements: [{ endpoint: 'root', name: 'mystery', capturedAt: AT, observationState: 'complete' }], observations: [obs('root')], missing: ['registry-record'] },
    }));
    renderAt(<App />, '/tools/catalog?env=staging&sel=adv%3Aroot%7Cmystery');
    expect(await screen.findByText(/Unresolved advertisement: no registry ID is asserted by the endpoint \(no-assertion\)/)).toBeInTheDocument();
  });

  it('says "Not accessible or no longer present" and nothing more when the recipient may not read it', async () => {
    serve(() => ({ status: 403, body: { error: { code: 'forbidden', message: 'The caller lacks tool:inspect and has token abc' } } }));
    renderAt(<App />, OPEN);
    const alert = await screen.findByText('Not accessible or no longer present');
    expect(alert).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('token abc');
  });

  it('shows "Inspection unavailable" with Retry for a failed read, and Retry reads again', async () => {
    let failing = true;
    const fetched = serve(() => (failing ? { status: 503, body: { error: { code: 'upstream_unavailable', message: 'tool-orchestrator did not answer' } } } : { body: GROCKLE }));
    const user = userEvent.setup();
    renderAt(<App />, OPEN);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Inspection unavailable');
    failing = false;
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Identity' })).toBeInTheDocument();
    expect(fetched.callsTo('GET /api/v1/tools/inspection')).toHaveLength(2);
  });
  it('has no Composition section for a tool that is not a composition', async () => {
    serve(byTool);
    renderAt(<App />, '/tools/catalog?env=staging&q=g&sel=tool%3Amcp%3Aget_state');
    await screen.findByRole('heading', { name: 'Identity' });
    await screen.findByText('Registry status and lifecycle');
    expect(screen.queryByRole('heading', { name: 'Composition' })).toBeNull();
  });

  it('says "Unavailable" for a composition whose definition could not be read', async () => {
    serve(() => ({ body: { ...GROCKLE, composition: undefined, fields: { ...GROCKLE.fields, composition: 'unavailable' }, missing: ['composition-definition'] } }));
    renderAt(<App />, OPEN);
    const section = (await screen.findByRole('heading', { name: 'Composition' })).closest('section') as HTMLElement;
    expect(section).toHaveTextContent('Unavailable');
    expect(section).not.toHaveTextContent('Not recorded');
  });
});

describe('expected namespaces (Sprint 381, BL-015)', () => {
  const withTool = (tool: Partial<NonNullable<Inspection['tool']>>): Inspection => ({ ...GET_STATE, tool: { ...GET_STATE.tool!, ...tool } });
  const identity = async () => within(await screen.findByRole('region', { name: 'Identity' }));

  it('equal: shows the expected namespaces and a Matches badge, no drift list', async () => {
    serve(() => ({ body: withTool({ namespaces: ['chat/memory', 'data/state'], expectedNamespaces: ['data/state', 'chat/memory'], expectedReason: 'mapped' }) }));
    renderAt(<App />, '/tools/catalog?env=staging&sel=tool%3Amcp%3Aget_state');
    const id = await identity();
    expect(await id.findByText('Matches')).toBeInTheDocument();
    expect(id.getByText(/data\/state, chat\/memory/)).toBeInTheDocument();
    expect(id.queryByRole('list', { name: 'Namespace drift' })).not.toBeInTheDocument();
  });

  it('drifted: a Drift badge lists what is missing and what is not in the mapping', async () => {
    serve(() => ({ body: withTool({ namespaces: ['utility'], expectedNamespaces: ['data/state'], expectedReason: 'mapped' }) }));
    renderAt(<App />, '/tools/catalog?env=staging&sel=tool%3Amcp%3Aget_state');
    const id = await identity();
    expect(await id.findByText('Drift')).toBeInTheDocument();
    const list = id.getByRole('list', { name: 'Namespace drift' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Missing: data/state', 'Not in the mapping: utility']);
    expect(id.getByText(/rewrites this row when TOOL_NAMESPACE_SYNC is apply/)).toBeInTheDocument();
  });

  it('drifted and set by a person: says the sync leaves it alone', async () => {
    serve(() => ({ body: withTool({ namespaces: ['utility'], expectedNamespaces: ['data/state'], expectedReason: 'mapped', namespaceAssignment: 'manual' }) }));
    renderAt(<App />, '/tools/catalog?env=staging&sel=tool%3Amcp%3Aget_state');
    const id = await identity();
    expect(await id.findByText(/Set by a person/)).toBeInTheDocument();
  });

  it('no mapping: no expected row and no badge', async () => {
    serve(() => ({ body: GET_STATE }));
    renderAt(<App />, '/tools/catalog?env=staging&sel=tool%3Amcp%3Aget_state');
    const id = await identity();
    await id.findByText('mcp:get_state');
    expect(id.queryByText('Expected (architecture.yaml)')).not.toBeInTheDocument();
    expect(id.queryByText('Drift')).not.toBeInTheDocument();
  });
});
