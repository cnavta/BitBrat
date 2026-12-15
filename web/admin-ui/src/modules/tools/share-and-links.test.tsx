import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Comparison, Inspection } from '@contracts';
import { App } from '../../app/app';
import { installFetch, renderAt, sessionFixture } from '../../test/helpers';

const AT = '2026-12-14T15:00:00.000Z';
const NOTES = { rejected: [], collapsed: [], duplicates: [] };
const OBS = (endpoint: string, capturedAt = AT, state: 'complete' | 'failed' = 'complete') => ({
  endpoint, path: endpoint === 'root' ? '/mcp' : `/mcp/${endpoint.slice(3)}`, startedAt: capturedAt, capturedAt, durationMs: 5, state, pages: 1, count: 2, fromCache: false,
  ...(state === 'failed' && { error: { code: 'timeout' as const, message: 'No answer' } }),
});
const CONFIG = (ref: string, endpoints: string[]) => ({ ref, label: ref, source: 'inline' as const, endpoints, resolvedAt: AT, notes: NOTES });

const comparison = (capturedAt = AT, state: 'complete' | 'failed' = 'complete'): Comparison => ({
  environment: 'staging',
  generatedAt: capturedAt,
  sides: {
    a: { configuration: CONFIG('root', ['root']), observations: [OBS('root', capturedAt)] },
    b: { configuration: CONFIG('ns:utility', ['ns:utility']), observations: [OBS('ns:utility', capturedAt, state)] },
  },
  rows: [
    { key: 'tool:grockle', identity: { kind: 'registry', toolId: 'grockle', registryRecord: 'found', canonicalName: 'grockle' }, a: { state: 'advertised', advertisements: [{ endpoint: 'root', name: 'domain.grockle' }] }, b: { state: 'advertised', advertisements: [{ endpoint: 'ns:utility', name: 'grockle' }] }, difference: 'spelling' },
  ],
  summary: { same: 0, spelling: 1, onlyA: 0, onlyB: 0, indeterminate: 0, unresolved: 0 },
  registry: { available: true, snapshotAt: capturedAt },
});

const inspection: Inspection = {
  selection: 'tool:grockle',
  resolution: 'registry-tool',
  tool: { id: 'grockle', canonicalName: 'grockle', source: 'composition', status: 'active', namespaces: ['domain'], provenance: {}, accessRequirements: {} },
  fields: { description: 'not-recorded', inputSchema: 'not-recorded', outputSchema: 'not-recorded', accessRequirements: 'present', provenance: 'present', composition: 'present' },
  advertisements: [{ endpoint: 'root', name: 'domain.grockle', capturedAt: AT, observationState: 'complete' }],
  observations: [OBS('root')],
  composition: { name: 'grockle', relationship: 'declared', steps: [{ id: 'one', kind: 'call', call: { ref: 'mcp:get_state', toolId: 'mcp:get_state', found: true } }] },
  missing: [],
};
const getState: Inspection = { ...inspection, selection: 'tool:mcp:get_state', tool: { ...inspection.tool!, id: 'mcp:get_state', canonicalName: 'get_state', source: 'mcp' }, composition: undefined };

const CATALOG = { records: [{ id: 'grockle', canonicalName: 'grockle', source: 'composition', status: 'active', namespaces: ['domain'] }], total: 1, facets: { namespaces: [], sources: [], statuses: [] }, registry: { snapshotAt: AT } };

const serve = (over: Parameters<typeof installFetch>[0] = {}, session = sessionFixture()) =>
  installFetch({
    'GET /api/v1/session': { body: session },
    'GET /api/v1/tools/configurations': { body: { presets: [], namespaces: [], registry: { available: true } } },
    'GET /api/v1/tools/comparison': { body: comparison() },
    'GET /api/v1/tools/catalog': { body: CATALOG },
    'GET /api/v1/tools/inspection': (call) => ({ body: new URL(call.url, 'http://x').searchParams.get('sel') === 'tool:mcp:get_state' ? getState : inspection }),
    ...over,
  });

const COMPARE = '/tools/compare?env=staging&a=root&b=ns:utility';
const origin = () => window.location.origin;

describe('Copy link', () => {
  it('copies this page with env, without refresh, and announces it in the one live region', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, `${COMPARE}&q=gro&diff=1&refresh=1`);
    await screen.findByRole('table', { name: /Tools by identity/ });
    await user.click(within(screen.getByRole('group', { name: 'Share this comparison' })).getByRole('button', { name: 'Copy link' }));
    const copied = await navigator.clipboard.readText();
    expect(copied).toBe(`${origin()}/tools/compare?env=staging&q=gro&a=root&b=ns%3Autility&diff=1`);
    expect(copied).not.toContain('refresh');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Link copied'));
  });

  it('adds env when the address did not carry it', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?q=gro');
    await screen.findByRole('table', { name: 'Registry tools' });
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe(`${origin()}/tools/catalog?env=staging&q=gro`);
  });

  it('shows the text to copy by hand when the clipboard cannot be used, and says so', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging');
    await screen.findByRole('table', { name: 'Registry tools' });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByRole('textbox', { name: 'Copy this text' })).toHaveValue(`${origin()}/tools/catalog?env=staging`);
    expect(screen.getByRole('status')).toHaveTextContent('Link could not be copied; it is shown below');
  });
});

describe('Copy for agent', () => {
  it('copies tools.catalog with the catalog arguments', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, '/tools/catalog?env=staging&q=tavily&source=mcp&a=root');
    await screen.findByRole('table', { name: 'Registry tools' });
    await user.click(screen.getByRole('button', { name: 'Copy for agent' }));
    expect(await navigator.clipboard.readText()).toBe('tools.catalog\n' + JSON.stringify({ context: 'staging', query: 'tavily', source: 'mcp', a: 'root' }, null, 2));
  });

  it('copies tools.compare with differencesOnly written out', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, `${COMPARE}&diff=1`);
    await screen.findByRole('table', { name: /Tools by identity/ });
    await user.click(within(screen.getByRole('group', { name: 'Share this comparison' })).getByRole('button', { name: 'Copy for agent' }));
    expect(await navigator.clipboard.readText()).toBe('tools.compare\n' + JSON.stringify({ context: 'staging', a: 'root', b: 'ns:utility', differencesOnly: true }, null, 2));
  });

  it('copies tools.inspect from the inspector, next to the view it was opened from', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, `${COMPARE}&sel=tool%3Agrockle`);
    const panel = await screen.findByRole('complementary', { name: 'Inspector' });
    await user.click(within(panel).getByRole('button', { name: 'Copy for agent' }));
    expect(await navigator.clipboard.readText()).toBe('tools.inspect\n' + JSON.stringify({ context: 'staging', selection: 'tool:grockle', a: 'root', b: 'ns:utility' }, null, 2));
  });
});

describe('link states', () => {
  it('AC-11: the same URL asks the server the same question for a second principal and shows its own capture times', async () => {
    const first = serve({ 'GET /api/v1/tools/comparison': { body: comparison('2026-12-14T15:00:00.000Z') } }, sessionFixture({ principal: { uid: 'twitch:1', displayName: 'First', method: 'oauth:twitch' } }));
    renderAt(<App />, `${COMPARE}&diff=1&q=gro`);
    const sideA = await screen.findByRole('table', { name: 'Endpoints of side A' });
    expect(sideA).toHaveTextContent('2026-12-14 15:00:00 UTC');
    const askedFirst = first.callsTo('GET /api/v1/tools/comparison').map((c) => c.url);
    cleanup();

    const second = serve({ 'GET /api/v1/tools/comparison': { body: comparison('2026-12-14 16:30:00'.replace(' ', 'T') + '.000Z') } }, sessionFixture({ principal: { uid: 'discord:2', displayName: 'Second', method: 'oauth:discord' } }));
    renderAt(<App />, `${COMPARE}&diff=1&q=gro`);
    const sideA2 = await screen.findByRole('table', { name: 'Endpoints of side A' });
    expect(sideA2).toHaveTextContent('2026-12-14 16:30:00 UTC');
    expect(sideA2).not.toHaveTextContent('15:00:00');
    expect(second.callsTo('GET /api/v1/tools/comparison').map((c) => c.url)).toEqual(askedFirst);
    expect(screen.getByRole('searchbox', { name: 'Filter rows' })).toHaveValue('gro');
    expect(screen.getByRole('checkbox', { name: 'Differences only' })).toBeChecked();
  });

  it('AC-13: a person without tool:inspect sees the no-access page with their own ID, and nothing is read', async () => {
    const fetched = serve({}, sessionFixture({ principal: { uid: 'twitch:55501', displayName: 'Newcomer', method: 'oauth:twitch' }, permissions: [], modules: [{ id: 'tools', title: 'Tool workbench', basePath: '/tools', permitted: false }] }));
    renderAt(<App />, `${COMPARE}&sel=tool%3Agrockle`);
    expect(await screen.findByRole('heading', { name: 'No access' })).toBeInTheDocument();
    expect(screen.getByText('twitch:55501')).toBeInTheDocument();
    expect(screen.getByText(/ask an administrator of the staging environment/)).toBeInTheDocument();
    expect(fetched.calls.filter((c) => c.url.startsWith('/api/v1/tools'))).toHaveLength(0);
  });

  it('AC-13: a link for another environment says so, reads nothing, and offers the same inquiry here', async () => {
    const fetched = serve();
    const user = userEvent.setup();
    renderAt(<App />, '/tools/compare?env=production&a=root&b=ns:utility');
    expect(await screen.findByText('This link is for environment production; you are on staging.')).toBeInTheDocument();
    expect(fetched.calls.filter((c) => c.url.startsWith('/api/v1/tools'))).toHaveLength(0);
    await user.click(screen.getByRole('link', { name: 'Open the same inquiry on staging' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/tools/compare?env=staging&a=root&b=ns%3Autility'));
    expect(await screen.findByRole('table', { name: /Tools by identity/ })).toBeInTheDocument();
  });

  it('AC-13: a link whose selection no longer exists says so', async () => {
    serve({ 'GET /api/v1/tools/inspection': { body: { selection: 'adv:root|gone', resolution: 'not-found', fields: {}, advertisements: [], observations: [], missing: ['identity'] } } });
    renderAt(<App />, `${COMPARE}&sel=${encodeURIComponent('adv:root|gone')}`);
    const panel = await screen.findByRole('complementary', { name: 'Inspector' });
    expect(await within(panel).findByText('The selected item is no longer advertised')).toBeInTheDocument();
  });

  it('shows only "Not accessible or no longer present" for a selection the recipient may not read', async () => {
    serve({ 'GET /api/v1/tools/inspection': { status: 403, body: { error: { code: 'forbidden', message: 'detail that must not show' } } } });
    renderAt(<App />, `${COMPARE}&sel=tool%3Agrockle`);
    expect(await screen.findByText('Not accessible or no longer present')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('detail that must not show');
  });
});

describe('announcements and the keyboard path', () => {
  it('announces a finished capture, and a failed endpoint, in the one live region', async () => {
    serve({ 'GET /api/v1/tools/comparison': { body: comparison(AT, 'failed') } });
    renderAt(<App />, COMPARE);
    await screen.findByRole('table', { name: /Tools by identity/ });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Comparison captured; 1 endpoint failed'));
    expect(document.querySelectorAll('[aria-live]')).toHaveLength(1);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('completes compare, inspect, follow a referenced call, and back with the keyboard only', async () => {
    serve();
    const user = userEvent.setup();
    renderAt(<App />, COMPARE);
    await screen.findByRole('table', { name: /Tools by identity/ });

    /** Tab until the named button has focus; fails if it is not reachable in a sensible number of steps. */
    const tabTo = async (name: string | RegExp) => {
      for (let i = 0; i < 60; i += 1) {
        await user.tab();
        const el = document.activeElement;
        if (el instanceof HTMLElement && el.tagName === 'BUTTON' && (typeof name === 'string' ? el.textContent === name : name.test(el.textContent ?? ''))) return;
      }
      throw new Error(`"${String(name)}" was not reachable by Tab`);
    };

    await tabTo('grockle');
    await user.keyboard('{Enter}');
    const panel = await screen.findByRole('complementary', { name: 'Inspector' });
    expect(within(panel).getByRole('heading', { name: 'Inspector' })).toHaveFocus();
    await within(panel).findByRole('heading', { name: 'Composition' });

    await tabTo('mcp:get_state');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=tool%3Amcp%3Aget_state'));
    await tabTo(/^Back to grockle$/);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('sel=tool%3Agrockle'));
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
  });
});
