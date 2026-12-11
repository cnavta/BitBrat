/**
 * Pure comparison of two discovery configurations (Sprint 75, technical-architecture.md section 4.6).
 *
 * Input is what was observed (real `tools/list` captures with their completion state) and a registry
 * snapshot; output is one row per identity. No I/O, no clock, no logging, so the web application, the
 * agent tools and the tests all rely on one implementation.
 *
 * Rules the function guarantees:
 *  - identity comes only from an endpoint's own assertion; a name without one is its own row and is
 *    never merged with a registry row or another spelling;
 *  - "absent" is reported only when every capture of the side completed; otherwise "unknown";
 *  - the result carries no cause of any difference.
 */
import type {
  Advertisement,
  Comparison,
  ComparisonRow,
  ComparisonSummary,
  EndpointObservation,
  ObservationSummary,
  ResolvedConfiguration,
  SidePresence,
} from '../../types/tool-workbench';

export interface CompareSideInput {
  configuration: ResolvedConfiguration;
  observations: EndpointObservation[];
}

/** What the comparison needs to know about a registry row. */
export interface RegistrySummaryRow {
  id: string;
  canonicalName: string;
  source: string;
  status: string;
  namespaces: string[];
}

export interface CompareInput {
  environment: string;
  generatedAt: string;
  a: CompareSideInput;
  b: CompareSideInput;
  registry: { available: boolean; snapshotAt?: string; rows: RegistrySummaryRow[] };
}

type AdvertisementRef = { endpoint: string; name: string };

function rowKey(ad: Advertisement): string {
  return ad.identity.kind === 'endpoint-asserted' ? `tool:${ad.identity.toolId}` : `name:${ad.name}`;
}

const byEndpointThenName = (x: AdvertisementRef, y: AdvertisementRef): number =>
  x.endpoint < y.endpoint ? -1 : x.endpoint > y.endpoint ? 1 : x.name < y.name ? -1 : x.name > y.name ? 1 : 0;

/** True when every endpoint of the side has a `complete` observation. A side with no endpoint is complete. */
function sideIsComplete(side: CompareSideInput): boolean {
  const states = new Map<string, EndpointObservation['state']>();
  for (const o of side.observations) states.set(o.endpoint, o.state);
  const endpoints = new Set<string>([...side.configuration.endpoints, ...states.keys()]);
  for (const e of endpoints) if (states.get(e) !== 'complete') return false;
  return true;
}

function collect(side: CompareSideInput): Map<string, AdvertisementRef[]> {
  const out = new Map<string, AdvertisementRef[]>();
  for (const o of side.observations) {
    for (const ad of o.advertisements) {
      const key = rowKey(ad);
      const list = out.get(key) ?? [];
      if (!list.some((x) => x.endpoint === ad.endpoint && x.name === ad.name)) list.push({ endpoint: ad.endpoint, name: ad.name });
      out.set(key, list);
    }
  }
  for (const list of out.values()) list.sort(byEndpointThenName);
  return out;
}

function presence(list: AdvertisementRef[] | undefined, side: CompareSideInput, complete: boolean): SidePresence {
  if (side.configuration.unavailable) return { state: 'unknown', advertisements: list ?? [] };
  if (list && list.length > 0) return { state: 'advertised', advertisements: list };
  return { state: complete ? 'absent' : 'unknown', advertisements: [] };
}

function sameNames(x: AdvertisementRef[], y: AdvertisementRef[]): boolean {
  const nx = new Set(x.map((v) => v.name));
  const ny = new Set(y.map((v) => v.name));
  if (nx.size !== ny.size) return false;
  for (const n of nx) if (!ny.has(n)) return false;
  return true;
}

function difference(a: SidePresence, b: SidePresence): ComparisonRow['difference'] {
  if (a.state === 'advertised' && b.state === 'advertised') return sameNames(a.advertisements, b.advertisements) ? 'same' : 'spelling';
  if (a.state === 'advertised' && b.state === 'absent') return 'only-a';
  if (a.state === 'absent' && b.state === 'advertised') return 'only-b';
  return 'indeterminate';
}

export function compareObservations(input: CompareInput): Comparison {
  const registryById = new Map(input.registry.rows.map((r) => [r.id, r]));
  const adsA = collect(input.a);
  const adsB = collect(input.b);
  const completeA = sideIsComplete(input.a);
  const completeB = sideIsComplete(input.b);

  const keys = new Set<string>([...adsA.keys(), ...adsB.keys()]);
  const rows: { row: ComparisonRow; display: string }[] = [];

  for (const key of keys) {
    const a = presence(adsA.get(key), input.a, completeA);
    const b = presence(adsB.get(key), input.b, completeB);
    const firstName = [...a.advertisements, ...b.advertisements].map((x) => x.name).sort()[0] ?? key;

    let identity: ComparisonRow['identity'];
    let display: string;
    if (key.startsWith('tool:')) {
      const toolId = key.slice('tool:'.length);
      const rec = input.registry.available ? registryById.get(toolId) : undefined;
      identity = rec
        ? { kind: 'registry', toolId, registryRecord: 'found', canonicalName: rec.canonicalName, source: rec.source, status: rec.status, namespaces: [...rec.namespaces] }
        : { kind: 'registry', toolId, registryRecord: 'missing' };
      display = rec ? rec.canonicalName : firstName;
    } else {
      const name = key.slice('name:'.length);
      identity = { kind: 'unresolved', name };
      display = name;
    }
    rows.push({ row: { key, identity, a, b, difference: difference(a, b) }, display });
  }

  rows.sort((x, y) => (x.display < y.display ? -1 : x.display > y.display ? 1 : x.row.key < y.row.key ? -1 : x.row.key > y.row.key ? 1 : 0));

  const summary: ComparisonSummary = { same: 0, spelling: 0, onlyA: 0, onlyB: 0, indeterminate: 0, unresolved: 0 };
  for (const { row } of rows) {
    if (row.difference === 'same') summary.same++;
    else if (row.difference === 'spelling') summary.spelling++;
    else if (row.difference === 'only-a') summary.onlyA++;
    else if (row.difference === 'only-b') summary.onlyB++;
    else summary.indeterminate++;
    if (row.identity.kind === 'unresolved') summary.unresolved++;
  }

  const strip = (o: EndpointObservation): ObservationSummary => {
    const { advertisements: _ads, ...rest } = o;
    void _ads;
    return rest;
  };
  return {
    environment: input.environment,
    generatedAt: input.generatedAt,
    sides: {
      a: { configuration: input.a.configuration, observations: input.a.observations.map(strip) },
      b: { configuration: input.b.configuration, observations: input.b.observations.map(strip) },
    },
    rows: rows.map((r) => r.row),
    summary,
    registry: { available: input.registry.available, ...(input.registry.snapshotAt !== undefined && { snapshotAt: input.registry.snapshotAt }) },
  };
}
