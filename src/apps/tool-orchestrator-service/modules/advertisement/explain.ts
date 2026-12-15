/**
 * Why a registry tool is, or is not, advertised on an endpoint (Sprint 75, technical-architecture.md 5.6).
 *
 * Read-only. Uses the same selection as the serving paths (servable status, the registry's own namespace
 * query, `planAdvertisements`), so an explanation cannot disagree with what `tools/list` returns.
 * Causes outside this list are never guessed: the workbench shows "Unknown" for them (decision D-6).
 */
import type { Explanation } from '../../../../types/tool-workbench';
import { parseEndpointRef, formatEndpointRef } from '../../../../common/tool-discovery/references';
import type { ToolRegistryDocument } from '../types';
import { planAdvertisements } from './advertisement-builder';
import { isOwnToolRow, rootPlanInputs } from '../registry/own-tool-rows';

export interface ExplainDeps {
  /** The registry row for an ID, or null. */
  getTool: (toolId: string) => Promise<ToolRegistryDocument | null>;
  /** Same rule as `tools/list`: active, degraded, or deprecated because its Bit stopped. */
  isServable: (tool: ToolRegistryDocument) => boolean;
  /** Rows root serves from (the in-memory cache), before the servable filter. */
  rootRows: () => ToolRegistryDocument[];
  /** Names of tool-orchestrator's own tools, as root registers them (Sprint 75, BL-029). */
  ownToolNames: () => string[];
  /** The registry's namespace-prefix query, the one `/mcp/<namespace>` uses. */
  queryNamespacePrefix: (paths: string[]) => Promise<ToolRegistryDocument[]>;
  /** `MCP_MAX_TOOLS_LIST` as the root path reads it. */
  rootCap: number;
  now: () => Date;
}

export type ExplainResult = { ok: true; explanation: Explanation } | { ok: false; error: string };

export async function explainAdvertisement(
  input: { toolId: string; endpoint: string },
  deps: ExplainDeps,
): Promise<ExplainResult> {
  const endpoint = parseEndpointRef(input.endpoint);
  if (!endpoint.ok) return { ok: false, error: `Invalid endpoint reference: ${endpoint.error}` };
  if (typeof input.toolId !== 'string' || input.toolId.length === 0) return { ok: false, error: 'toolId is required' };

  const base = { toolId: input.toolId, endpoint: formatEndpointRef(endpoint.value) };
  const omitted = (
    reason: NonNullable<Explanation['reason']>,
    detail?: Explanation['detail'],
  ): ExplainResult => ({
    ok: true,
    explanation: { ...base, outcome: 'omitted', reason, ...(detail && { detail }), evaluatedAt: deps.now().toISOString() },
  });

  // 1. The registry has no such row.
  const row = await deps.getTool(input.toolId);
  if (!row) return omitted('not-found');

  // 2. tools/list serves only servable tools. Root serves an own tool by its bare name whatever its row's status
  //    says (it always has), so for an own-tool row that is not a reason on root.
  const ownRowOnRoot = endpoint.value.kind === 'root' && isOwnToolRow(row);
  if (!ownRowOnRoot && !deps.isServable(row)) return omitted('status-not-servable', { status: row.status });

  // 3. Candidate list for the endpoint, exactly as the serving path builds it.
  let servable: ToolRegistryDocument[];
  let ownTools: Array<{ name: string; toolId?: string }> = [];
  if (endpoint.value.kind === 'root') {
    const cached = deps.rootRows();
    // Root serves from the in-memory cache; a row the cache does not hold is not served by root.
    if (!cached.some((t) => t.id === row.id)) return omitted('not-found');
    // The same inputs `getMcpServer()` plans from: registry tools without the own-tool rows, and the own tools.
    ({ registryTools: servable, ownTools } = rootPlanInputs(cached, deps.ownToolNames(), deps.isServable));
  } else {
    servable = (await deps.queryNamespacePrefix([endpoint.value.path])).filter(deps.isServable);
    if (!servable.some((t) => t.id === row.id)) return omitted('not-in-namespace', { namespaces: row.namespaces ?? [] });
  }

  // 4. The plan for the endpoint says whether, and under what name, the tool is advertised.
  const plan = planAdvertisements({
    scope: endpoint.value.kind === 'root' ? { kind: 'root', cap: deps.rootCap } : { kind: 'namespace', paths: [endpoint.value.path] },
    registryTools: servable,
    ownTools,
  });
  const advertised = plan.advertised.find((a) => a.toolId === row.id);
  if (advertised) {
    return {
      ok: true,
      explanation: {
        ...base,
        outcome: 'advertised',
        advertisedName: advertised.name,
        derivation: advertised.derivation,
        evaluatedAt: deps.now().toISOString(),
      },
    };
  }
  const omission = plan.omitted.find((o) => o.toolId === row.id);
  if (!omission) return { ok: false, error: `Internal error: tool ${row.id} is neither advertised nor omitted by the plan` };
  return omitted(omission.reason, omission.reason === 'over-cap' ? { cap: deps.rootCap, servable: servable.length } : undefined);
}
