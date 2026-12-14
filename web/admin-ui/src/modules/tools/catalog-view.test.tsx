import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useNavigate } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { CatalogResponse } from '@contracts';
import { App } from '../../app/app';
import { installFetch, renderAt, sessionFixture } from '../../test/helpers';

const AT = '2026-12-14T15:00:00.000Z';

const catalog = (overrides: Partial<CatalogResponse> = {}): CatalogResponse => ({
  records: [
    { id: 'mcp:get_state', canonicalName: 'get_state', description: 'Reads state', source: 'mcp', status: 'active', namespaces: ['domain', 'utility'] },
    { id: 'composition:grockle', canonicalName: 'grockle', source: 'composition', status: 'active', namespaces: ['domain/creative'] },
  ],
  total: 2,
  facets: {
    namespaces: [{ value: 'domain', count: 2 }, { value: 'utility', count: 1 }],
    sources: [{ value: 'composition', count: 1 }, { value: 'mcp', count: 1 }],
    statuses: [{ value: 'active', count: 2 }],
  },
  registry: { snapshotAt: AT },
  ...overrides,
});

const serve = (reply: (url: string) => { status?: number; body?: unknown }) =>
  installFetch({
    'GET /api/v1/session': { body: sessionFixture() },
    'GET /api/v1/tools/catalog': (call) => reply(call.url),
  });

/** A stand-in for the browser's Back button. */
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

describe('the catalog view', () => {
  it('shows registry ID, canonical name, description, source, status and namespaces in a captioned table', async () => {
    serve(() => ({ body: catalog() }));
    renderAt(<App />, '/tools/catalog?env=staging');

    const table = await screen.findByRole('table', { name: 'Registry tools' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Registry ID', 'Canonical name', 'Description', 'Source', 'Status', 'Namespaces',
    ]);
    const row = within(table).getByRole('row', { name: /mcp:get_state/ });
    expect(row).toHaveTextContent('Reads state');
    expect(row).toHaveTextContent('domain, utility');
    expect(screen.getByText(/2 tools, registry read 2026-12-14 15:00:00 UTC/)).toBeInTheDocument();
  });

  it('opens /tools at the catalog and keeps the query string', async () => {
    serve(() => ({ body: catalog() }));
    renderAt(<App />, '/tools?env=staging&q=grock');
    await screen.findByRole('table', { name: 'Registry tools' });
    expect(screen.getByTestId('location')).toHaveTextContent('/tools/catalog?env=staging&q=grock');
  });

  it('writes search and filters to the URL with replace navigation, and sends them to the API', async () => {
    const fetched = serve(() => ({ body: catalog() }));
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging');
    await screen.findByRole('table', { name: 'Registry tools' });

    await user.type(screen.getByRole('searchbox', { name: 'Search tools' }), 'grockle{Enter}');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/tools/catalog?env=staging&q=grockle'));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Namespace' }), 'domain');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'mcp');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/tools/catalog?env=staging&q=grockle&ns=domain&source=mcp'));

    await waitFor(() => expect(fetched.calls.at(-1)?.url).toBe('/api/v1/tools/catalog?env=staging&q=grockle&ns=domain&source=mcp'));
    // Clearing a filter removes its parameter.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Namespace' }), 'All');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/tools/catalog?env=staging&q=grockle&source=mcp'));
  });

  it('restores the same inquiry from a reloaded URL', async () => {
    const fetched = serve(() => ({ body: catalog() }));
    renderAt(<App />, '/tools/catalog?env=staging&q=gro&ns=domain&source=composition&status=active');
    await screen.findByRole('table', { name: 'Registry tools' });
    expect(screen.getByRole('searchbox', { name: 'Search tools' })).toHaveValue('gro');
    expect(screen.getByRole('combobox', { name: 'Namespace' })).toHaveValue('domain');
    expect(screen.getByRole('combobox', { name: 'Source' })).toHaveValue('composition');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('active');
    expect(fetched.calls.at(-1)?.url).toBe('/api/v1/tools/catalog?env=staging&q=gro&ns=domain&source=composition&status=active');
  });

  it('keeps a and b (and a filter value the registry no longer has) when the filters change', async () => {
    serve(() => ({ body: catalog() }));
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging&a=root&b=consumer:llm-bot&ns=gone');
    await screen.findByRole('table', { name: 'Registry tools' });
    expect(screen.getByRole('combobox', { name: 'Namespace' })).toHaveValue('gone');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'mcp');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('a=root&b=consumer%3Allm-bot&ns=gone&source=mcp'));
  });

  it('selecting a row pushes sel, marks the row, and keeps the table', async () => {
    serve(() => ({ body: catalog() }));
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging&q=g');
    await screen.findByRole('table', { name: 'Registry tools' });
    await user.click(screen.getByRole('button', { name: 'grockle' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=tool%3Acomposition%3Agrockle'));
    expect(screen.getByRole('row', { name: /composition:grockle/ })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('row', { name: /mcp:get_state/ })).not.toHaveAttribute('aria-current');
  });

  it('lists observed names with endpoint, capture time and identity, and choosing one sets sel=adv:', async () => {
    serve(() => ({
      body: catalog({
        observedNames: [
          { name: 'utility.get_state', endpoint: 'ns:utility', capturedAt: AT, identity: { kind: 'endpoint-asserted', toolId: 'mcp:get_state', derivation: 'namespaced', registryRecord: 'found' } },
          { name: 'mystery', endpoint: 'root', capturedAt: AT, identity: { kind: 'unresolved', reason: 'no-assertion' } },
        ],
      }),
    }));
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging&q=get&a=root');
    const observed = await screen.findByRole('table', { name: 'Observed names' });
    const row = within(observed).getByRole('row', { name: /utility.get_state/ });
    expect(row).toHaveTextContent('ns:utility');
    expect(row).toHaveTextContent('2026-12-14 15:00:00 UTC');
    expect(row).toHaveTextContent('mcp:get_state (registry ID asserted by endpoint)');
    expect(within(observed).getByRole('row', { name: /mystery/ })).toHaveTextContent('unresolved');
    await user.click(within(observed).getByRole('button', { name: 'utility.get_state' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=adv%3Ans%3Autility%7Cutility.get_state'));
  });

  it('shows no observed-names table when the answer has none', async () => {
    serve(() => ({ body: catalog() }));
    renderAt(<App />, '/tools/catalog?env=staging');
    await screen.findByRole('table', { name: 'Registry tools' });
    expect(screen.queryByRole('table', { name: 'Observed names' })).toBeNull();
  });

  it('says "No tools match" for an empty result, which is not the failure state', async () => {
    serve(() => ({ body: catalog({ records: [], total: 0 }) }));
    renderAt(<App />, '/tools/catalog?env=staging&q=zzz');
    expect(await screen.findByText('No tools match')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Registry tools' })).toBeNull();
    expect(screen.queryByText('Catalog unavailable')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('says "Catalog unavailable" with Retry when the read fails, and Retry reads again', async () => {
    let failing = true;
    const fetched = serve(() =>
      failing
        ? { status: 503, body: { error: { code: 'catalog_unavailable', message: 'The tool registry could not be read', details: { code: 'db_down' } } } }
        : { body: catalog() },
    );
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging');
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: 'Catalog unavailable' })).toBeInTheDocument();
    expect(alert).toHaveTextContent('The tool registry could not be read (db_down)');
    expect(screen.queryByText('No tools match')).toBeNull();

    failing = false;
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('table', { name: 'Registry tools' })).toBeInTheDocument();
    expect(fetched.callsTo('GET /api/v1/tools/catalog')).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says which environment a link is for when the server serves another', async () => {
    serve(() => ({ status: 409, body: { error: { code: 'environment_mismatch', message: 'wrong', details: { environment: 'staging' } } } }));
    renderAt(<App />, '/tools/catalog?env=production');
    expect(await screen.findByText('This link is for environment production; you are on staging.')).toBeInTheDocument();
  });

  it('keeps the earlier results visible while a new search runs', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => (release = r));
    installFetch({
      'GET /api/v1/session': { body: sessionFixture() },
      'GET /api/v1/tools/catalog': async (call) => {
        if (call.url.includes('q=slow')) await gate;
        return { body: catalog() };
      },
    });
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging');
    await screen.findByRole('table', { name: 'Registry tools' });
    await user.type(screen.getByRole('searchbox', { name: 'Search tools' }), 'slow{Enter}');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('q=slow'));
    expect(screen.getByRole('table', { name: 'Registry tools' })).toBeInTheDocument();
    release?.();
  });

  it('is operable by keyboard: the search box, the filters and a row button take focus in order', async () => {
    serve(() => ({ body: catalog() }));
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging');
    await screen.findByRole('table', { name: 'Registry tools' });
    screen.getByRole('searchbox', { name: 'Search tools' }).focus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Search' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('combobox', { name: 'Namespace' })).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'get_state' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=tool%3Amcp%3Aget_state'));
  });
  it('filters replace the history entry, so Back does not step through every filter change', async () => {
    serve(() => ({ body: catalog() }));
    const user = userEvent.setup();
    renderAt(withBack(), '/tools/catalog?env=staging');
    await screen.findByRole('table', { name: 'Registry tools' });
    await user.type(screen.getByRole('searchbox', { name: 'Search tools' }), 'grockle{Enter}');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'mcp');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('q=grockle&source=mcp'));
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    // Nothing was pushed, so there is no earlier entry to go back to.
    expect(screen.getByTestId('location')).toHaveTextContent('q=grockle&source=mcp');
  });

  it('a selection pushes a history entry, so Back returns to the unselected view', async () => {
    serve(() => ({ body: catalog() }));
    const user = userEvent.setup();
    renderAt(withBack(), '/tools/catalog?env=staging&q=g');
    await screen.findByRole('table', { name: 'Registry tools' });
    await user.click(screen.getByRole('button', { name: 'grockle' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel='));
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('sel='));
    expect(screen.getByTestId('location')).toHaveTextContent('/tools/catalog?env=staging&q=g');
  });

  it('sends the active comparison (a and b) to the API so observed names can be listed', async () => {
    const fetched = serve(() => ({ body: catalog() }));
    renderAt(<App />, '/tools/catalog?env=staging&q=get&a=root&b=consumer:llm-bot');
    await screen.findByRole('table', { name: 'Registry tools' });
    const url = new URL(fetched.calls.at(-1)?.url ?? '', 'http://x');
    expect(url.searchParams.get('a')).toBe('root');
    expect(url.searchParams.get('b')).toBe('consumer:llm-bot');
  });
});
