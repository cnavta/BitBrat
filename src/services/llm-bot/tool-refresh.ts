/**
 * llm-bot: refresh the tool list on tool lifecycle events v2 (Sprint 72, BL-013; D14, D18).
 *
 * When tool.lifecycle.events.enabled is on, llm-bot subscribes to internal.tool.{registered,updated,
 * removed}.v2 (InternalEventV2, acked in finally) and asks its MCP client to re-list the tool provider's
 * tools, debounced (ToolListRefresher). A shared queue means one llm-bot instance handles each event.
 */

import {
  INTERNAL_TOOL_REGISTERED_V2,
  INTERNAL_TOOL_REMOVED_V2,
  INTERNAL_TOOL_UPDATED_V2,
  isToolLifecycleEventV2,
} from '../../types/events';
import { ToolListRefresher, TOOL_REFRESH_DEBOUNCE_MS } from '../../common/mcp/tool-list-refresher';

export const TOOL_REFRESH_TOPICS = [INTERNAL_TOOL_REGISTERED_V2, INTERNAL_TOOL_UPDATED_V2, INTERNAL_TOOL_REMOVED_V2] as const;
export const TOOL_REFRESH_QUEUE = 'llm-bot.tool-refresh';

export interface ToolRefreshWiringDeps {
  enabled: boolean;
  onMessage: (
    cfg: { destination: string; queue: string; ack: 'explicit' },
    handler: (event: unknown, attrs: unknown, ctx: { ack: () => Promise<void> | void }) => Promise<void>,
  ) => Promise<unknown>;
  refresh: () => Promise<{ ok: boolean; error?: string; [key: string]: unknown }>;
  logger: { info: (m: string, c?: Record<string, unknown>) => void; warn: (m: string, c?: Record<string, unknown>) => void; debug: (m: string, c?: Record<string, unknown>) => void };
  debounceMs?: number;
}

/** Subscribes when enabled; returns the refresher (to stop on shutdown) or undefined. */
export async function wireToolListRefresh(deps: ToolRefreshWiringDeps): Promise<ToolListRefresher | undefined> {
  if (!deps.enabled) {
    deps.logger.info('llm_bot.tool_refresh.disabled', {});
    return undefined;
  }
  const refresher = new ToolListRefresher({ refresh: deps.refresh, logger: deps.logger, debounceMs: deps.debounceMs ?? TOOL_REFRESH_DEBOUNCE_MS });
  for (const topic of TOOL_REFRESH_TOPICS) {
    await deps.onMessage({ destination: topic, queue: TOOL_REFRESH_QUEUE, ack: 'explicit' }, async (event, _attrs, ctx) => {
      try {
        if (isToolLifecycleEventV2(event)) {
          refresher.notify({ topic, toolId: event.payload.toolId, trigger: event.payload.trigger });
        } else {
          deps.logger.debug('llm_bot.tool_refresh.invalid_event_ignored', { topic });
        }
      } catch (err) {
        deps.logger.warn('llm_bot.tool_refresh.handler_failed', { topic, error: err instanceof Error ? err.message : String(err) });
      } finally {
        await ctx.ack();
      }
    });
  }
  deps.logger.info('llm_bot.tool_refresh.subscribed', { topics: [...TOOL_REFRESH_TOPICS], debounceMs: deps.debounceMs ?? TOOL_REFRESH_DEBOUNCE_MS });
  return refresher;
}
