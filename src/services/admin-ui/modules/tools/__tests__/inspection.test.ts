import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { REGISTRY_META_KEY } from '../../../../../common/mcp/registry-meta';
import { inspectionSchema, type CatalogRecord, type Inspection } from '../../../../../types/tool-workbench';
import { createNamespaceResolver } from '../../../../../common/tool-namespaces/resolver';
import type { ToolNamespaces } from '../../../../../common/tool-namespaces/contract';
import type { RegistrySnapshot } from '../registry-snapshot';
import { createApiHarness, type ApiHarness } from './support/api-harness';
import { jsonToolResult, StubMcpServer, type StubReply, type StubRequest } from './support/stub-mcp-server';

// The real example composition, not a copy: its two calls are registry IDs.
const GROCKLE = yaml.load(fs.readFileSync(path.resolve(__dirname, '../../../../../..', 'examples/compositions/grockle.yaml'), 'utf8')) as {
  metadata: { name: string; version: number };
  spec: { steps: Array<Record<string, unknown>>; return: unknown };
};

const RBAC = { userRoles: { required: ['admin'], denied: [] }, modelRoles: { required: [], denied: [] }, modelTiers: { allowed: [], denied: [] } };
const DOCS: Record<string, Record<string, unknown>> = {
  'mcp:alpha': {
    id: 'mcp:alpha', canonicalName: 'alpha', description: 'The alpha tool', source: 'mcp', status: 'degraded',
    namespaces: ['utility', 'domain/creative'],
    inputSchema: { type: 'object', properties: { x: { type: 'string' } } }, outputSchema: { type: 'object', properties: { y: { type: 'number' } } },
    sourceMetadata: { mcpServer: { name: 'alpha-mcp', version: '1.2.0' } }, rbac: RBAC,
    config: { timeoutMs: 30000, retryPolicy: { maxAttempts: 2, backoffMs: 100 } }, health: { status: 'degraded', lastError: 'timeout' },
    lifecycle: { degradedBy: 'heartbeat.timeout', degradedReason: 'No heartbeat' },
    tags: [], relatedTools: [], importedAt: '2026-12-01T10:00:00.000Z', lastUpdatedAt: '2026-12-10T10:00:00.000Z',
  },
  // A bare row: no description, output schema, access rules or provenance.
  'mcp:bare': { id: 'mcp:bare', canonicalName: 'bare', source: 'mcp', status: 'active', namespaces: [], inputSchema: { type: 'object' }, tags: [], relatedTools: [] },
  'mcp:get_state': { id: 'mcp:get_state', canonicalName: 'get_state', source: 'mcp', status: 'active', namespaces: ['domain/story'], inputSchema: {}, rbac: RBAC },
  'mcp:generate_image': { id: 'mcp:generate_image', canonicalName: 'generate_image', source: 'mcp', status: 'active', namespaces: ['domain/creative'], inputSchema: {}, rbac: RBAC },
  'composition:grockle': {
    id: 'composition:grockle', canonicalName: 'grockle', description: 'Generates an image', source: 'composition', status: 'active',
    namespaces: ['domain/creative'], inputSchema: { type: 'object' }, rbac: RBAC,
    sourceMetadata: { composition: { toolIds: ['mcp:get_state', 'mcp:generate_image'], strategy: 'conditional' } },
  },
};
const rowsOf = (ids: string[]): CatalogRecord[] =>
  ids.map((id) => ({ id, canonicalName: String(DOCS[id]?.canonicalName ?? id), source: String(DOCS[id]?.source ?? 'mcp'), status: 'active', namespaces: [] }));
const snapshotOf = (ids = Object.keys(DOCS)): RegistrySnapshot => ({ available: true, snapshotAt: '2026-12-12T02:00:00.000Z', rows: rowsOf(ids), ids: new Set(ids) });

const meta = (toolId: string) => ({ [REGISTRY_META_KEY]: { toolId, derivation: 'canonical' } });
const listed = (tools: Array<[name: string, toolId?: string, description?: string]>) =>
  tools.map(([name, toolId, description]) => ({ name, ...(description !== undefined && { description }), inputSchema: { type: 'object' }, ...(toolId && { _meta: meta(toolId) }) }));

const toolError = (text: string): StubReply => ({ result: { isError: true, content: [{ type: 'text', text }] } });
const argsOf = (req: StubRequest) => (req.rpc?.params as { arguments?: Record<string, unknown> } | undefined)?.arguments ?? {};

describe('GET /api/v1/tools/inspection', () => {
  const mcp = new StubMcpServer();
  let harness: ApiHarness | undefined;
  let registryGet: jest.Mock;
  let served: Record<string, ReturnType<typeof listed> | 'fail'>;
  let docs: Record<string, Record<string, unknown>>;
  let compositions: Record<string, unknown>;

  const calls = (tool: string) => mcp.rpcCalls('tools/call').filter((r) => (r.rpc?.params as { name?: string }).name === tool);
  const listPaths = () => mcp.rpcCalls('tools/list').map((r) => r.path).sort();

  const open = async (snapshot: RegistrySnapshot = snapshotOf(), extra: Parameters<typeof createApiHarness>[0] = {}) => {
    registryGet = jest.fn(async () => snapshot);
    harness = await createApiHarness({
      env: { TOOL_ORCHESTRATOR_URL: `${mcp.url}/mcp` },
      ...extra,
      // No architecture.yaml mapping unless a test passes one (Sprint 381, BL-015): the records here stay verbatim.
      overrides: { registry: { get: registryGet } as never, namespaces: null, ...extra.overrides },
    });
  };
  const inspect = async (query: string): Promise<Inspection> => {
    const res = await (harness as ApiHarness).get(`/api/v1/tools/inspection?${query}`);
    expect([query, res.status]).toEqual([query, 200]);
    return inspectionSchema.parse(res.body);
  };

  beforeAll(() => mcp.start());
  afterAll(() => mcp.stop());
  beforeEach(() => {
    mcp.reset();
    docs = { ...DOCS };
    compositions = { grockle: { id: 'x', metadata: { ...GROCKLE.metadata, description: 'd' }, spec: GROCKLE.spec, dependencies: [] } };
    served = {
      '/mcp': listed([['tool.list'], ['utility.alpha', 'mcp:alpha', 'alpha on root'], ['domain.creative.grockle', 'composition:grockle'], ['ghost_tool', 'mcp:ghost'], ['Unasserted_Name', undefined, 'no identity here']]),
      '/mcp/utility': listed([['alpha', 'mcp:alpha', 'alpha in utility']]),
      '/mcp/domain/creative': listed([['alpha', 'mcp:alpha'], ['grockle', 'composition:grockle']]),
    };
    mcp.handlers.list = (req) => (served[req.path] === 'fail' ? { status: 500 } : { result: { tools: served[req.path] ?? [] } });
    mcp.handlers.call = (req) => {
      const name = (req.rpc?.params as { name?: string }).name;
      const args = argsOf(req);
      if (name === 'tool.get') {
        const doc = docs[String(args.toolId)];
        return doc ? jsonToolResult(doc) : toolError(`Tool not found: ${String(args.toolId)}`);
      }
      if (name === 'composition.get') {
        const c = compositions[String(args.name)];
        return c ? jsonToolResult(c) : toolError(`Error: Composition not found: ${String(args.name)}`);
      }
      return { error: { code: -32601, message: 'Method not found' } };
    };
  });
  afterEach(async () => { await harness?.close(); harness = undefined; });

  describe('tool: selections', () => {
    it('returns the registry record verbatim, with field states, observations and where it is advertised', async () => {
      await open();
      const res = await (harness as ApiHarness).get('/api/v1/tools/inspection?sel=tool:mcp:alpha');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const r = inspectionSchema.parse(res.body);
      expect(r.selection).toBe('tool:mcp:alpha');
      expect(r.resolution).toBe('registry-tool');
      expect(r.identityEvidence).toBeUndefined();
      expect(r.missing).toEqual([]);
      expect(r.tool).toEqual({
        id: 'mcp:alpha', canonicalName: 'alpha', description: 'The alpha tool', source: 'mcp', status: 'degraded',
        lifecycle: DOCS['mcp:alpha'].lifecycle, namespaces: ['utility', 'domain/creative'],
        inputSchema: DOCS['mcp:alpha'].inputSchema, outputSchema: DOCS['mcp:alpha'].outputSchema,
        provenance: DOCS['mcp:alpha'].sourceMetadata, accessRequirements: RBAC,
        config: DOCS['mcp:alpha'].config, health: DOCS['mcp:alpha'].health,
        importedAt: '2026-12-01T10:00:00.000Z', lastUpdatedAt: '2026-12-10T10:00:00.000Z',
      });
      expect(r.fields).toEqual({ description: 'present', inputSchema: 'present', outputSchema: 'present', accessRequirements: 'present', provenance: 'present' });
      expect(r.composition).toBeUndefined();

      // root and each of the tool's namespaces, once each
      expect(listPaths()).toEqual(['/mcp', '/mcp/domain/creative', '/mcp/utility']);
      expect(r.observations.map((o) => o.endpoint)).toEqual(['root', 'ns:domain/creative', 'ns:utility']); // root first, then namespaces in order
      expect(r.observations.every((o) => o.state === 'complete' && !('advertisements' in o))).toBe(true);
      expect(r.advertisements.map((a) => `${a.endpoint}|${a.name}`)).toEqual(['ns:domain/creative|alpha', 'ns:utility|alpha', 'root|utility.alpha']);
      expect(r.advertisements.find((a) => a.endpoint === 'ns:utility')).toMatchObject({ description: 'alpha in utility', observationState: 'complete' });
      expect(calls('tool.get')).toHaveLength(1);
    });

    it('AC-10: a row without a value says not-recorded, never an empty value or an error', async () => {
      await open();
      const r = await inspect('sel=tool:mcp:bare');
      expect(r.resolution).toBe('registry-tool');
      expect(r.fields).toEqual({ description: 'not-recorded', inputSchema: 'present', outputSchema: 'not-recorded', accessRequirements: 'not-recorded', provenance: 'not-recorded' });
      expect(r.tool).toMatchObject({ id: 'mcp:bare', canonicalName: 'bare', provenance: null, accessRequirements: null });
      expect('outputSchema' in (r.tool as object)).toBe(false);
      expect('description' in (r.tool as object)).toBe(false);
      expect(r.missing).toEqual([]);
      expect(listPaths()).toEqual(['/mcp']); // no namespaces: root only
    });

    it('an empty string and null count as not recorded, like a missing value', async () => {
      docs['mcp:blank'] = { id: 'mcp:blank', canonicalName: 'blank', source: 'mcp', status: 'active', namespaces: [], description: '   ', inputSchema: null, outputSchema: null, sourceMetadata: null, rbac: null };
      await open();
      const r = await inspect('sel=tool:mcp:blank');
      expect(r.fields).toEqual({ description: 'not-recorded', inputSchema: 'not-recorded', outputSchema: 'not-recorded', accessRequirements: 'not-recorded', provenance: 'not-recorded' });
      expect(r.tool).toMatchObject({ provenance: null, accessRequirements: null });
    });

    it('an ID the registry does not have is not-found, with advertisements that assert it', async () => {
      await open();
      const r = await inspect('sel=tool:mcp:ghost');
      expect(r.resolution).toBe('not-found');
      expect(r.tool).toBeUndefined();
      expect(r.missing).toEqual(['registry-record']);
      expect(r.fields).toEqual({});
      expect(r.advertisements).toEqual([expect.objectContaining({ endpoint: 'root', name: 'ghost_tool' })]);
      expect(listPaths()).toEqual(['/mcp']);
    });

    it('a selection is exact: a trailing space is part of the ID or name, not trimmed away', async () => {
      await open();
      const byId = await inspect(`sel=${encodeURIComponent('tool:mcp:alpha ')}`);
      expect(byId.resolution).toBe('not-found');
      expect(argsOf(calls('tool.get')[0])).toEqual({ toolId: 'mcp:alpha ' });
      const byName = await inspect(`sel=${encodeURIComponent('adv:ns:utility|alpha ')}`);
      expect(byName.resolution).toBe('not-found');
    });

    it('an ID with a colon, a slash or spaces is passed to the registry unchanged', async () => {
      docs['internal:tool-orchestrator/tool.list'] = { id: 'internal:tool-orchestrator/tool.list', canonicalName: 'tool.list', source: 'internal', status: 'active', namespaces: [] };
      await open();
      const r = await inspect(`sel=${encodeURIComponent('tool:internal:tool-orchestrator/tool.list')}`);
      expect(r.tool?.id).toBe('internal:tool-orchestrator/tool.list');
      expect(argsOf(calls('tool.get')[0])).toEqual({ toolId: 'internal:tool-orchestrator/tool.list' });
    });
  });

  describe('expected namespaces from architecture.yaml (Sprint 381, BL-015)', () => {
    const SECTION = {
      'chat/story': { kind: 'capability', description: 'Stories', audience: ['chat'], tools: ['state-engine:get_state'] },
      'data/state': { kind: 'capability', description: 'State', audience: ['operator'], tools: ['state-engine:state.*'] },
    } as unknown as ToolNamespaces;
    const resolver = createNamespaceResolver(SECTION, { services: ['state-engine'] });
    const withOrigin = (id: string, extra: Record<string, unknown> = {}) => {
      docs[id] = { ...docs[id], sourceMetadata: { mcpServer: { name: 'state-engine' } }, ...extra };
    };

    it('equal: the row already has the namespaces the mapping assigns', async () => {
      withOrigin('mcp:get_state', { namespaces: ['chat/story'] });
      await open(snapshotOf(), { overrides: { namespaces: resolver } });
      const r = await inspect('sel=tool:mcp:get_state');
      expect(r.tool).toMatchObject({ namespaces: ['chat/story'], expectedNamespaces: ['chat/story'], expectedReason: 'mapped' });
      expect(r.tool?.namespaceAssignment).toBeUndefined();
    });

    it('drifted: the row keeps its old namespaces, the mapping assigns others; a manual marker is passed on', async () => {
      withOrigin('mcp:get_state', { namespaceAssignment: 'manual' }); // namespaces stay ['domain/story']
      await open(snapshotOf(), { overrides: { namespaces: resolver } });
      const r = await inspect('sel=tool:mcp:get_state');
      expect(r.tool).toMatchObject({ namespaces: ['domain/story'], expectedNamespaces: ['chat/story'], expectedReason: 'mapped', namespaceAssignment: 'manual' });
    });

    it('a tool no entry maps is expected in unassigned/<origin>', async () => {
      withOrigin('mcp:bare');
      await open(snapshotOf(), { overrides: { namespaces: resolver } });
      const r = await inspect('sel=tool:mcp:bare');
      expect(r.tool).toMatchObject({ expectedNamespaces: ['unassigned/state-engine'], expectedReason: 'no-match' });
    });

    it('no mapping loaded: no expectation at all, rather than a false drift', async () => {
      await open();
      const r = await inspect('sel=tool:mcp:get_state');
      expect(r.tool).not.toHaveProperty('expectedNamespaces');
      expect(r.tool).not.toHaveProperty('expectedReason');
    });
  });

  describe('adv: selections', () => {
    it('with an assertion returns the asserted record, and the identity evidence agrees with it', async () => {
      await open();
      const r = await inspect(`sel=${encodeURIComponent('adv:ns:utility|alpha')}`);
      expect(r.resolution).toBe('registry-tool');
      expect(r.identityEvidence).toEqual({ kind: 'endpoint-asserted', toolId: 'mcp:alpha', derivation: 'canonical', registryRecord: 'found' });
      expect(r.tool?.id).toBe('mcp:alpha');
      expect(r.missing).toEqual([]);
      // the selected advertisement is among the advertisements of the tool
      expect(r.advertisements.map((a) => `${a.endpoint}|${a.name}`)).toContain('ns:utility|alpha');
    });

    it('an asserted ID the registry lacks is an unresolved advertisement, missing the registry record', async () => {
      await open();
      const r = await inspect(`sel=${encodeURIComponent('adv:root|ghost_tool')}`);
      expect(r.resolution).toBe('unresolved-advertisement');
      expect(r.identityEvidence).toEqual({ kind: 'endpoint-asserted', toolId: 'mcp:ghost', derivation: 'canonical', registryRecord: 'missing' });
      expect(r.tool).toBeUndefined();
      expect(r.missing).toEqual(['registry-record']);
      expect(r.advertisements).toEqual([expect.objectContaining({ endpoint: 'root', name: 'ghost_tool' })]);
    });

    it('without an assertion is an unresolved advertisement carrying only what it carries, and the registry is not asked', async () => {
      await open();
      const r = await inspect(`sel=${encodeURIComponent('adv:root|Unasserted_Name')}`);
      expect(r.resolution).toBe('unresolved-advertisement');
      expect(r.identityEvidence).toEqual({ kind: 'unresolved', reason: 'no-assertion' });
      expect(r.tool).toBeUndefined();
      expect(r.fields).toEqual({});
      expect(r.missing).toEqual(['identity']);
      expect(r.advertisements).toEqual([{ endpoint: 'root', name: 'Unasserted_Name', description: 'no identity here', capturedAt: r.observations[0].capturedAt, observationState: 'complete' }]);
      expect(calls('tool.get')).toHaveLength(0);
      expect(listPaths()).toEqual(['/mcp']);
    });

    it('never finds a record by parsing the name: a name that equals a registry ID or canonical name stays unresolved', async () => {
      served['/mcp'] = listed([['mcp:alpha'], ['alpha'], ['utility.alpha']]);
      await open();
      for (const name of ['mcp:alpha', 'alpha', 'utility.alpha']) {
        const r = await inspect(`sel=${encodeURIComponent(`adv:root|${name}`)}`);
        expect([name, r.resolution]).toEqual([name, 'unresolved-advertisement']);
      }
      expect(calls('tool.get')).toHaveLength(0);
    });

    it('a name the endpoint does not advertise is not-found', async () => {
      await open();
      const r = await inspect(`sel=${encodeURIComponent('adv:ns:utility|nothing_like_this')}`);
      expect(r.resolution).toBe('not-found');
      expect(r.tool).toBeUndefined();
      expect(r.missing).toEqual([]);
      expect(r.advertisements).toEqual([]);
      expect(r.observations).toEqual([expect.objectContaining({ endpoint: 'ns:utility', state: 'complete' })]);
      expect(calls('tool.get')).toHaveLength(0);
    });

    it('an endpoint that cannot be read is not-found, and its failed observation is shown', async () => {
      served['/mcp/utility'] = 'fail';
      await open();
      const r = await inspect(`sel=${encodeURIComponent('adv:ns:utility|alpha')}`);
      expect(r.resolution).toBe('not-found');
      expect(r.observations).toEqual([expect.objectContaining({ endpoint: 'ns:utility', state: 'failed', error: expect.objectContaining({ code: 'http' }) })]);
    });
  });

  describe('which endpoints are observed', () => {
    it('the endpoints of a and b when given, and not the tool\'s namespaces', async () => {
      await open();
      const r = await inspect('sel=tool:mcp:alpha&a=root&b=ns:utility');
      expect(listPaths()).toEqual(['/mcp', '/mcp/utility']);
      expect(r.advertisements.map((a) => a.endpoint)).toEqual(['ns:utility', 'root']);
      expect(r.observations.map((o) => o.endpoint)).toEqual(['root', 'ns:utility']);
    });

    it('a alone is enough; an adv: selection also observes its own endpoint', async () => {
      await open();
      const r = await inspect(`sel=${encodeURIComponent('adv:ns:utility|alpha')}&a=root`);
      expect(listPaths()).toEqual(['/mcp', '/mcp/utility']);
      expect(r.observations.map((o) => o.endpoint).sort()).toEqual(['ns:utility', 'root']);
    });

    it('at most 8 endpoints by default, skipping namespaces that are not valid paths', async () => {
      docs['mcp:wide'] = { id: 'mcp:wide', canonicalName: 'wide', source: 'mcp', status: 'active', inputSchema: {},
        namespaces: ['Bad Name', 'a//b', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n1'] };
      await open();
      const r = await inspect('sel=tool:mcp:wide');
      expect(r.observations).toHaveLength(8);
      expect(listPaths()).toEqual(['/mcp', '/mcp/n1', '/mcp/n2', '/mcp/n3', '/mcp/n4', '/mcp/n5', '/mcp/n6', '/mcp/n7']);
    });

    it('an endpoint that fails does not fail the inspection: its observation says so', async () => {
      served['/mcp/utility'] = 'fail';
      await open();
      const r = await inspect('sel=tool:mcp:alpha');
      expect(r.resolution).toBe('registry-tool');
      expect(r.observations.find((o) => o.endpoint === 'ns:utility')).toMatchObject({ state: 'failed' });
      expect(r.advertisements.map((a) => a.endpoint)).toEqual(['ns:domain/creative', 'root']);
    });
  });

  describe('compositions', () => {
    it('AC-9: grockle shows its steps, the condition and bindings verbatim, and both calls resolved, labelled as declared', async () => {
      await open();
      const r = await inspect('sel=tool:composition:grockle');
      expect(r.resolution).toBe('registry-tool');
      expect(r.fields.composition).toBe('present');
      expect(r.missing).toEqual([]);
      const c = r.composition!;
      expect(c).toMatchObject({ name: 'grockle', version: 2, strategy: 'conditional', relationship: 'declared' });
      expect(c.returns).toEqual(GROCKLE.spec.return);
      expect(c.steps.map((s) => [s.id, s.kind])).toEqual([['retrieve_notes', 'call'], ['prepare_prompt', 'value'], ['generate_image', 'call']]);

      const [notes, prompt, image] = c.steps;
      expect(notes.call).toEqual({ ref: 'mcp:get_state', toolId: 'mcp:get_state', found: true });
      expect(notes.bindings).toEqual(GROCKLE.spec.steps[0].with);
      expect(image.call).toEqual({ ref: 'mcp:generate_image', toolId: 'mcp:generate_image', found: true });
      expect(image.bindings).toEqual(GROCKLE.spec.steps[2].with);
      const cond = (GROCKLE.spec.steps[1].if as { condition: unknown; then: unknown; else: unknown });
      expect(prompt.call).toBeUndefined();
      expect(prompt.condition).toEqual(cond.condition);
      expect(prompt.bindings).toEqual({ then: cond.then, else: cond.else });
      expect(argsOf(calls('composition.get')[0])).toEqual({ name: 'grockle' });
    });

    it('a call that is not a registry ID is found:false; a prefix is never guessed', async () => {
      compositions.grockle = {
        metadata: { name: 'grockle', version: 3 },
        spec: { steps: [
          { id: 's1', call: 'get_state' }, // bare name: the registry ID is mcp:get_state
          { id: 's2', call: 'mcp:Get_State' }, // other case
          { id: 's3', call: 'mcp:ghost' },
          { id: 's4', call: 'mcp:get_state', when: { exists: { $ref: { namespace: 'input', pointer: '/x' } } } },
        ], return: { ok: true } },
      };
      await open();
      const c = (await inspect('sel=tool:composition:grockle')).composition!;
      expect(c.steps.map((s) => s.call)).toEqual([
        { ref: 'get_state', found: false },
        { ref: 'mcp:Get_State', found: false },
        { ref: 'mcp:ghost', found: false },
        { ref: 'mcp:get_state', toolId: 'mcp:get_state', found: true },
      ]);
      expect(c.steps[3].condition).toEqual({ exists: { $ref: { namespace: 'input', pointer: '/x' } } });
    });

    it.each([
      ['an error from composition.get', () => { delete compositions.grockle; }],
      ['a definition without steps', () => { compositions.grockle = { metadata: { name: 'grockle' }, spec: {} }; }],
      ['a body that is not an object', () => { compositions.grockle = ['nope']; }],
    ])('%s: composition unavailable, the rest of the record still returned', async (_name, arrange) => {
      arrange();
      await open();
      const r = await inspect('sel=tool:composition:grockle');
      expect(r.resolution).toBe('registry-tool');
      expect(r.fields.composition).toBe('unavailable');
      expect(r.missing).toEqual(['composition-definition']);
      expect(r.composition).toBeUndefined();
      expect(r.tool).toMatchObject({ id: 'composition:grockle', canonicalName: 'grockle' });
      expect(r.fields.description).toBe('present');
    });

    it('with no registry snapshot, each call reference is looked up in the registry instead', async () => {
      await open({ available: false, error: { code: 'timeout', message: 'x' } });
      const c = (await inspect('sel=tool:composition:grockle')).composition!;
      expect(c.steps.filter((s) => s.call).map((s) => s.call)).toEqual([
        { ref: 'mcp:get_state', toolId: 'mcp:get_state', found: true },
        { ref: 'mcp:generate_image', toolId: 'mcp:generate_image', found: true },
      ]);
      expect(calls('tool.get').map((r) => argsOf(r).toolId).sort()).toEqual(['composition:grockle', 'mcp:generate_image', 'mcp:get_state']);
    });

    it('a tool that is not a composition has no composition field and no composition read', async () => {
      await open();
      const r = await inspect('sel=tool:mcp:alpha');
      expect('composition' in r.fields).toBe(false);
      expect(calls('composition.get')).toHaveLength(0);
    });
  });

  describe('the registry read', () => {
    it('the authoritative read decides found / missing, not the cached snapshot', async () => {
      await open(snapshotOf(['mcp:bare'])); // a stale snapshot: it does not list alpha, but the registry has it
      const found = await inspect(`sel=${encodeURIComponent('adv:ns:utility|alpha')}`);
      expect(found.resolution).toBe('registry-tool');
      expect(found.identityEvidence).toMatchObject({ registryRecord: 'found' });
      await harness?.close();

      await open(snapshotOf()); // the snapshot still lists alpha, but the registry itself no longer has it
      delete docs['mcp:alpha'];
      const gone = await inspect(`sel=${encodeURIComponent('adv:ns:utility|alpha')}`);
      expect(gone.resolution).toBe('unresolved-advertisement');
      expect(gone.identityEvidence).toMatchObject({ registryRecord: 'missing' });
    });

    it('a failure other than "not found" is 503 upstream_unavailable with the error code only', async () => {
      mcp.handlers.call = () => ({ status: 500, body: 'secret detail' });
      await open();
      const res = await (harness as ApiHarness).get('/api/v1/tools/inspection?sel=tool:mcp:alpha');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: { code: 'upstream_unavailable', message: expect.any(String), details: { code: 'http' } } });
      expect(JSON.stringify(res.body)).not.toContain('secret detail');
    });

    it('a tool error with other wording is not-found only when the snapshot does not list the ID; otherwise it is a 503', async () => {
      mcp.handlers.call = () => toolError('Something went wrong in the registry');
      await open(snapshotOf(['mcp:other']));
      expect((await inspect('sel=tool:mcp:alpha')).resolution).toBe('not-found');
      await harness?.close();

      await open(snapshotOf(['mcp:alpha']));
      expect((await (harness as ApiHarness).get('/api/v1/tools/inspection?sel=tool:mcp:alpha')).status).toBe(503);
    });

    it('a reply that is not a registry row is a 503', async () => {
      mcp.handlers.call = () => jsonToolResult({ nope: true });
      await open();
      expect((await (harness as ApiHarness).get('/api/v1/tools/inspection?sel=tool:mcp:alpha')).status).toBe(503);
    });
  });

  describe('access requirements', () => {
    it('are the registry\'s rbac value unchanged, and the response has no field that says whether a call would be authorized', async () => {
      await open();
      const r = await inspect('sel=tool:mcp:alpha');
      expect(r.tool?.accessRequirements).toEqual(RBAC);

      const names = new Set<string>();
      const walk = (shape: Record<string, unknown>) => Object.keys(shape).forEach((k) => names.add(k));
      walk(inspectionSchema.shape);
      walk((inspectionSchema.shape.tool.unwrap() as unknown as { shape: Record<string, unknown> }).shape);
      expect([...names].filter((n) => /authori[sz]|allowed|permit|callable|canCall|granted/i.test(n))).toEqual([]);
      // nothing the route adds to the record either (the rbac content itself is the registry's)
      const top = Object.keys(r);
      expect(top.filter((n) => /authori[sz]|allowed|permit|callable|canCall|granted/i.test(n))).toEqual([]);
    });
  });

  describe('request validation', () => {
    it.each([
      ['no sel', '', 'sel'],
      ['an empty sel', 'sel=', 'sel'],
      ['an unknown prefix', 'sel=bogus', 'sel'],
      ['tool: with no ID', 'sel=tool:%20', 'sel'],
      ['adv: with no name', 'sel=adv:root', 'sel'],
      ['adv: with an invalid endpoint', `sel=${encodeURIComponent('adv:ns:Bad Name|x')}`, 'sel'],
      ['adv: with an empty name', `sel=${encodeURIComponent('adv:root|')}`, 'sel'],
      ['an invalid a', 'sel=tool:mcp:alpha&a=ns:,,', 'a'],
      ['an invalid b', 'sel=tool:mcp:alpha&b=http://evil.example/mcp', 'b'],
    ])('%s is 400 invalid_request naming the parameter, with no upstream call', async (_name, query, field) => {
      await open();
      const res = await (harness as ApiHarness).get(`/api/v1/tools/inspection?${query}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
      expect(JSON.stringify(res.body.error.details)).toContain(`"path":"${field}"`);
      expect(registryGet).not.toHaveBeenCalled();
      expect(mcp.requests).toHaveLength(0);
    });

    it('env other than the server environment is 409 with details.environment, before any read', async () => {
      await open();
      const res = await (harness as ApiHarness).get('/api/v1/tools/inspection?sel=tool:mcp:alpha&env=prod');
      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ code: 'environment_mismatch', details: { environment: 'staging' } });
      expect(mcp.requests).toHaveLength(0);
    });

    it('is behind the permission gate', async () => {
      await open(snapshotOf(), { principal: null });
      expect((await (harness as ApiHarness).get('/api/v1/tools/inspection?sel=tool:mcp:alpha')).status).toBe(401);
      expect(mcp.requests).toHaveLength(0);
    });
  });

  it('passes the caller and refresh on, and sends the caller as admin-ui:<uid> to the registry', async () => {
    await open();
    await inspect('sel=tool:mcp:alpha');
    await inspect('sel=tool:mcp:alpha&refresh=1');
    expect(registryGet).toHaveBeenNthCalledWith(1, { uid: 'twitch:91960688' }, false);
    expect(registryGet).toHaveBeenNthCalledWith(2, { uid: 'twitch:91960688' }, true);
    expect(calls('tool.get')[0].headers['x-user-id']).toBe('admin-ui:twitch:91960688');
  });
});
