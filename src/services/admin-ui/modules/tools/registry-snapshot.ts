/**
 * The registry snapshot of a request: one `tool.list` read, cached for `ADMIN_UI_REGISTRY_TTL_MS`
 * (technical-architecture.md 4.5). It feeds the catalog, the namespace list and `registryRecord` of observations.
 *
 * A failed read is reported as `available: false` and is not cached, so the next request tries again.
 */
import type { Logger } from '../../../../common/logging';
import type { CatalogRecord } from '../../../../types/tool-workbench';
import { OrchestratorError, type OrchestratorErrorCode } from './orchestrator-client';
import { SharedCache } from './shared-cache';

export type RegistrySnapshot =
  | { available: true; snapshotAt: string; rows: CatalogRecord[]; ids: ReadonlySet<string> }
  | { available: false; error: { code: OrchestratorErrorCode; message: string } };

/** The part of the orchestrator client the snapshot uses. */
export interface ToolListCaller {
  callTool(name: string, args: Record<string, unknown>, who: { uid: string; correlationId?: string }): Promise<unknown>;
}

export interface RegistrySnapshotOptions {
  client: ToolListCaller;
  ttlMs: number;
  now?: () => number;
  logger?: Pick<Logger, 'warn'>;
}

/** Reads the rows out of a `tool.list` payload; rows without a string `id` are dropped and counted. */
export function parseToolList(payload: unknown): { rows: CatalogRecord[]; dropped: number } | null {
  const tools = (payload as { tools?: unknown } | null)?.tools;
  if (!Array.isArray(tools)) return null;
  const rows: CatalogRecord[] = [];
  let dropped = 0;
  for (const raw of tools) {
    const t = raw as Record<string, unknown> | null;
    if (t === null || typeof t !== 'object' || typeof t.id !== 'string' || t.id === '') {
      dropped++;
      continue;
    }
    rows.push({
      id: t.id,
      // Rows without a canonical name exist (the explanation read reports them); show them as empty, do not invent one.
      canonicalName: typeof t.canonicalName === 'string' ? t.canonicalName : '',
      ...(typeof t.description === 'string' && { description: t.description }),
      source: typeof t.source === 'string' ? t.source : '',
      status: typeof t.status === 'string' ? t.status : '',
      namespaces: Array.isArray(t.namespaces) ? t.namespaces.filter((n): n is string => typeof n === 'string') : [],
    });
  }
  return { rows, dropped };
}

export class RegistrySnapshotService {
  private readonly cache: SharedCache<RegistrySnapshot>;
  private readonly now: () => number;

  constructor(private readonly options: RegistrySnapshotOptions) {
    this.now = options.now ?? Date.now;
    this.cache = new SharedCache<RegistrySnapshot>({ ttlMs: options.ttlMs, isCacheable: (s) => s.available, now: this.now });
  }

  /** Never throws. `refresh` bypasses the cache and replaces its entry. */
  async get(who: { uid: string; correlationId?: string }, refresh = false): Promise<RegistrySnapshot> {
    const { value } = await this.cache.get('tool.list', () => this.load(who), refresh);
    return value;
  }

  private async load(who: { uid: string; correlationId?: string }): Promise<RegistrySnapshot> {
    try {
      const parsed = parseToolList(await this.options.client.callTool('tool.list', {}, who));
      if (parsed === null) {
        return { available: false, error: { code: 'protocol', message: 'The tool registry answered in an unexpected form' } };
      }
      if (parsed.dropped > 0) this.options.logger?.warn('admin_ui.registry_rows_dropped', { dropped: parsed.dropped });
      return { available: true, snapshotAt: new Date(this.now()).toISOString(), rows: parsed.rows, ids: new Set(parsed.rows.map((r) => r.id)) };
    } catch (err) {
      const e = err instanceof OrchestratorError ? err : null;
      this.options.logger?.warn('admin_ui.registry_unavailable', { code: e?.code ?? 'protocol', status: e?.status });
      return {
        available: false,
        error: { code: e?.code ?? 'protocol', message: e?.message ?? 'The tool registry could not be read' },
      };
    }
  }
}
