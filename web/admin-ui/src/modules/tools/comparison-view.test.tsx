import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useNavigate } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { Comparison, ConfigurationsResponse, ObservationSummary } from '@contracts';
import { App } from '../../app/app';
import { installFetch, renderAt, sessionFixture } from '../../test/helpers';
import { filterRows, selectionPresent } from './comparison-view';

const AT = '2026-12-14T15:00:00.000Z';
const NOTES = { rejected: [], collapsed: [], duplicates: [] };

const configurations: ConfigurationsResponse = {
  presets: [
    { ref: 'root', label: 'Root', source: 'inline', endpoints: ['root'], resolvedAt: AT, notes: NOTES },
    { ref: 'consumer:llm-bot', label: 'llm-bot as deployed', source: 'consumer', endpoints: ['ns:utility'], resolvedAt: AT, notes: NOTES },
  ],
  namespaces: [{ path: 'domain', toolCount: 3 }, { path: 'utility', toolCount: 25 }],
  registry: { available: true, snapshotAt: AT },
};

const observation = (endpoint: string, over: Partial<ObservationSummary> = {}): ObservationSummary => ({
  endpoint,
  path: endpoint === 'root' ? '/mcp' : `/mcp/${endpoint.slice(3)}`,
  startedAt: AT,
  capturedAt: AT,
  durationMs: 12,
  state: 'complete',
  pages: 1,
  count: 4,
  fromCache: false,
  ...over,
});

const comparison = (over: Partial<Comparison> = {}): Comparison => ({
  environment: 'staging',
  generatedAt: AT,
  sides: {
    a: { configuration: { ref: 'root', label: 'Root', source: 'inline', endpoints: ['root'], resolvedAt: AT, notes: NOTES }, observations: [observation('root', { count: 289 })] },
    b: {
      configuration: { ref: 'consumer:llm-bot', label: 'llm-bot as deployed', source: 'consumer', endpoints: ['ns:utility', 'ns:domain'], resolvedAt: AT, notes: NOTES },
      observations: [observation('ns:utility'), observation('ns:domain', { state: 'failed', count: 0, error: { code: 'timeout', message: 'No answer in 5 s' } })],
    },
  },
  rows: [
    { key: 'tool:mcp:get_state', identity: { kind: 'registry', toolId: 'mcp:get_state', registryRecord: 'found', canonicalName: 'get_state' }, a: { state: 'advertised', advertisements: [{ endpoint: 'root', name: 'utility.get_state' }] }, b: { state: 'advertised', advertisements: [{ endpoint: 'ns:utility', name: 'get_state' }, { endpoint: 'ns:domain', name: 'domain.get_state' }] }, difference: 'spelling' },
    { key: 'tool:mcp:ban_user', identity: { kind: 'registry', toolId: 'mcp:ban_user', registryRecord: 'found', canonicalName: 'ban_user' }, a: { state: 'advertised', advertisements: [{ endpoint: 'root', name: 'auth.ban_user' }] }, b: { state: 'absent', advertisements: [] }, difference: 'only-a' },
    { key: 'tool:mcp:same_tool', identity: { kind: 'registry', toolId: 'mcp:same_tool', registryRecord: 'found', canonicalName: 'same_tool' }, a: { state: 'advertised', advertisements: [{ endpoint: 'root', name: 'same_tool' }] }, b: { state: 'advertised', advertisements: [{ endpoint: 'ns:utility', name: 'same_tool' }] }, difference: 'same' },
    { key: 'tool:mcp:maybe', identity: { kind: 'registry', toolId: 'mcp:maybe', registryRecord: 'missing' }, a: { state: 'advertised', advertisements: [{ endpoint: 'root', name: 'maybe' }] }, b: { state: 'unknown', advertisements: [] }, difference: 'indeterminate' },
    { key: 'name:mystery', identity: { kind: 'unresolved', name: 'mystery' }, a: { state: 'absent', advertisements: [] }, b: { state: 'advertised', advertisements: [{ endpoint: 'ns:utility', name: 'mystery' }] }, difference: 'only-b' },
  ],
  summary: { same: 1, spelling: 1, onlyA: 1, onlyB: 1, indeterminate: 1, unresolved: 1 },
  registry: { available: true, snapshotAt: AT },
  ...over,
});

const serve = (reply: (url: string) => { status?: number; body?: unknown } = () => ({ body: comparison() })) =>
  installFetch({
    'GET /api/v1/session': { body: sessionFixture() },
    'GET /api/v1/tools/configurations': { body: configurations },
    'GET /api/v1/tools/comparison': (call) => reply(call.url),
    'GET /api/v1/tools/catalog': { body: { records: [], total: 0, facets: { namespaces: [], sources: [], statuses: [] }, registry: { snapshotAt: AT } } },
  });

const URL_AB = '/tools/compare?env=staging&a=root&b=consumer:llm-bot';

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      Browser back
    </button>
  );
}
const withBack = () => (
  <>
    <App />
    <BackButton />
  </>
);

describe('the comparison view', () => {
  it('asks for both configurations before comparing, and reads nothing until both are chosen', async () => {
    const fetched = serve();
    const user = userEvent.setup();
    renderAt(<App />, '/tools/compare?env=staging');
    expect(await screen.findByText('Choose a configuration for both sides to compare them.')).toBeInTheDocument();
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Preset for A' }), 'root');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/tools/compare?env=staging&a=root'));
    expect(fetched.callsTo('GET /api/v1/tools/comparison')).toHaveLength(0);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Preset for B' }), 'consumer:llm-bot');
    await waitFor(() => expect(fetched.callsTo('GET /api/v1/tools/comparison')).toHaveLength(1));
    expect(fetched.callsTo('GET /api/v1/tools/comparison')[0]?.url).toBe('/api/v1/tools/comparison?env=staging&a=root&b=consumer%3Allm-bot');
  });

  it('writes a namespace selection as an ns: reference and shows it again from the URL', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, '/tools/compare?env=staging&b=root');
    const list = await screen.findByRole('listbox', { name: 'Namespaces for A' });
    await within(list).findByRole('option', { name: 'domain (3)' });
    await user.selectOptions(list, ['domain', 'utility']);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('a=ns%3Adomain%2Cutility'));
    expect(within(list).getByRole('option', { name: 'domain (3)' })).toHaveProperty('selected', true);
    expect(within(list).getByRole('option', { name: 'utility (25)' })).toHaveProperty('selected', true);
    expect(screen.getByRole('combobox', { name: 'Preset for A' })).toHaveValue('');
    await user.deselectOptions(list, ['domain', 'utility']);
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('a='));
  });

  it("shows each side's configuration and, per endpoint, capture time, state and count", async () => {
    serve();
    renderAt(<App />, URL_AB);
    const sideA = await screen.findByRole('table', { name: 'Endpoints of side A' });
    expect(within(sideA).getByRole('row', { name: /root/ })).toHaveTextContent('2026-12-14 15:00:00 UTC');
    expect(within(sideA).getByRole('row', { name: /root/ })).toHaveTextContent('Complete');
    expect(within(sideA).getByRole('row', { name: /root/ })).toHaveTextContent('289');
    expect(screen.getByRole('heading', { name: 'Side A: Root' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Side B: llm-bot as deployed' })).toBeInTheDocument();
    const sideB = screen.getByRole('table', { name: 'Endpoints of side B' });
    expect(within(sideB).getAllByRole('row')).toHaveLength(3);
  });

  it('has one row per identity with endpoint: name cells and a text badge for the difference', async () => {
    serve();
    renderAt(<App />, URL_AB);
    const table = await screen.findByRole('table', { name: /Tools by identity/ });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Tool', 'Side A', 'Side B', 'Difference', 'Identity evidence']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(5);
    const spelling = within(table).getByRole('row', { name: /get_state/ });
    expect(spelling).toHaveTextContent('root: utility.get_state');
    expect(spelling).toHaveTextContent('ns:utility: get_state');
    expect(spelling).toHaveTextContent('ns:domain: domain.get_state');
    expect(spelling).toHaveTextContent('Different spelling');
    expect(within(table).getByRole('row', { name: /ban_user/ })).toHaveTextContent('Only on A');
    expect(within(table).getByRole('row', { name: /same_tool/ })).toHaveTextContent('Same');
    expect(within(table).getByRole('row', { name: /mystery/ })).toHaveTextContent('Only on B');
    expect(within(table).getByRole('row', { name: /maybe/ })).toHaveTextContent('Indeterminate');
  });

  it('shows evidence as "registry ID asserted by endpoint" or "unresolved", and never groups an unresolved name', async () => {
    serve();
    renderAt(<App />, URL_AB);
    const table = await screen.findByRole('table', { name: /Tools by identity/ });
    expect(within(table).getByRole('row', { name: /ban_user/ })).toHaveTextContent('registry ID asserted by endpoint');
    expect(within(table).getByRole('row', { name: /mystery/ })).toHaveTextContent('unresolved');
    expect(within(table).getByRole('row', { name: /maybe/ })).toHaveTextContent('registry ID asserted by endpoint (no registry record)');
    expect(within(table).queryByRole('row', { name: /unresolved.*spelling/ })).toBeNull();
  });

  it('shows presence unknown as "Unknown (capture incomplete)" and never as absent', async () => {
    serve();
    renderAt(<App />, URL_AB);
    const row = within(await screen.findByRole('table', { name: /Tools by identity/ })).getByRole('row', { name: /maybe/ });
    expect(row).toHaveTextContent('Unknown (capture incomplete)');
    expect(row).not.toHaveTextContent('Absent');
    // The reverse: a side that was captured and does not carry the tool says "Absent", not "Unknown".
    const absent = within(screen.getByRole('table', { name: /Tools by identity/ })).getByRole('row', { name: /ban_user/ });
    expect(absent).toHaveTextContent('Absent');
    expect(absent).not.toHaveTextContent('Unknown');
  });

  it('keeps the completed captures when an endpoint failed, shows its error, and Retry reads again with refresh', async () => {
    const fetched = serve();
    const user = userEvent.setup();
    renderAt(<App />, URL_AB);
    const sideB = await screen.findByRole('table', { name: 'Endpoints of side B' });
    expect(within(sideB).getByRole('row', { name: /ns:utility/ })).toHaveTextContent('Complete');
    const failed = within(sideB).getByRole('row', { name: /ns:domain/ });
    expect(failed).toHaveTextContent('Failed');
    expect(failed).toHaveTextContent('timeout: No answer in 5 s');
    expect(screen.getByRole('table', { name: /Tools by identity/ })).toBeInTheDocument();

    await user.click(within(failed).getByRole('button', { name: 'Retry ns:domain' }));
    await waitFor(() => expect(fetched.callsTo('GET /api/v1/tools/comparison')).toHaveLength(2));
    expect(fetched.callsTo('GET /api/v1/tools/comparison')[1]?.url).toContain('refresh=1');
    expect(screen.getByTestId('location')).not.toHaveTextContent('refresh');
  });

  it('Differences only hides rows that are the same, writes diff=1, and the API request is unchanged by it', async () => {
    const fetched = serve();
    const user = userEvent.setup();
    renderAt(<App />, URL_AB);
    const table = await screen.findByRole('table', { name: /Tools by identity/ });
    await user.click(screen.getByRole('checkbox', { name: 'Differences only' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('diff=1'));
    expect(within(table).queryByRole('row', { name: /same_tool/ })).toBeNull();
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(4);
    expect(fetched.calls.at(-1)?.url).toContain('diff=1');
  });

  it('filters rows by a fragment in the URL q', async () => {
    serve();
    renderAt(<App />, `${URL_AB}&q=ban`);
    const table = await screen.findByRole('table', { name: /Tools by identity/ });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(1);
    expect(screen.getByRole('searchbox', { name: 'Filter rows' })).toHaveValue('ban');
  });

  it('Refresh keeps a, b, diff, q and sel in the URL and the earlier rows on screen while it runs', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => (release = r));
    const fetched = installFetch({
      'GET /api/v1/session': { body: sessionFixture() },
      'GET /api/v1/tools/configurations': { body: configurations },
      'GET /api/v1/tools/comparison': async (call) => {
        if (call.url.includes('refresh=1')) await gate;
        return { body: comparison() };
      },
    });
    const user = userEvent.setup();
    const start = `${URL_AB}&diff=1&q=get&sel=${encodeURIComponent('tool:mcp:get_state')}`;
    renderAt(<App />, start);
    await screen.findByRole('table', { name: /Tools by identity/ });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name: 'Refreshing…' })).toBeDisabled();
    expect(screen.getByRole('table', { name: /Tools by identity/ })).toBeInTheDocument();
    release?.();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    const refreshCall = fetched.calls.find((c) => c.url.includes('refresh=1'));
    expect(refreshCall?.url).toContain('a=root');
    expect(screen.getByTestId('location').textContent).toBe(start.replace('consumer:llm-bot', 'consumer:llm-bot'));
    expect(screen.getByRole('row', { name: /get_state/ })).toHaveAttribute('aria-current', 'true');
  });

  it('says "The selected item is no longer advertised" when the selection is gone after a read', async () => {
    serve();
    renderAt(<App />, `${URL_AB}&sel=${encodeURIComponent('adv:root|gone.tool')}`);
    expect(await screen.findByText('The selected item is no longer advertised')).toBeInTheDocument();
  });

  it('shows no such notice for a selection that is still advertised', async () => {
    serve();
    renderAt(<App />, `${URL_AB}&sel=${encodeURIComponent('adv:root|auth.ban_user')}`);
    await screen.findByRole('table', { name: /Tools by identity/ });
    expect(screen.queryByText('The selected item is no longer advertised')).toBeNull();
  });

  it('selecting a name pushes sel; an advertisement button sets sel=adv:', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, URL_AB);
    const table = await screen.findByRole('table', { name: /Tools by identity/ });
    await user.click(within(table).getByRole('button', { name: 'ban_user' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=tool%3Amcp%3Aban_user'));
    await user.click(within(table).getByRole('button', { name: 'ns:utility: mystery' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=adv%3Ans%3Autility%7Cmystery'));
  });

  it('keeps a and b when moving between the catalog and the comparison', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, URL_AB);
    await screen.findByRole('table', { name: /Tools by identity/ });
    await user.click(screen.getByRole('link', { name: 'Catalog' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/tools/catalog?env=staging&a=root&b=consumer%3Allm-bot'));
    await user.click(await screen.findByRole('link', { name: 'Compare' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/tools/compare?env=staging&a=root&b=consumer%3Allm-bot'));
  });

  it('says "Comparison unavailable" with Retry when the read fails', async () => {
    let failing = true;
    serve(() => (failing ? { status: 503, body: { error: { code: 'upstream_unavailable', message: 'tool-orchestrator did not answer' } } } : { body: comparison() }));
    const user = userEvent.setup();
    renderAt(<App />, URL_AB);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Comparison unavailable');
    expect(alert).toHaveTextContent('tool-orchestrator did not answer');
    failing = false;
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('table', { name: /Tools by identity/ })).toBeInTheDocument();
  });
  it('filter changes replace the history entry; a selection pushes one', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(withBack(), URL_AB);
    const table = await screen.findByRole('table', { name: /Tools by identity/ });
    await user.click(screen.getByRole('checkbox', { name: 'Differences only' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('diff=1'));
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(screen.getByTestId('location')).toHaveTextContent('diff=1'); // nothing was pushed
    await user.click(within(table).getByRole('button', { name: 'ban_user' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel='));
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('sel='));
  });
});

describe('row helpers', () => {
  const rows = comparison().rows;
  it('filterRows matches names, IDs and advertised names, case-insensitively, and drops "same" rows on request', () => {
    expect(filterRows(rows, 'UTILITY.GET', false).map((r) => r.key)).toEqual(['tool:mcp:get_state']);
    expect(filterRows(rows, 'mcp:same', false)).toHaveLength(1);
    expect(filterRows(rows, undefined, true).map((r) => r.difference)).not.toContain('same');
    expect(filterRows(rows, '  ', false)).toHaveLength(5);
  });
  it('selectionPresent finds a tool by registry ID and an advertisement by endpoint and name', () => {
    expect(selectionPresent('tool:mcp:ban_user', rows)).toBe(true);
    expect(selectionPresent('tool:mcp:nope', rows)).toBe(false);
    expect(selectionPresent('adv:ns:utility|get_state', rows)).toBe(true);
    expect(selectionPresent('adv:ns:domain|get_state', rows)).toBe(false);
  });
});
