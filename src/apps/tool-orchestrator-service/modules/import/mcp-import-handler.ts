/**
 * External MCP import handler (Sprint 72, BL-007; decisions D1, D8, D16, D17).
 *
 * tool-orchestrator receives `mcp.import.requested.v1` on the routing-slip step topic
 * internal.mcp.import.requested.v1 (event-router rule mcp-import-request, D19). Order:
 *   envelope + payload guard (INVALID_REQUEST)
 *   -> expiry on ingress.ingressAt (EXPIRED, D17)
 *   -> authorization on ingress.principal: authenticated, not injected, has mcp:import (FORBIDDEN, D16)
 *   -> dedupe on correlationId (a redelivery is not processed twice)
 *   -> per-server serialization
 *   -> import policy (D2-D7) -> one-shot connect + lenient discovery bounded by MCP_IMPORT_TIMEOUT_MS
 *   -> per-tool validation and caps (D6) -> rows (D5) -> service_registry record -> live connection.
 * Every request gets exactly one outcome event (mcp.import.completed.v1 or .failed.v1): same
 * correlationId, ingress, identity and egress, an `mcp.import.result` annotation and the D1 payload.
 * It is published as a notification (fail-open) and returned to the requester with next() (step OK).
 *
 * Re-import (D9, BL-008): an existing external server is refreshed: changed rows are updated, rows the
 * server no longer offers or the new filter excludes are deleted (tool.removed.v2 via the registry's
 * removal observer). action 'remove' deletes all of the server's rows, disconnects it and marks the
 * record inactive with removedAt; a non-external record fails with NOT_EXTERNAL, an unknown name with
 * NOT_FOUND. Rows of other origins (Bits) are never touched.
 *
 * Failure guarantees: FORBIDDEN and EXPIRED write nothing; any failure leaves no new active tool and the
 * record absent (new server) or unchanged (existing server); a failed first connect leaves no reconnect
 * timer. Logs carry correlationId, serverName and requestedBy, never secret values.
 */

import { randomUUID } from 'crypto';
import {
  INTERNAL_MCP_IMPORT_COMPLETED_V1,
  INTERNAL_MCP_IMPORT_FAILED_V1,
  MCP_IMPORT_COMPLETED_TYPE,
  MCP_IMPORT_FAILED_TYPE,
  MCP_IMPORT_REQUESTED_TYPE,
  MCP_IMPORT_RESULT_ANNOTATION_KIND,
  isInternalEventV2Envelope,
  validateMcpImportRequestPayload,
  type InternalEventV2,
  type McpImportAction,
  type McpImportCompletedPayloadV1,
  type McpImportErrorCode,
  type McpImportFailedPayloadV1,
  type McpImportRequestPayloadV1,
  type McpImportRequestedBy,
  type McpImportToolResult,
} from '../../../../types/events';
import type { DiscoveredMcpTool, McpConnectError } from '../../../../common/mcp/client-manager';
import type { McpServerConfig } from '../../../../common/mcp/types';
import {
  EXTERNAL_SERVER_KIND,
  evaluateImportRequest,
  selectTools,
  type ConnectTargetOptions,
  type ImportPlan,
} from './import-policy';
import { upsertExternalToolRow, type ExternalRowRegistry } from './external-tool-rows';
import type { ToolRegistryDocument } from '../types';

export const MCP_IMPORT_PERMISSION = 'mcp:import';
export const MCP_IMPORT_DISCOVERY_SOURCE = 'internal.mcp.import.requested.v1';

interface Logger {
  info: (msg: string, ctx?: Record<string, unknown>) => void;
  warn: (msg: string, ctx?: Record<string, unknown>) => void;
  debug: (msg: string, ctx?: Record<string, unknown>) => void;
  error: (msg: string, ctx?: Record<string, unknown>) => void;
}

/** service_registry document of an imported server (fields this handler reads and writes). */
export interface ExternalServerRecord {
  name: string;
  kind?: string;
  transport?: string;
  url?: string;
  status?: string;
  toolFilter?: string[];
  requestedToolFilter?: string[] | null;
  requiredRoles?: string[];
  env?: Record<string, string>;
  discoverySource?: string;
  correlationId?: string;
  createdAt?: string;
  updatedAt?: string;
  lastImport?: { correlationId: string; requestedBy: McpImportRequestedBy; at: string; outcome: 'completed' | 'failed'; action?: McpImportAction };
  /** Set when the server was removed (record kept inactive for audit). */
  removedAt?: string | null;
  [key: string]: unknown;
}

export interface McpImportHandlerDeps {
  /** tool-orchestrator's service name (annotation source, self-name check). */
  selfName: string;
  logger: Logger;
  now?: () => Date;
  /** MCP_IMPORT_REQUEST_MAX_AGE_MS (D17). */
  maxAgeMs: number;
  /** MCP_IMPORT_TIMEOUT_MS (D8). */
  timeoutMs: number;
  /** MCP_IMPORT_MAX_TOOLS (D6). */
  maxTools: number;
  /** tool-orchestrator's environment (secretRef presence only). */
  env: Record<string, string | undefined>;
  /** D3 network options (allowlist, platform hosts and addresses, DNS). */
  connectTargetOptions: () => Promise<ConnectTargetOptions>;
  getServerRecord: (name: string) => Promise<ExternalServerRecord | null>;
  putServerRecord: (name: string, record: ExternalServerRecord) => Promise<void>;
  /** McpClientManager.connectAndDiscover (one-shot, classified errors). */
  connectAndDiscover: (config: McpServerConfig, timeoutMs: number) => Promise<DiscoveredMcpTool[]>;
  /** McpClientManager.connectServer (live connection for execution). Failures are logged, not fatal. */
  connectServer: (config: McpServerConfig) => Promise<void>;
  registry: ExternalRowRegistry & {
    deleteTool?: (id: string, ctx?: { reason?: string; removedBy?: string; trigger?: 'import'; correlationId?: string }) => Promise<void>;
  };
  /** Rows of one imported server (origin = name AND sourceMetadata.external present). */
  listExternalRows: (serverName: string) => Promise<ToolRegistryDocument[]>;
  /** McpClientManager.disconnectServer (removal). */
  disconnectServer: (name: string) => Promise<void>;
  toolEvents?: {
    publishRegistered: (row: ToolRegistryDocument, opts: { trigger: 'import'; correlationId: string }) => Promise<boolean>;
    publishFieldChanges: (
      tool: { id: string; origin?: string },
      changes: Array<{ field: string; oldValue: unknown; newValue: unknown }>,
      ctx: { trigger: 'import'; correlationId: string; reason?: string },
    ) => Promise<boolean>;
  };
  /** Drop changed tools from the gateway cache. */
  invalidateTools?: (ids: string[]) => void;
  /** Reload tool-orchestrator's served tool list after a successful import. */
  reloadTools?: () => Promise<void>;
  /** Publish the outcome notification (fail-open; bounded by notifyTimeoutMs). */
  publishNotification: (topic: string, event: InternalEventV2) => Promise<void>;
  /** Return the outcome to the requester: next(event, 'OK'). */
  reply: (event: InternalEventV2) => Promise<void>;
  notifyTimeoutMs?: number;
  /** How long a handled correlationId is remembered (default 10 min, at most 1000 ids). */
  dedupeTtlMs?: number;
}

export type ImportOutcome =
  | { status: 'completed'; payload: McpImportCompletedPayloadV1 }
  | { status: 'failed'; payload: McpImportFailedPayloadV1 }
  | { status: 'ignored'; reason: string };

class OutcomeError extends Error {
  constructor(public readonly code: McpImportErrorCode, message: string) {
    super(message);
  }
}

const CONNECT_ERROR_CODES: Record<McpConnectError['kind'], McpImportErrorCode> = {
  connection: 'CONNECTION_FAILED',
  timeout: 'TIMEOUT',
  protocol: 'CONNECTION_FAILED',
  'url-not-allowed': 'URL_NOT_ALLOWED',
};

const DEDUPE_MAX = 1000;

export class McpImportHandler {
  private readonly now: () => Date;
  private readonly handled = new Map<string, number>();
  private readonly serverQueues = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: McpImportHandlerDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Handles one delivery of the step topic. Never throws for an expected failure (every request gets
   * an outcome); rethrows only when the outcome itself cannot be built.
   */
  async handle(raw: unknown): Promise<ImportOutcome> {
    const log = this.deps.logger;
    if (!isInternalEventV2Envelope(raw) || raw.type !== MCP_IMPORT_REQUESTED_TYPE) {
      // Without a valid envelope there is no egress to answer to.
      log.warn('mcp_import.invalid_envelope_ignored', { correlationId: (raw as any)?.correlationId, type: (raw as any)?.type });
      return { status: 'ignored', reason: 'invalid envelope' };
    }
    const request = raw;
    const shape = validateMcpImportRequestPayload(request.payload);
    const payload = shape.ok ? shape.value : undefined;
    const action: McpImportAction = payload?.action ?? (request.payload?.action === 'remove' ? 'remove' : 'import');
    const serverName = typeof request.payload?.serverName === 'string' ? request.payload.serverName : '';
    const requestedBy = this.requestedBy(request, payload);
    const base = { correlationId: request.correlationId, serverName, action, requestedBy };

    if (!shape.ok) return this.fail(request, base, 'INVALID_REQUEST', shape.reason);

    const ingressAt = Date.parse(request.ingress.ingressAt);
    const ageMs = this.now().getTime() - ingressAt;
    if (!Number.isFinite(ingressAt) || ageMs > this.deps.maxAgeMs) {
      return this.fail(request, base, 'EXPIRED', `request is older than ${this.deps.maxAgeMs}ms (MCP_IMPORT_REQUEST_MAX_AGE_MS); send a new request`);
    }

    const principal = request.ingress.principal;
    if (!principal || !principal.authenticated || principal.injected || !principal.permissions?.includes(MCP_IMPORT_PERMISSION)) {
      const why = !principal ? 'no gateway principal'
        : !principal.authenticated ? 'the connection is not authenticated'
          : principal.injected ? 'event.inject.v2 requests cannot import'
            : `the token lacks ${MCP_IMPORT_PERMISSION}`;
      return this.fail(request, base, 'FORBIDDEN', `import denied: ${why}`);
    }

    if (this.seen(request.correlationId)) {
      log.info('mcp_import.duplicate_ignored', base);
      return { status: 'ignored', reason: 'duplicate correlationId' };
    }

    log.info('mcp_import.received', { ...base, transport: payload!.transport, url: payload!.url });
    return this.serialize(serverName, () => this.process(request, payload!, base));
  }

  // -------------------------------------------------------------------------------------------

  private async process(
    request: InternalEventV2,
    payload: McpImportRequestPayloadV1,
    base: { correlationId: string; serverName: string; action: McpImportAction; requestedBy: McpImportRequestedBy },
  ): Promise<ImportOutcome> {
    try {
      let existing: ExternalServerRecord | null;
      try {
        existing = await this.deps.getServerRecord(base.serverName);
      } catch (err) {
        throw new OutcomeError('INTERNAL_ERROR', `could not read the server record: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (base.action === 'remove') {
        const removed = await this.removeServer(existing, base);
        return this.complete(request, removed);
      }
      const network = await this.deps.connectTargetOptions();
      const evaluation = await evaluateImportRequest(payload, {
        ...network,
        selfName: this.deps.selfName,
        existing: existing ? { kind: existing.kind } : null,
        env: this.deps.env,
      });
      if (!evaluation.ok) throw new OutcomeError(evaluation.error.code, evaluation.error.message);
      const completed = await this.importServer(evaluation.value, existing, base);
      return this.complete(request, completed);
    } catch (err) {
      if (err instanceof OutcomeError) return this.fail(request, base, err.code, err.message);
      this.deps.logger.error('mcp_import.unexpected_error', { ...base, error: err instanceof Error ? err.message : String(err) });
      return this.fail(request, base, 'INTERNAL_ERROR', 'unexpected error while importing; see tool-orchestrator logs');
    }
  }

  private async importServer(
    plan: ImportPlan,
    existing: ExternalServerRecord | null,
    base: { correlationId: string; serverName: string; requestedBy: McpImportRequestedBy },
  ): Promise<McpImportCompletedPayloadV1> {
    const config: McpServerConfig = {
      name: plan.serverName,
      kind: 'external',
      transport: plan.transport,
      url: plan.target.url,
      ...(plan.auth && { env: plan.auth.env }),
      requiredRoles: plan.requiredRoles,
    };

    let discovered: DiscoveredMcpTool[];
    try {
      discovered = await this.deps.connectAndDiscover(config, this.deps.timeoutMs);
    } catch (err) {
      const e = err as McpConnectError;
      const code = (e?.code as McpImportErrorCode | undefined) ?? CONNECT_ERROR_CODES[e?.kind] ?? 'CONNECTION_FAILED';
      throw new OutcomeError(code, e?.message || 'could not connect to the server');
    }

    const selection = selectTools(plan.serverName, discovered, { toolFilter: plan.toolFilter, maxTools: this.deps.maxTools });
    if (!selection.ok) throw new OutcomeError(selection.error.code, selection.error.message);

    const at = this.now().toISOString();
    const results: McpImportToolResult[] = [];
    const registeredIds: string[] = [];
    const imported: string[] = [];
    const published: Array<() => Promise<unknown>> = [];
    try {
      for (const tool of selection.value.tools) {
        const outcome = await upsertExternalToolRow(this.deps.registry, {
          serverName: plan.serverName,
          remoteName: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          requiredRoles: plan.requiredRoles,
          provenance: { importedVia: MCP_IMPORT_DISCOVERY_SOURCE, importedAt: at, correlationId: base.correlationId, requestedBy: base.requestedBy },
        }, this.now());
        switch (outcome.status) {
          case 'registered':
            registeredIds.push(outcome.id);
            imported.push(tool.name);
            results.push({ name: tool.name, exposedName: tool.exposedName, status: 'registered' });
            published.push(() => this.deps.toolEvents?.publishRegistered(outcome.row, { trigger: 'import', correlationId: base.correlationId }) ?? Promise.resolve());
            break;
          case 'updated':
            imported.push(tool.name);
            results.push({ name: tool.name, exposedName: tool.exposedName, status: 'updated', reason: `changed: ${outcome.changes.map((c) => c.field).join(', ')}` });
            published.push(() => this.deps.toolEvents?.publishFieldChanges({ id: outcome.id, origin: plan.serverName }, outcome.changes, {
              trigger: 'import', correlationId: base.correlationId, reason: `re-import of ${plan.serverName}`,
            }) ?? Promise.resolve());
            break;
          case 'unchanged':
            imported.push(tool.name);
            results.push({ name: tool.name, exposedName: tool.exposedName, status: 'skipped', reason: 'UNCHANGED: already imported and up to date' });
            break;
          case 'conflict':
            results.push({ name: tool.name, status: 'skipped', reason: `CONFLICT: ${outcome.reason}` });
            break;
        }
      }
      if (imported.length === 0) {
        throw new OutcomeError('NAME_CONFLICT', 'every valid tool conflicts with an existing registry row');
      }

      const record: ExternalServerRecord = {
        ...(existing ?? {}),
        name: plan.serverName,
        kind: EXTERNAL_SERVER_KIND,
        transport: plan.transport,
        url: plan.target.url,
        status: 'active',
        toolFilter: imported,
        requestedToolFilter: plan.toolFilter ?? null,
        requiredRoles: plan.requiredRoles,
        // Always written (also when empty): the store merge is shallow, so an omitted env would keep an old one.
        env: plan.auth?.env ?? {},
        discoverySource: MCP_IMPORT_DISCOVERY_SOURCE,
        correlationId: base.correlationId,
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
        lastImport: { correlationId: base.correlationId, requestedBy: base.requestedBy, at, outcome: 'completed', action: 'import' },
        removedAt: null,
      };
      await this.deps.putServerRecord(plan.serverName, record);
    } catch (err) {
      await this.rollback(registeredIds, base);
      if (err instanceof OutcomeError) throw err;
      throw new OutcomeError('INTERNAL_ERROR', `could not store the import: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Committed. Re-import (D9): delete this server's rows that the server no longer offers or that the
    // new filter excludes. tool.removed.v2 comes from the registry's removal observer (trigger import).
    if (existing) {
      const keep = new Set(imported);
      const offered = new Set(discovered.map((t) => t.name));
      for (const row of await this.deps.listExternalRows(plan.serverName).catch(() => [])) {
        const remoteName = row.sourceMetadata?.external?.remoteName;
        if (!remoteName || keep.has(remoteName)) continue;
        const reason = offered.has(remoteName) ? 'excluded by the new toolFilter or no longer valid' : 'no longer offered by the server';
        try {
          await this.deps.registry.deleteTool?.(row.id, { reason, removedBy: this.deps.selfName, trigger: 'import', correlationId: base.correlationId });
          results.push({ name: remoteName, status: 'removed', reason });
          this.deps.invalidateTools?.([row.id]);
        } catch (err) {
          this.deps.logger.error('mcp_import.remove_row_failed', { ...base, toolId: row.id, error: err instanceof Error ? err.message : String(err) });
          results.push({ name: remoteName, status: 'skipped', reason: 'REMOVE_FAILED: see tool-orchestrator logs' });
        }
      }
    }

    // Events, cache and the live connection are best-effort from here on.
    for (const p of published) await p().catch(() => undefined);
    this.deps.invalidateTools?.(results.filter((r) => r.status === 'updated').map((r) => `mcp:${plan.serverName}/${r.name}`));
    try {
      // The connection fields match the stored record (status included): the registry watcher then sees
      // the same connection signature for the new record and keeps this connection instead of restarting it.
      await this.deps.connectServer({
        name: plan.serverName, kind: 'external', transport: plan.transport, url: plan.target.url, status: 'active',
        env: plan.auth?.env ?? {}, requiredRoles: plan.requiredRoles, toolFilter: imported,
        lastImport: { correlationId: base.correlationId, requestedBy: base.requestedBy, at, outcome: 'completed' },
      } as McpServerConfig);
      await this.deps.reloadTools?.();
    } catch (err) {
      this.deps.logger.warn('mcp_import.live_connect_failed', { ...base, error: err instanceof Error ? err.message : String(err) });
    }

    // One entry per tool: a row removed by this re-import is also in the selection's skipped list
    // (FILTERED, invalid); the removal is the outcome (found in the Sprint 72 staging E2E, S10).
    const reported = new Set(results.map((r) => r.name));
    const tools = [...results, ...selection.value.skipped.filter((s) => !reported.has(s.name))];
    return {
      action: 'import',
      serverName: plan.serverName,
      tools,
      summary: {
        registered: tools.filter((t) => t.status === 'registered').length,
        updated: tools.filter((t) => t.status === 'updated').length,
        skipped: tools.filter((t) => t.status === 'skipped').length,
        removed: tools.filter((t) => t.status === 'removed').length,
      },
      requestedBy: base.requestedBy,
    };
  }

  /**
   * action 'remove' (D9): delete every row of the external server, disconnect it, and mark the record
   * inactive with removedAt. NOT_FOUND for an unknown name; NOT_EXTERNAL for a Bit or manual record.
   */
  private async removeServer(
    existing: ExternalServerRecord | null,
    base: { correlationId: string; serverName: string; requestedBy: McpImportRequestedBy },
  ): Promise<McpImportCompletedPayloadV1> {
    if (!existing) throw new OutcomeError('NOT_FOUND', `no server named ${base.serverName} is registered`);
    if (existing.kind !== EXTERNAL_SERVER_KIND || base.serverName === this.deps.selfName) {
      throw new OutcomeError('NOT_EXTERNAL', `${base.serverName} is not an imported external server; only imported servers can be removed`);
    }
    const at = this.now().toISOString();
    const results: McpImportToolResult[] = [];
    const removedIds: string[] = [];
    for (const row of await this.deps.listExternalRows(base.serverName)) {
      const name = row.sourceMetadata?.external?.remoteName ?? row.canonicalName;
      try {
        await this.deps.registry.deleteTool?.(row.id, { reason: `server ${base.serverName} removed`, removedBy: this.deps.selfName, trigger: 'import', correlationId: base.correlationId });
        removedIds.push(row.id);
        results.push({ name, status: 'removed' });
      } catch (err) {
        this.deps.logger.error('mcp_import.remove_row_failed', { ...base, toolId: row.id, error: err instanceof Error ? err.message : String(err) });
        results.push({ name, status: 'skipped', reason: 'REMOVE_FAILED: see tool-orchestrator logs' });
      }
    }
    try {
      await this.deps.putServerRecord(base.serverName, {
        ...existing,
        name: base.serverName,
        status: 'inactive',
        removedAt: at,
        updatedAt: at,
        lastImport: { correlationId: base.correlationId, requestedBy: base.requestedBy, at, outcome: 'completed', action: 'remove' },
      });
    } catch (err) {
      throw new OutcomeError('INTERNAL_ERROR', `rows removed but the record could not be marked inactive: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await this.deps.disconnectServer(base.serverName);
    } catch (err) {
      this.deps.logger.warn('mcp_import.disconnect_failed', { ...base, error: err instanceof Error ? err.message : String(err) });
    }
    this.deps.invalidateTools?.(removedIds);
    await this.deps.reloadTools?.().catch(() => undefined);
    return {
      action: 'remove',
      serverName: base.serverName,
      tools: results,
      summary: { registered: 0, updated: 0, skipped: results.filter((r) => r.status === 'skipped').length, removed: removedIds.length },
      requestedBy: base.requestedBy,
    };
  }

  /** Deletes rows this request created (new rows only; refreshed rows keep their previous state). */
  private async rollback(ids: string[], base: Record<string, unknown>): Promise<void> {
    if (ids.length === 0) return;
    for (const id of ids) {
      try {
        await this.deps.registry.deleteTool?.(id);
      } catch (err) {
        this.deps.logger.error('mcp_import.rollback_failed', { ...base, toolId: id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    this.deps.logger.warn('mcp_import.rolled_back', { ...base, removedRows: ids.length });
  }

  // -------------------------------------------------------------------------------------------

  private requestedBy(request: InternalEventV2, payload?: McpImportRequestPayloadV1): McpImportRequestedBy {
    return {
      principal: request.ingress.principal?.uid || 'anonymous',
      connectionUserId: request.identity.external.id,
      ...(payload?.client?.source && { clientSource: payload.client.source }),
    };
  }

  private seen(correlationId: string): boolean {
    const now = this.now().getTime();
    const ttl = this.deps.dedupeTtlMs ?? 600_000;
    for (const [id, at] of this.handled) {
      if (now - at > ttl) this.handled.delete(id);
      else break; // insertion order: the rest are newer
    }
    if (this.handled.has(correlationId)) return true;
    this.handled.set(correlationId, now);
    while (this.handled.size > DEDUPE_MAX) this.handled.delete(this.handled.keys().next().value as string);
    return false;
  }

  /** Runs `work` after every earlier request for the same server name (one at a time per server). */
  private serialize<T>(serverName: string, work: () => Promise<T>): Promise<T> {
    const previous = this.serverQueues.get(serverName) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(work);
    const tail = run.catch(() => undefined);
    this.serverQueues.set(serverName, tail);
    void tail.then(() => {
      if (this.serverQueues.get(serverName) === tail) this.serverQueues.delete(serverName);
    });
    return run;
  }

  private async complete(request: InternalEventV2, payload: McpImportCompletedPayloadV1): Promise<ImportOutcome> {
    this.deps.logger.info('mcp_import.completed', {
      correlationId: request.correlationId, serverName: payload.serverName, requestedBy: payload.requestedBy, summary: payload.summary,
    });
    await this.respond(request, MCP_IMPORT_COMPLETED_TYPE, INTERNAL_MCP_IMPORT_COMPLETED_V1, payload, 'completed');
    return { status: 'completed', payload };
  }

  private async fail(
    request: InternalEventV2,
    base: { serverName: string; action: McpImportAction; requestedBy: McpImportRequestedBy; correlationId: string },
    code: McpImportErrorCode,
    message: string,
  ): Promise<ImportOutcome> {
    const payload: McpImportFailedPayloadV1 = {
      action: base.action, serverName: base.serverName, error: { code, message }, requestedBy: base.requestedBy,
    };
    this.deps.logger.warn('mcp_import.failed', { ...base, code, message });
    await this.respond(request, MCP_IMPORT_FAILED_TYPE, INTERNAL_MCP_IMPORT_FAILED_V1, payload, code);
    return { status: 'failed', payload };
  }

  /** Builds the outcome event, publishes the notification (fail-open) and replies with next(). */
  private async respond(
    request: InternalEventV2,
    type: string,
    topic: string,
    payload: McpImportCompletedPayloadV1 | McpImportFailedPayloadV1,
    label: string,
  ): Promise<void> {
    const createdAt = this.now().toISOString();
    const outcome: InternalEventV2 = {
      v: '2',
      correlationId: request.correlationId,
      ...(request.traceId && { traceId: request.traceId }),
      type,
      ingress: request.ingress,
      identity: request.identity,
      egress: request.egress,
      payload: payload as unknown as Record<string, any>,
      annotations: [
        ...(request.annotations ?? []),
        {
          id: randomUUID(),
          kind: MCP_IMPORT_RESULT_ANNOTATION_KIND,
          source: this.deps.selfName,
          createdAt,
          label,
          payload: { type, serverName: payload.serverName, action: payload.action },
        },
      ],
      routing: request.routing,
    };

    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.deps.publishNotification(topic, JSON.parse(JSON.stringify(outcome))),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('notification publish timed out')), this.deps.notifyTimeoutMs ?? 3000);
        }),
      ]);
    } catch (err) {
      this.deps.logger.warn('mcp_import.notification_failed', {
        correlationId: request.correlationId, topic, error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (timer) clearTimeout(timer);
    }

    await this.deps.reply(outcome);
  }
}
