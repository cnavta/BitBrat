/**
 * Debounced tool-list refresh for MCP clients (Sprint 72, BL-013; decision D14).
 *
 * llm-bot lists tool-orchestrator's tools when it connects; tools imported or removed later used to
 * reach it only after a restart (Sprint 70 FOLLOW-010). Tool lifecycle events v2 now trigger a re-list:
 * - at most one refresh per debounce window (default 5 s): a burst of events (one per tool of an import)
 *   produces one re-list;
 * - an event that arrives while a refresh runs schedules one more after it;
 * - a failed refresh keeps the previous tool list (logged at warn); requests in flight are not affected
 *   because the registry is only updated after a successful listing.
 */

export const TOOL_REFRESH_DEBOUNCE_MS = 5_000;

interface Logger {
  info: (msg: string, ctx?: Record<string, unknown>) => void;
  warn: (msg: string, ctx?: Record<string, unknown>) => void;
  debug: (msg: string, ctx?: Record<string, unknown>) => void;
}

export interface ToolListRefresherDeps {
  refresh: () => Promise<{ ok: boolean; error?: string; [key: string]: unknown }>;
  logger: Logger;
  debounceMs?: number;
}

export class ToolListRefresher {
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private again = false;
  private stopped = false;

  constructor(private readonly deps: ToolListRefresherDeps) {}

  /** Records that the tool list changed; schedules one refresh for the current window. */
  notify(reason: Record<string, unknown> = {}): void {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    if (this.timer) return;
    this.deps.logger.debug('tool_refresh.scheduled', { ...reason, debounceMs: this.deps.debounceMs ?? TOOL_REFRESH_DEBOUNCE_MS });
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.run();
    }, this.deps.debounceMs ?? TOOL_REFRESH_DEBOUNCE_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async run(): Promise<void> {
    this.running = true;
    try {
      const result = await this.deps.refresh();
      if (result.ok) this.deps.logger.info('tool_refresh.completed', { ...result });
      else this.deps.logger.warn('tool_refresh.failed_kept_previous', { error: result.error });
    } catch (err) {
      this.deps.logger.warn('tool_refresh.failed_kept_previous', { error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.notify({ reason: 'changed during refresh' });
      }
    }
  }
}
