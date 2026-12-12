/**
 * Endpoint observer (Sprint 75, technical-architecture.md 4.4 and 4.5).
 *
 * Captures what an endpoint of tool-orchestrator really advertises: it reads `tools/list` page by page and
 * reports one {@link EndpointObservation}. The state says how much to trust it:
 *   complete: every page was read;  partial: a page failed after at least one was read;  failed: nothing was read.
 *
 * Identity of an advertisement comes only from the endpoint's own `_meta` assertion. A name is never parsed.
 * What is cached is the capture (names and assertions); `registryRecord` is resolved on every request, against the
 * registry snapshot that request uses, so a cached capture never carries a stale answer.
 */
import { readRegistryMeta } from '../../../../common/mcp/registry-meta';
import { endpointRequestPath, formatEndpointRef, type EndpointRef } from '../../../../common/tool-discovery/references';
import type { Advertisement, EndpointObservation } from '../../../../types/tool-workbench';
import { classifyError, OrchestratorError, type EndpointConnection, type ListedTool } from './orchestrator-client';
import { Semaphore, SharedCache } from './shared-cache';

/** Pages an endpoint may return before the capture is called broken (protects against a cursor loop). */
export const DEFAULT_MAX_PAGES = 64;
/** Captures that run at the same time (TA 4.4). */
export const DEFAULT_MAX_PARALLEL = 8;

/** The part of the orchestrator client the observer uses. */
export interface ObserverTransport {
  withEndpoint<T>(endpoint: EndpointRef, fn: (connection: EndpointConnection) => Promise<T>): Promise<T>;
  /** Timeout in effect, for error classification. */
  readonly timeoutMs: number;
}

export interface ObserverLogger {
  debug(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
}

export interface ObserverOptions {
  transport: ObserverTransport;
  /** `ADMIN_UI_OBSERVATION_TTL_MS`. */
  ttlMs: number;
  maxParallel?: number;
  maxPages?: number;
  /** Wall clock in ms since the epoch; injectable for tests. */
  now?: () => number;
  logger?: ObserverLogger;
}

export interface ObserveOptions {
  /**
   * IDs in the registry snapshot of this request, or `null` when the snapshot could not be read. With `null`
   * every asserted ID is reported `missing`, the same convention `compareObservations` uses.
   */
  registryIds: ReadonlySet<string> | null;
  /** Skip the cache and replace its entry. */
  refresh?: boolean;
}

/** One advertisement as captured: identity is still the raw assertion. */
interface RawAdvertisement {
  name: string;
  description?: string;
  assertion: ReturnType<typeof readRegistryMeta>;
}

interface Capture {
  endpoint: string;
  path: string;
  startedAt: string;
  capturedAt: string;
  durationMs: number;
  state: EndpointObservation['state'];
  pages: number;
  error?: EndpointObservation['error'];
  ads: RawAdvertisement[];
}

function toRaw(tool: ListedTool): RawAdvertisement {
  return {
    name: tool.name,
    ...(typeof tool.description === 'string' && { description: tool.description }),
    assertion: readRegistryMeta(tool._meta),
  };
}

export class EndpointObserver {
  private readonly cache: SharedCache<Capture>;
  private readonly gate: Semaphore;
  private readonly now: () => number;
  private readonly maxPages: number;

  constructor(private readonly options: ObserverOptions) {
    this.now = options.now ?? Date.now;
    this.maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
    this.gate = new Semaphore(options.maxParallel ?? DEFAULT_MAX_PARALLEL);
    this.cache = new SharedCache<Capture>({
      ttlMs: options.ttlMs,
      isCacheable: (c) => c.state === 'complete',
      now: this.now,
    });
  }

  /** Observes one endpoint. Never throws: a failure is the observation's `failed` state. */
  async observe(endpoint: EndpointRef, opts: ObserveOptions): Promise<EndpointObservation> {
    const key = formatEndpointRef(endpoint);
    const { value, fromCache } = await this.cache.get(key, () => this.gate.run(() => this.capture(endpoint)), opts.refresh === true);
    return this.resolve(value, opts.registryIds, fromCache);
  }

  /** Observes endpoints together (at most `maxParallel` captures at a time), in the order given. */
  observeMany(endpoints: EndpointRef[], opts: ObserveOptions): Promise<EndpointObservation[]> {
    return Promise.all(endpoints.map((e) => this.observe(e, opts)));
  }

  clearCache(): void {
    this.cache.clear();
  }

  private async capture(endpoint: EndpointRef): Promise<Capture> {
    const { transport } = this.options;
    const endpointRef = formatEndpointRef(endpoint);
    const startedMs = this.now();
    const startedAt = new Date(startedMs).toISOString();
    // Filled as pages arrive, so a later failure still reports what was read before it.
    const ads: RawAdvertisement[] = [];
    let pages = 0;
    // True once the first tools/list request has been sent, i.e. initialize succeeded.
    let listing = false;

    const finish = (state: Capture['state'], error?: Capture['error']): Capture => {
      const endedMs = this.now();
      return {
        endpoint: endpointRef,
        path: endpointRequestPath(endpoint),
        startedAt,
        capturedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedMs),
        state,
        pages,
        ...(error && { error }),
        ads,
      };
    };

    try {
      await transport.withEndpoint(endpoint, async (connection) => {
        let cursor: string | undefined;
        do {
          if (pages >= this.maxPages) {
            throw new OrchestratorError('protocol', `The endpoint returned more than ${this.maxPages} pages`);
          }
          listing = true;
          const page = await connection.listToolsPage(cursor);
          pages++;
          for (const tool of page.tools) ads.push(toRaw(tool));
          cursor = page.nextCursor;
        } while (cursor !== undefined);
      });
      return finish('complete');
    } catch (raw) {
      const err = classifyError(raw, false, transport.timeoutMs);
      // After a successful initialize, "method not found" means the endpoint serves no tools: complete and empty.
      if (err.methodNotFound && listing && pages === 0) return finish('complete');
      this.options.logger?.warn('admin_ui.observe_failed', { endpoint: endpointRef, code: err.code, status: err.status, pages });
      return finish(pages > 0 ? 'partial' : 'failed', { code: err.code === 'tool_error' ? 'protocol' : err.code, message: err.message });
    }
  }

  private resolve(capture: Capture, registryIds: ReadonlySet<string> | null, fromCache: boolean): EndpointObservation {
    const advertisements: Advertisement[] = capture.ads.map((ad) => ({
      endpoint: capture.endpoint,
      name: ad.name,
      ...(ad.description !== undefined && { description: ad.description }),
      identity:
        ad.assertion === 'absent'
          ? { kind: 'unresolved', reason: 'no-assertion' }
          : ad.assertion === 'malformed'
            ? { kind: 'unresolved', reason: 'malformed-assertion' }
            : {
                kind: 'endpoint-asserted',
                toolId: ad.assertion.toolId,
                derivation: ad.assertion.derivation,
                registryRecord: registryIds?.has(ad.assertion.toolId) ? 'found' : 'missing',
              },
    }));
    return {
      endpoint: capture.endpoint,
      path: capture.path,
      startedAt: capture.startedAt,
      capturedAt: capture.capturedAt,
      durationMs: capture.durationMs,
      state: capture.state,
      pages: capture.pages,
      count: advertisements.length,
      fromCache,
      ...(capture.error && { error: capture.error }),
      advertisements,
    };
  }
}
