/**
 * HeartbeatMonitor (Sprint 71, BL-007)
 *
 * Detects Bits that died without publishing `stopped` (crash, SIGKILL, network partition) and has the
 * BitLifecycleCoordinator mark them, and their active tools, `degraded`.
 *
 * Design (planning/sprint-71-ygjyxw/execution-plan.md D4):
 * - Runs every HEARTBEAT_CHECK_INTERVAL_MS (default 60 s) when tool.heartbeat.monitor.enabled AND
 *   tool.lifecycle.discovery.enabled are on.
 * - Candidates: bit_registry docs with status=active that advertise heartbeatIntervalMs (pre-Sprint-71
 *   Bits never are). A Bit is stale when now - (lastHeartbeatAt ?? startedAt) exceeds
 *   max(BIT_HEARTBEAT_TIMEOUT_MS, 3 × heartbeatIntervalMs).
 * - Startup grace: a Bit is not evaluated until the monitor has run for that Bit's full timeout, so an
 *   orchestrator that was itself down (heartbeats unprocessed) does not mass-degrade every Bit.
 * - Runs never overlap; the timer is unref'd and cleared by stop().
 * - The degradation itself happens in BitLifecycleCoordinator.degradeIfSilent, inside runExclusive,
 *   which re-checks the Bit so a concurrent heartbeat always wins.
 */

import type { IDocumentStore } from '../../../../common/persistence/interfaces';
import { effectiveHeartbeatTimeoutMs } from '../../../../common/tool-lifecycle-config';
import {
  BIT_REGISTRY_COLLECTION,
  type BitLifecycleCoordinator,
  type BitRegistryDocument,
  type DegradeOutcome,
} from './bit-lifecycle-coordinator';

interface Logger {
  info: (msg: string, ctx?: Record<string, unknown>) => void;
  warn: (msg: string, ctx?: Record<string, unknown>) => void;
  debug: (msg: string, ctx?: Record<string, unknown>) => void;
  error: (msg: string, ctx?: Record<string, unknown>) => void;
}

export interface HeartbeatMonitorDeps {
  store: IDocumentStore;
  coordinator: Pick<BitLifecycleCoordinator, 'degradeIfSilent'>;
  logger: Logger;
  /** BIT_HEARTBEAT_TIMEOUT_MS (minimum timeout; per-Bit timeout is max(this, 3 × interval)). */
  baseTimeoutMs: number;
  /** HEARTBEAT_CHECK_INTERVAL_MS. */
  checkIntervalMs: number;
  now?: () => Date;
}

export interface HeartbeatCheckResult {
  /** 'overlap' when a previous check was still running; 'not-started' before start(). */
  skipped?: 'overlap' | 'not-started';
  candidates: number;
  inGrace: number;
  stale: string[];
  degraded: string[];
  outcomes: Record<string, DegradeOutcome>;
}

export class HeartbeatMonitor {
  private readonly now: () => Date;
  private timer?: NodeJS.Timeout;
  private startedAtMs?: number;
  private running = false;

  constructor(private readonly deps: HeartbeatMonitorDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** Start periodic checks (idempotent). The startup grace is measured from this call. */
  start(): void {
    if (this.timer) return;
    this.startedAtMs = this.now().getTime();
    this.timer = setInterval(() => { void this.check(); }, this.deps.checkIntervalMs);
    this.timer.unref?.();
    this.deps.logger.info('heartbeat_monitor.started', {
      checkIntervalMs: this.deps.checkIntervalMs,
      baseTimeoutMs: this.deps.baseTimeoutMs,
    });
  }

  /** Stop periodic checks (idempotent). An in-flight check finishes on its own. */
  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.deps.logger.info('heartbeat_monitor.stopped');
  }

  isRunning(): boolean {
    return !!this.timer;
  }

  /** One evaluation pass. Public for tests and for an on-demand check; never throws. */
  async check(): Promise<HeartbeatCheckResult> {
    const result: HeartbeatCheckResult = { candidates: 0, inGrace: 0, stale: [], degraded: [], outcomes: {} };
    if (this.startedAtMs === undefined) return { ...result, skipped: 'not-started' };
    if (this.running) {
      this.deps.logger.debug('heartbeat_monitor.check_skipped', { why: 'previous check still running' });
      return { ...result, skipped: 'overlap' };
    }
    this.running = true;
    try {
      const nowMs = this.now().getTime();
      const sinceStartMs = nowMs - this.startedAtMs;
      const docs = await this.deps.store.query<BitRegistryDocument & { id: string }>(BIT_REGISTRY_COLLECTION, {
        filters: [{ field: 'status', operator: '==', value: 'active' }],
      });

      for (const doc of docs) {
        const interval = doc.heartbeatIntervalMs;
        if (!(typeof interval === 'number' && interval > 0)) continue; // not heartbeat-capable
        result.candidates++;
        const timeoutMs = effectiveHeartbeatTimeoutMs(this.deps.baseTimeoutMs, interval);
        if (sinceStartMs <= timeoutMs) {
          result.inGrace++;
          continue;
        }
        const lastSeenMs = Date.parse(doc.lastHeartbeatAt ?? doc.startedAt);
        if (!(nowMs - lastSeenMs > timeoutMs)) continue;

        const bitName = doc.bitName ?? doc.id;
        result.stale.push(bitName);
        try {
          const outcome = await this.deps.coordinator.degradeIfSilent(bitName, {
            instanceId: doc.instanceId,
            baseTimeoutMs: this.deps.baseTimeoutMs,
          });
          result.outcomes[bitName] = outcome;
          if (outcome === 'degraded') result.degraded.push(bitName);
        } catch (err) {
          // One Bit's failure must not stop the others from being evaluated.
          this.deps.logger.error('heartbeat_monitor.degrade_failed', {
            bitName,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      this.deps.logger.debug('heartbeat_monitor.check_complete', {
        candidates: result.candidates,
        inGrace: result.inGrace,
        stale: result.stale,
        degraded: result.degraded,
        durationMs: this.now().getTime() - nowMs,
      });
      return result;
    } catch (err) {
      this.deps.logger.error('heartbeat_monitor.check_failed', { error: err instanceof Error ? err.message : String(err) });
      return result;
    } finally {
      this.running = false;
    }
  }
}
