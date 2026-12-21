/**
 * Inspection of one selection (Sprint 75, technical-architecture.md 4.7): the registry record behind a tool or an
 * advertised name, where it is advertised, and (for a composition) its declared steps.
 *
 * Selections: `tool:<registry id>` and `adv:<endpoint>|<advertised name>`. An advertised name is followed to a registry
 * record only through the endpoint's own assertion; a name is never parsed for an ID. The result never states whether a
 * call would be authorized: `accessRequirements` is what the registry records, nothing more.
 */
import { formatEndpointRef, type ConfigRef, type EndpointRef, type SelectionRef } from '../../../../common/tool-discovery/references';
import { NAMESPACE_PATTERN } from '../../../../common/mcp/namespace-endpoints';
import { toolOrigin, type NamespaceResolver, type ToolOriginFields } from '../../../../common/tool-namespaces/resolver';
import type {
  CompositionStepView,
  EndpointObservation,
  IdentityEvidence,
  Inspection,
  ObservationSummary,
} from '../../../../types/tool-workbench';
import { ApiError } from '../../http/errors';
import type { ConfigurationResolver } from './configurations';
import { distinctEndpoints } from './endpoints';
import type { EndpointObserver } from './observer';
import { OrchestratorError, toolErrorText, type OrchestratorClient } from './orchestrator-client';
import type { RegistrySnapshot, RegistrySnapshotService } from './registry-snapshot';

/** Endpoints observed when the request names no configuration: root plus the tool's namespaces, at most this many. */
export const MAX_DEFAULT_ENDPOINTS = 8;
/** Distinct call references of a composition looked up one by one when the registry snapshot is unavailable. */
const MAX_CALL_LOOKUPS = 50;

export interface InspectionDeps {
  client: Pick<OrchestratorClient, 'callTool'>;
  observer: Pick<EndpointObserver, 'observeMany'>;
  registry: Pick<RegistrySnapshotService, 'get'>;
  configurations: Pick<ConfigurationResolver, 'resolve'>;
  /** Sprint 381 (BL-015): the architecture.yaml mapping; absent when it could not be loaded. */
  namespaces?: Pick<NamespaceResolver, 'resolve'>;
}

export interface InspectRequest {
  /** The selection as given; it is echoed back. */
  selectionRaw: string;
  selection: SelectionRef;
  a?: ConfigRef;
  b?: ConfigRef;
  refresh: boolean;
  who: { uid: string };
}

type Doc = Record<string, unknown>;
type FieldStates = Inspection['fields'];

const isObject = (v: unknown): v is Doc => v !== null && typeof v === 'object' && !Array.isArray(v);
const isoOrUndefined = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
};

export class InspectionService {
  constructor(private readonly deps: InspectionDeps) {}

  async inspect(request: InspectRequest): Promise<Inspection> {
    const { selection, who, refresh } = request;
    const snapshot = await this.deps.registry.get(who, refresh);
    const registryIds = snapshot.available ? snapshot.ids : null;

    // Observations gathered for this inspection, keyed by endpoint reference; an endpoint is observed once.
    const observed = new Map<string, EndpointObservation>();
    const observe = async (endpoints: EndpointRef[]): Promise<void> => {
      const todo = endpoints.filter((e) => !observed.has(formatEndpointRef(e)));
      for (const o of await this.deps.observer.observeMany(todo, { registryIds, refresh })) observed.set(o.endpoint, o);
    };

    // 1. Which registry ID does the selection stand for?
    let toolId: string | undefined;
    let selectedIdentity: IdentityEvidence | undefined;
    let selectedAd: { endpoint: string; name: string; description?: string; capturedAt: string; state: string } | undefined;
    if (selection.kind === 'tool') {
      toolId = selection.toolId;
    } else {
      await observe([selection.endpoint]);
      const o = observed.get(formatEndpointRef(selection.endpoint));
      const ad = o?.advertisements.find((x) => x.name === selection.name);
      if (o && ad) {
        selectedIdentity = ad.identity;
        selectedAd = { endpoint: ad.endpoint, name: ad.name, ...(ad.description !== undefined && { description: ad.description }), capturedAt: o.capturedAt, state: o.state };
        toolId = ad.identity.kind === 'endpoint-asserted' ? ad.identity.toolId : undefined;
      }
    }

    // 2. The registry record (authoritative read, not the cached snapshot).
    const doc = toolId === undefined ? undefined : await this.readTool(toolId, snapshot, who);

    // 3. Where is it advertised? The configurations' endpoints when given, else root and the tool's namespaces.
    const configured = await this.configuredEndpoints(request);
    let endpoints: EndpointRef[];
    if (configured !== undefined) endpoints = configured;
    else if (doc) endpoints = defaultEndpoints(namespacesOf(doc));
    else endpoints = toolId !== undefined ? [{ kind: 'root' }] : [];
    await observe(endpoints);

    // 4. Assemble.
    const missing: Inspection['missing'] = [];
    let resolution: Inspection['resolution'];
    if (doc) {
      resolution = 'registry-tool';
    } else if (selection.kind === 'adv' && selectedAd) {
      resolution = 'unresolved-advertisement';
      missing.push(toolId === undefined ? 'identity' : 'registry-record');
    } else {
      resolution = 'not-found';
      if (selection.kind === 'tool') missing.push('registry-record');
    }

    // The authoritative read decides registryRecord, so identity and resolution cannot disagree.
    let identityEvidence: IdentityEvidence | undefined = selectedIdentity;
    if (identityEvidence?.kind === 'endpoint-asserted') {
      identityEvidence = { ...identityEvidence, registryRecord: doc ? 'found' : 'missing' };
    }

    const advertisements: Inspection['advertisements'] = [];
    for (const o of observed.values()) {
      for (const ad of o.advertisements) {
        const matches =
          toolId !== undefined
            ? ad.identity.kind === 'endpoint-asserted' && ad.identity.toolId === toolId
            : selectedAd !== undefined && ad.endpoint === selectedAd.endpoint && ad.name === selectedAd.name;
        if (matches) {
          advertisements.push({ endpoint: ad.endpoint, name: ad.name, ...(ad.description !== undefined && { description: ad.description }), capturedAt: o.capturedAt, observationState: o.state });
        }
      }
    }
    advertisements.sort((x, y) => (x.endpoint < y.endpoint ? -1 : x.endpoint > y.endpoint ? 1 : x.name < y.name ? -1 : x.name > y.name ? 1 : 0));

    const result: Inspection = {
      selection: request.selectionRaw,
      resolution,
      ...(identityEvidence && { identityEvidence }),
      fields: {},
      advertisements,
      observations: [...observed.values()].map(summary),
      missing,
    };

    if (doc) {
      result.tool = toolView(doc, this.deps.namespaces);
      Object.assign(result.fields, recordedFields(doc));
      if (doc.source === 'composition') {
        const composition = await this.readComposition(doc, snapshot, who);
        if (composition) {
          result.composition = composition;
          result.fields.composition = 'present';
        } else {
          result.fields.composition = 'unavailable';
          result.missing.push('composition-definition');
        }
      }
    }
    return result;
  }

  /** `tool.get`: the row, or undefined when the registry has no such ID. Any other failure is a 503. */
  private async readTool(toolId: string, snapshot: RegistrySnapshot, who: { uid: string }): Promise<Doc | undefined> {
    try {
      const doc = await this.deps.client.callTool('tool.get', { toolId }, who);
      if (!isObject(doc) || typeof doc.id !== 'string') {
        throw new OrchestratorError('protocol', 'The tool registry answered in an unexpected form');
      }
      return doc;
    } catch (err) {
      if (!(err instanceof OrchestratorError)) throw err;
      const text = toolErrorText(err);
      const saysNotFound = text !== undefined && /not found/i.test(text);
      // A tool error for an ID that the (recent) snapshot does not list is "no such tool" as well, whatever its wording.
      const absentFromSnapshot = text !== undefined && snapshot.available && !snapshot.ids.has(toolId);
      if (saysNotFound || absentFromSnapshot) return undefined;
      throw new ApiError('upstream_unavailable', 'The tool registry could not be read', { code: err.code });
    }
  }

  /** Endpoints of the `a` and `b` configurations, or undefined when the request names neither. */
  private async configuredEndpoints(request: InspectRequest): Promise<EndpointRef[] | undefined> {
    const refs = [request.a, request.b].filter((r): r is ConfigRef => r !== undefined);
    if (refs.length === 0) return undefined;
    return distinctEndpoints(await Promise.all(refs.map((r) => this.deps.configurations.resolve(r))));
  }

  /** The declared definition of a composition; undefined when it cannot be read. */
  private async readComposition(doc: Doc, snapshot: RegistrySnapshot, who: { uid: string }): Promise<Inspection['composition'] | undefined> {
    const name = typeof doc.canonicalName === 'string' ? doc.canonicalName : '';
    let definition: unknown;
    try {
      definition = await this.deps.client.callTool('composition.get', { name }, who);
    } catch (err) {
      if (!(err instanceof OrchestratorError)) throw err;
      return undefined;
    }
    const spec = isObject(definition) && isObject(definition.spec) ? definition.spec : undefined;
    if (!isObject(definition) || !spec || !Array.isArray(spec.steps)) return undefined;
    const metadata = isObject(definition.metadata) ? definition.metadata : {};

    const steps = spec.steps.map((s, i): Doc => (isObject(s) ? s : { id: String(i) }));
    const refs = [...new Set(steps.flatMap((s) => (typeof s.call === 'string' ? [s.call] : [])))];
    const known = await this.resolveCalls(refs, snapshot, who);

    const strategy = isObject(doc.sourceMetadata) && isObject(doc.sourceMetadata.composition) ? doc.sourceMetadata.composition.strategy : undefined;
    return {
      name: typeof metadata.name === 'string' ? metadata.name : name,
      ...(typeof metadata.version === 'number' && { version: metadata.version }),
      ...(typeof strategy === 'string' && { strategy }),
      relationship: 'declared',
      steps: steps.map((s, i) => stepView(s, i, known)),
      ...(spec.return !== undefined && { returns: spec.return }),
    };
  }

  /** Which call references are registry IDs: an exact match, never a guess from a prefix. */
  private async resolveCalls(refs: string[], snapshot: RegistrySnapshot, who: { uid: string }): Promise<Set<string>> {
    if (snapshot.available) return new Set(refs.filter((r) => snapshot.ids.has(r)));
    // Without a snapshot, ask the registry about each reference.
    const found = new Set<string>();
    await Promise.all(
      refs.slice(0, MAX_CALL_LOOKUPS).map(async (ref) => {
        try {
          const doc = await this.deps.client.callTool('tool.get', { toolId: ref }, who);
          if (isObject(doc) && doc.id === ref) found.add(ref);
        } catch {
          /* not found, or unreadable: reported as not found */
        }
      }),
    );
    return found;
  }
}

function summary(o: EndpointObservation): ObservationSummary {
  const { advertisements: _ads, ...rest } = o;
  void _ads;
  return rest;
}

/** Root, then one endpoint per valid namespace of the tool; at most {@link MAX_DEFAULT_ENDPOINTS}. */
function defaultEndpoints(namespaces: string[]): EndpointRef[] {
  const out: EndpointRef[] = [{ kind: 'root' }];
  for (const path of [...new Set(namespaces)].filter((n) => NAMESPACE_PATTERN.test(n)).sort()) {
    if (out.length >= MAX_DEFAULT_ENDPOINTS) break;
    out.push({ kind: 'namespace', path });
  }
  return out;
}

const namespacesOf = (doc: Doc): string[] => (Array.isArray(doc.namespaces) ? doc.namespaces.filter((n): n is string => typeof n === 'string') : []);

function toolView(doc: Doc, namespaces?: Pick<NamespaceResolver, 'resolve'>): NonNullable<Inspection['tool']> {
  const importedAt = isoOrUndefined(doc.importedAt);
  const lastUpdatedAt = isoOrUndefined(doc.lastUpdatedAt);
  return {
    id: doc.id as string,
    canonicalName: typeof doc.canonicalName === 'string' ? doc.canonicalName : '',
    ...(typeof doc.description === 'string' && { description: doc.description }),
    source: typeof doc.source === 'string' ? doc.source : '',
    status: typeof doc.status === 'string' ? doc.status : '',
    ...(doc.lifecycle !== undefined && { lifecycle: doc.lifecycle }),
    namespaces: namespacesOf(doc),
    ...expectedNamespacesOf(doc, namespaces),
    ...(doc.namespaceAssignment === 'manual' && { namespaceAssignment: 'manual' as const }),
    ...(doc.inputSchema !== undefined && { inputSchema: doc.inputSchema }),
    ...(doc.outputSchema !== undefined && { outputSchema: doc.outputSchema }),
    // Verbatim from the registry. `null` means the row has no value; the response never says what a caller may do.
    provenance: doc.sourceMetadata ?? null,
    accessRequirements: doc.rbac ?? null,
    ...(doc.config !== undefined && { config: doc.config }),
    ...(doc.health !== undefined && { health: doc.health }),
    ...(importedAt && { importedAt }),
    ...(lastUpdatedAt && { lastUpdatedAt }),
  };
}

/** What architecture.yaml says the row's namespaces should be (the rule tool-orchestrator's sync applies). */
function expectedNamespacesOf(
  doc: Doc,
  resolver: Pick<NamespaceResolver, 'resolve'> | undefined,
): Pick<NonNullable<Inspection['tool']>, 'expectedNamespaces' | 'expectedReason'> {
  if (!resolver) return {};
  const source = typeof doc.source === 'string' ? doc.source : '';
  const sourceMetadata = isObject(doc.sourceMetadata) ? (doc.sourceMetadata as ToolOriginFields['sourceMetadata']) : undefined;
  const r = resolver.resolve({
    originService: toolOrigin({ source, sourceMetadata }),
    canonicalName: typeof doc.canonicalName === 'string' ? doc.canonicalName : '',
    source,
  });
  return { expectedNamespaces: r.namespaces, expectedReason: r.reason };
}

/** `present` when the row has a value; `not-recorded` when it does not. (`unavailable` is for a failed read.) */
function recordedFields(doc: Doc): FieldStates {
  const has = (v: unknown): boolean => v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
  const state = (v: unknown): FieldStates[string] => (has(v) ? 'present' : 'not-recorded');
  return {
    description: state(doc.description),
    inputSchema: state(doc.inputSchema),
    outputSchema: state(doc.outputSchema),
    accessRequirements: state(doc.rbac),
    provenance: state(doc.sourceMetadata),
  };
}

/** One declared step. `ref` is the call as written; `found` is decided by the exact-match set. */
function stepView(step: Doc, index: number, known: ReadonlySet<string>): CompositionStepView {
  const id = typeof step.id === 'string' ? step.id : String(index);
  if (typeof step.call === 'string') {
    const found = known.has(step.call);
    return {
      id,
      kind: 'call',
      call: { ref: step.call, ...(found && { toolId: step.call }), found },
      ...(step.when !== undefined && { condition: step.when }),
      ...(step.with !== undefined && { bindings: step.with }),
    };
  }
  const conditional = isObject(step.if) ? step.if : undefined;
  return {
    id,
    kind: 'value',
    ...(conditional?.condition !== undefined && { condition: conditional.condition }),
    ...(conditional && { bindings: { then: conditional.then, else: conditional.else } }),
  };
}
