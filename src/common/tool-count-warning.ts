/**
 * Sprint 74 (BL-012, execution-plan D8): warnings for large tool lists. Warn only: nothing here
 * drops, caps or reorders tools.
 *
 * Why: a model's tool choice gets worse and its requests get larger as the tool list grows, and
 * namespace endpoints (/mcp/<namespace>) have no cap. Nothing told an operator that a list had
 * grown past a sensible size.
 */
import { createHash } from 'crypto';
import type { NumericSettingSpec } from './tool-lifecycle-config';

/**
 * llm-bot: warn when more tools than this are offered to the model in one request. `0` disables.
 * Optional env var with a code default, never listed under architecture.yaml `env:`.
 */
export const LLM_TOOL_COUNT_WARN: NumericSettingSpec = {
  name: 'LLM_TOOL_COUNT_WARN', defaultValue: 100, min: 1, allowZero: true,
};

/**
 * tool-orchestrator: warn when one /mcp/<namespace> endpoint serves more tools than this.
 * `0` disables. Optional env var with a code default, never listed under architecture.yaml `env:`.
 */
export const MCP_NAMESPACE_TOOL_COUNT_WARN: NumericSettingSpec = {
  name: 'MCP_NAMESPACE_TOOL_COUNT_WARN', defaultValue: 100, min: 1, allowZero: true,
};

/**
 * Shortest time between two warnings for the same namespace endpoint. Fixed: the endpoint builds
 * its tool list on every request, so without it a busy endpoint would warn on every request.
 */
export const MCP_NAMESPACE_TOOL_COUNT_WARN_INTERVAL_MS = 600_000;

/**
 * Says "warn" once for each distinct tool list above the threshold.
 *
 * llm-bot offers a list per request, and the list depends on the user (roles, scope). So "the
 * list changed" is judged per distinct list, not against the previous request: two users with
 * different lists do not make it warn on every request.
 */
export class ToolListWarner {
  private readonly reported = new Set<string>();

  /**
   * @param threshold warn above this count; `0` never warns
   * @param remembered how many distinct lists are remembered; when full, the memory starts again
   *   (at worst one repeated warning per list), so it cannot grow without bound
   */
  constructor(public readonly threshold: number, private readonly remembered = 64) {}

  /** True when this list is above the threshold and has not been reported yet. */
  shouldWarn(toolNames: readonly string[]): boolean {
    if (this.threshold <= 0 || toolNames.length <= this.threshold) return false;
    // Order does not make a different list; the copy leaves the caller's array as it is.
    const signature = createHash('sha1').update([...toolNames].sort().join('\n')).digest('hex');
    if (this.reported.has(signature)) return false;
    if (this.reported.size >= this.remembered) this.reported.clear();
    this.reported.add(signature);
    return true;
  }
}

/** Says "warn" at most once per key per interval, for counts above the threshold. */
export class IntervalWarner {
  private readonly lastWarnedAt = new Map<string, number>();

  /**
   * @param threshold warn above this count; `0` never warns
   * @param intervalMs shortest time between two warnings for one key
   * @param now clock, replaceable in tests
   * @param maxKeys how many keys are remembered; the oldest is forgotten first
   */
  constructor(
    public readonly threshold: number,
    public readonly intervalMs: number = MCP_NAMESPACE_TOOL_COUNT_WARN_INTERVAL_MS,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 256,
  ) {}

  /** True when the count is above the threshold and the key was not reported within the interval. */
  shouldWarn(key: string, count: number): boolean {
    if (this.threshold <= 0 || count <= this.threshold) return false;
    const at = this.now();
    const last = this.lastWarnedAt.get(key);
    if (last !== undefined && at - last < this.intervalMs) return false;
    this.lastWarnedAt.delete(key); // re-insert, so the map stays ordered by last warning
    if (this.lastWarnedAt.size >= this.maxKeys) {
      this.lastWarnedAt.delete(this.lastWarnedAt.keys().next().value as string);
    }
    this.lastWarnedAt.set(key, at);
    return true;
  }
}
