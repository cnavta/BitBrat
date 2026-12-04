/**
 * Liveness probe for imported external MCP servers (Sprint 72, BL-009, D10).
 *
 * External servers send no heartbeats, so tool-orchestrator asks: every EXTERNAL_MCP_PROBE_INTERVAL_MS
 * (0 disables) each active external server gets an MCP `ping` (5 s timeout). When the ping fails, the
 * client is reconnected once (which re-runs the D3 address check) and pinged again.
 * - After EXTERNAL_MCP_PROBE_FAILURES consecutive failed probes, the server's ACTIVE tools become
 *   `degraded` with lifecycle.degradedBy 'external.unreachable' (complete lifecycle object), reported as
 *   one transition batch (tool.updated.v2 per tool, gateway cache invalidated).
 * - The first successful probe restores EXACTLY the tools degraded by 'external.unreachable'.
 * Deprecated, disabled and Bit tools never change. Degraded tools stay served and execute with a
 * warning (Sprint 71 status gate). Runs never overlap; the timer is stopped by stop().
 * Probes are HTTP calls to the external server, not bus messages.
 */

import type { ToolRegistryDocument, ToolStatus } from '../types';
import type { ToolTransitionBatch } from '../lifecycle/bit-lifecycle-coordinator';
import type { ExternalServerRecord } from './mcp-import-handler';
import {
  DEGRADED_BY_EXTERNAL_UNREACHABLE,
  canTransition,
  lifecycleForDegradation,
  lifecycleForRecovery,
} from '../lifecycle/tool-status-policy';

interface Logger {
  info: (msg: string, ctx?: Record<string, unknown>) => void;
  warn: (msg: string, ctx?: Record<string, unknown>) => void;
  debug: (msg: string, ctx?: Record<string, unknown>) => void;
  error: (msg: string, ctx?: Record<string, unknown>) => void;
}

export const EXTERNAL_PROBE_PING_TIMEOUT_MS = 5_000;

export interface ExternalServerProbeDeps {
  intervalMs: number;
  failureThreshold: number;
  pingTimeoutMs?: number;
  logger: Logger;
  now?: () => Date;
  /** Active external server records (kind 'external', status not 'inactive'). */
  listServers: () => Promise<ExternalServerRecord[]>;
  /** MCP ping on the live client; rejects when there is no client or no answer. */
  ping: (serverName: string, timeoutMs: number) => Promise<void>;
  /** Reconnects the server (D3 check runs inside connectServer); resolves true when a client is connected. */
  reconnect: (record: ExternalServerRecord) => Promise<boolean>;
  /** The server's external rows. */
  listRows: (serverName: string) => Promise<ToolRegistryDocument[]>;
  /** Writes status + complete lifecycle for one row. */
  updateRow: (id: string, updates: Pick<ToolRegistryDocument, 'status' | 'lifecycle'>) => Promise<void>;
  /** After the writes: publish tool.updated.v2 per tool and invalidate the gateway cache. */
  onTransitions: (batch: ToolTransitionBatch) => Promise<void>;
}

export interface ProbeServerState {
  failures: number;
  degraded: boolean;
}

export class ExternalServerProbe {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private readonly state = new Map<string, ProbeServerState>();
  private readonly now: () => Date;

  constructor(private readonly deps: ExternalServerProbeDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** Starts the periodic probe. Returns false when disabled (interval 0). */
  start(): boolean {
    if (this.deps.intervalMs <= 0) {
      this.deps.logger.info('external_probe.disabled', { intervalMs: this.deps.intervalMs });
      return false;
    }
    if (this.timer) return true;
    this.timer = setInterval(() => { void this.runOnce(); }, this.deps.intervalMs);
    this.timer.unref?.();
    this.deps.logger.info('external_probe.started', { intervalMs: this.deps.intervalMs, failureThreshold: this.deps.failureThreshold });
    return true;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  isRunning(): boolean {
    return !!this.timer;
  }

  getState(serverName: string): ProbeServerState | undefined {
    const s = this.state.get(serverName);
    return s ? { ...s } : undefined;
  }

  /** One probe round over every active external server. Skipped while the previous round runs. */
  async runOnce(): Promise<'ran' | 'skipped'> {
    if (this.running) {
      this.deps.logger.debug('external_probe.round_skipped_overlap', {});
      return 'skipped';
    }
    this.running = true;
    try {
      let servers: ExternalServerRecord[] = [];
      try {
        servers = await this.deps.listServers();
      } catch (err) {
        this.deps.logger.warn('external_probe.list_failed', { error: err instanceof Error ? err.message : String(err) });
        return 'ran';
      }
      const names = new Set(servers.map((s) => s.name));
      for (const name of [...this.state.keys()]) if (!names.has(name)) this.state.delete(name); // removed servers
      for (const record of servers) {
        try {
          await this.probeServer(record);
        } catch (err) {
          this.deps.logger.error('external_probe.server_failed', { server: record.name, error: err instanceof Error ? err.message : String(err) });
        }
      }
      return 'ran';
    } finally {
      this.running = false;
    }
  }

  private async probeServer(record: ExternalServerRecord): Promise<void> {
    const name = record.name;
    const state = this.state.get(name) ?? { failures: 0, degraded: false };
    this.state.set(name, state);
    const reachable = await this.reachable(record);

    if (reachable) {
      if (state.failures > 0) this.deps.logger.info('external_probe.reachable_again', { server: name, failures: state.failures });
      state.failures = 0;
      // Recover even after a restart (state lost): the rows' markers are the source of truth.
      await this.recover(name);
      state.degraded = false;
      return;
    }

    state.failures++;
    this.deps.logger.warn('external_probe.unreachable', { server: name, failures: state.failures, threshold: this.deps.failureThreshold });
    if (state.failures >= this.deps.failureThreshold && !state.degraded) {
      await this.degrade(name, state.failures);
      state.degraded = true;
    }
  }

  private async reachable(record: ExternalServerRecord): Promise<boolean> {
    const timeout = this.deps.pingTimeoutMs ?? EXTERNAL_PROBE_PING_TIMEOUT_MS;
    try {
      await this.deps.ping(record.name, timeout);
      return true;
    } catch {
      // The client may be gone or bound to a dead session: reconnect once (D3 check included), then ping.
    }
    try {
      if (!(await this.deps.reconnect(record))) return false;
      await this.deps.ping(record.name, timeout);
      return true;
    } catch {
      return false;
    }
  }

  private async degrade(serverName: string, failures: number): Promise<void> {
    const at = this.now().toISOString();
    const reason = `External MCP server '${serverName}' did not answer ${failures} consecutive liveness probes`;
    const rows = (await this.deps.listRows(serverName)).filter((r) => canTransition(r, 'degraded', 'external.unreachable'));
    await this.transition(serverName, rows, 'degraded', 'external.unreachable', at, reason, (r) =>
      lifecycleForDegradation(r.lifecycle, { at, reason, by: DEGRADED_BY_EXTERNAL_UNREACHABLE }));
  }

  private async recover(serverName: string): Promise<void> {
    const at = this.now().toISOString();
    const rows = (await this.deps.listRows(serverName)).filter((r) => canTransition(r, 'active', 'external.recovered'));
    if (rows.length === 0) return;
    await this.transition(serverName, rows, 'active', 'external.recovered', at, `External MCP server '${serverName}' answers again`, (r) =>
      lifecycleForRecovery(r.lifecycle, { at }));
  }

  private async transition(
    serverName: string,
    rows: ToolRegistryDocument[],
    to: ToolStatus,
    trigger: 'external.unreachable' | 'external.recovered',
    at: string,
    reason: string,
    lifecycle: (row: ToolRegistryDocument) => ToolRegistryDocument['lifecycle'],
  ): Promise<void> {
    if (rows.length === 0) return;
    const written: Array<{ id: string; from: ToolStatus; origin: string }> = [];
    for (const row of rows) {
      try {
        await this.deps.updateRow(row.id, { status: to, lifecycle: lifecycle(row) });
        written.push({ id: row.id, from: row.status, origin: serverName });
      } catch (err) {
        this.deps.logger.error('external_probe.write_failed', { server: serverName, toolId: row.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (written.length === 0) return;
    this.deps.logger.info(trigger === 'external.unreachable' ? 'external_probe.degraded' : 'external_probe.recovered', {
      server: serverName, tools: written.length,
    });
    try {
      await this.deps.onTransitions({
        bitName: serverName,
        instanceId: 'external',
        trigger,
        correlationId: `${trigger}-${serverName}-${Date.parse(at)}`,
        to,
        reason,
        at,
        tools: written,
      });
    } catch (err) {
      this.deps.logger.warn('external_probe.transition_observer_failed', { server: serverName, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
