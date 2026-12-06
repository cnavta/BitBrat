/**
 * Sprint 77 — Internal Event Contracts (v1)
 * These types define the envelope + routing slip pattern used across the message bus.
 * We intentionally avoid reusing the legacy EventType enum above to prevent breaking changes.
 * llm_prompt: prefer explicit, versioned contracts; propagate correlationId and traceparent.
 */
export type InternalEventType =
  | 'chat.message.v1'
  | 'chat.command.v1'
  | 'moderation.action.v1'
  | 'system.timer.v1'
  | 'llm.request.v1'
  | 'llm.response.v1'
  | 'router.route.v1'
  | 'egress.deliver.v1'
  | 'system.twitch.follow'
  | 'system.twitch.update'
  | 'system.source.status'
  | 'system.stream.online'
  | 'system.stream.offline'
  | 'internal.summarization.request.v1'
  | 'internal.summarization.report.v1'
  | 'internal.story.enrich.v1'
  | 'token.created.v1'
  | 'system.user.first_message'
  | 'system.user.first_session_message'
  | 'internal.mcp.registration.v1'
  | string;

export type RoutingStage = 'initial' | 'contextualization' | 'analysis' | 'reaction' | 'response' | 'error' | 'meta';

export type RoutingStatus = 'PENDING' | 'OK' | 'ERROR' | 'SKIP';

export interface RoutingStep {
  id: string; // e.g., "router", "retrieval", "llm-bot", "formatter", "egress"
  v?: string; // step contract version (default "1")
  status: RoutingStatus;
  attempt?: number; // 0-based
  maxAttempts?: number; // default 3
  nextTopic?: string; // e.g., internal.bot.requests.v1
  attributes?: Record<string, string>;
  startedAt?: string; // ISO8601
  endedAt?: string; // ISO8601
  error?: { code: string; message?: string; retryable?: boolean } | null;
  notes?: string;
}

export interface Routing {
  stage: RoutingStage;
  slip: RoutingStep[];
  history: RoutingStep[];
}

export type ConnectorType = 'twitch' | 'discord' | 'twilio' | 'slack' | 'webhook' | 'api' | 'system';

export interface Egress {
  destination: string; // Destination that was the entry point for the message.
  type?: 'chat' | 'dm' | 'event'; // Requested type of response to send.
  connector: ConnectorType;
  channel?: string;  // #channel or room ID
  metadata?: {
    webhookUrl?: string;
    headers?: Record<string, string>;
    format?: string;
    [key: string]: any;
  };
}

/**
 * Sprint 72 (D15): who sent an api-gateway event, stamped by the gateway on every event it publishes.
 * Client input can never set it. Authorization decisions (e.g. mcp:import, D16) read this, never the
 * connection's display id or the event's identity.
 */
export interface IngressPrincipal {
  /** Token owner; 'anonymous' when the connection has no valid token. */
  uid: string;
  /** True only when a valid bearer token was presented. */
  authenticated: boolean;
  /** The token's api_tokens.permissions (plus event:inject from the local-only dev auto-grant). */
  permissions: string[];
  /** True when the event came from an event.inject.v2 frame (client-built identity). */
  injected: boolean;
}

export interface Ingress {
  ingressAt: string; // ISO8601
  source: string;    // e.g., "ingress.twitch", "api-gateway"
  connector: ConnectorType;
  channel?: string;  // #channel or room ID
  /** Sprint 72 (D15): set by api-gateway only. */
  principal?: IngressPrincipal;
}

export interface Identity {
  /** 
   * Provided by Ingress. 
   * Processes should map platform-specific user info here.
   */
  external: {
    id: string;
    platform: string;
    displayName?: string;
    roles?: string[];
    metadata?: Record<string, any>;
  };

  /** 
   * Provided by Auth Service (Enrichment).
   * Maps internal user database information.
   */
  user?: {
    id: string;
    email?: string;
    displayName?: string;
    roles?: string[];
    rolesMeta?: Record<string, string[]>;
    status?: string;
    notes?: string;
    tags?: string[];
    profile?: Record<string, any>;
  };

  /** 
   * Provided by Auth Service.
   * Authentication process details.
   */
  auth?: {
    v: '2';
    provider?: string;
    method: 'enrichment';
    matched: boolean;
    userRef?: string;
    at: string;
  };
}

/**
 * Sprint 107 — Internal Event Contracts (v2)
 * InternalEventV2 flattens the V1 envelope and introduces message/annotations/candidates.
 */
export interface MessageV1 {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  text?: string;
  language?: string;
  rawPlatformPayload?: Record<string, any>;
}

/**
 * Canonical, runtime-available list of well-known annotation kinds. This is the single source of
 * truth consumed by the schema Context Pack generator + drift guard (sprint-328); `AnnotationKindV1`
 * is derived from it. The trailing `string` keeps the kind open-ended (custom kinds remain valid).
 */
export const ANNOTATION_KINDS_V1 = [
  'intent', 'entities', 'sentiment', 'topic', 'custom', 'prompt', 'personality', 'instruction',
] as const;

export type AnnotationKindV1 = (typeof ANNOTATION_KINDS_V1)[number] | string;

export interface AnnotationV1 {
  id: string;
  kind: AnnotationKindV1;
  source: string;
  createdAt: string; // ISO8601
  confidence?: number;
  label?: string;
  value?: string;
  score?: number;
  payload?: Record<string, any>;
}

export interface CandidateV1 {
  id: string;
  kind: 'text' | 'rich' | 'action' | string;
  source: string;
  createdAt: string; // ISO8601
  status: 'proposed' | 'selected' | 'superseded' | 'rejected';
  priority: number; // lower is higher priority
  confidence?: number;
  text?: string;
  format?: 'plain' | 'markdown' | 'html' | string;
  reason?: string;
  metadata?: Record<string, any>;
}

export interface ErrorEntryV1 {
  source: string;
  message: string;
  fatal?: boolean;
  at: string; // ISO8601
}

/**
 * Purpose: Define quality of service boundaries for events that platform services and utilities must obey.
 * Non-goals: QoS definitions beyond a single event.
 * Violations: Log at warn, finalize persistence as an error, and if possible, send a response to the requestor.
 */
export interface QOSV1 {
  persistenceTtlSec?: number; // Duration (in seconds) to keep the event in persistence.
  /**
   * When set to true, enables high-verbosity tracing and logging.
   * Sprint 371: Also activates debug mode real-time feedback to user.
   */
  tracer?: boolean;
  maxResponseMs?: number; // Maximum time allowed for complete processing (in ms) before timeout.
}

/**
 * Debug Mode Metadata (Sprint 371)
 *
 * Attached to events when debug mode is activated via !debug command.
 * Enables real-time progress feedback to the user who initiated debug mode.
 *
 * @since Sprint 371
 */
export interface DebugMetadata {
  /** Debug mode is enabled */
  enabled: true;
  /** Platform-specific user ID who initiated debug mode */
  initiatedBy: string;
  /** Channel/conversation where debug feedback should be sent */
  feedbackChannel: string;
  /** ISO8601 timestamp when debug mode was activated */
  startedAt: string;
}

/**
 * Sprint 152 — Behavioral Event Support
 */
export interface ExternalEventV1 {
  id: string; // Platform-specific event ID
  source: string; // e.g., "twitch.eventsub"
  kind: string; // e.g., "channel.follow", "channel.update"
  version: string; // Event schema version from the platform
  createdAt: string; // ISO8601
  metadata?: Record<string, any>; // Grouped metadata (formerly payload)
  rawPayload?: Record<string, any>; // Optional original platform payload
}

/**
 * InternalEventV2 (Refactored)
 * Consolidated version incorporating legacy envelope fields at the root.
 */
export interface InternalEventV2 {
  v: '2';
  correlationId: string; // uuid
  traceId?: string; // w3c trace id
  type: InternalEventType;
  ingress: Ingress;
  identity: Identity;
  egress: Egress;

  externalEvent?: ExternalEventV1; // Optional: present for behavioral events
  message?: MessageV1; // Optional: present for chat/text events
  payload?: Record<string, any>; // Optional: fallback for system or non-message events

  annotations?: AnnotationV1[];
  candidates?: CandidateV1[];
  qos?: QOSV1;

  routing: Routing;
  errors?: ErrorEntryV1[];
  metadata?: {
    debug?: DebugMetadata;
    [key: string]: any;
  };
}

export type AggregateStatus = 'INGESTED' | 'IN_PROGRESS' | 'FINALIZED' | 'ERROR';

export type SnapshotKind = 'initial' | 'update' | 'final' | 'deadletter';

export interface SnapshotDeliveryV1 {
  destination?: string;
  status?: string;
  deliveredAt?: string;
  providerMessageId?: string;
  error?: { code: string; message?: string } | null;
  metadata?: Record<string, any>;
}

export interface SnapshotDeadletterV1 {
  reason: string;
  error?: { code: string; message?: string } | null;
  at: string;
  lastStepId?: string;
  originalType?: string;
  slipSummary?: string;
}

export interface EventAggregateV2 {
  correlationId: string;
  eventType: InternalEventType;
  source: string;
  channel?: string;
  status: AggregateStatus;
  ingressAt: string;
  finalizedAt?: string;
  latestStage?: RoutingStage;
  latestStepId?: string;
  initialSnapshotId: string;
  latestSnapshotId: string;
  finalSnapshotId?: string;
  snapshotCount: number;
  identitySummary?: {
    externalId?: string;
    platform?: string;
    displayName?: string;
    userId?: string;
    roles?: string[];
    rolesMeta?: Record<string, string[]>;
    tags?: string[];
    status?: string;
  };
  delivery?: SnapshotDeliveryV1;
  deadletter?: SnapshotDeadletterV1;
  currentProjection?: {
    annotations?: AnnotationV1[];
    candidates?: CandidateV1[];
    routing?: Routing;
    metadata?: Record<string, any>;
  };
  expireAt?: FirebaseFirestore.Timestamp;
}

export interface EventSnapshotDocV1 {
  v: '1';
  snapshotId: string;
  correlationId: string;
  sequence: number;
  kind: SnapshotKind;
  capturedAt: string;
  sourceService: string;
  sourceTopic: string;
  idempotencyKey: string;
  stage?: RoutingStage;
  stepId?: string;
  attempt?: number;
  changeSummary?: string;
  delivery?: SnapshotDeliveryV1;
  deadletter?: SnapshotDeadletterV1;
  event: InternalEventV2;
  expireAt?: FirebaseFirestore.Timestamp;
}

export interface PersistenceSnapshotEventV1 {
  v: '1';
  correlationId: string;
  kind: SnapshotKind;
  capturedAt: string;
  sourceService: string;
  sourceTopic: string;
  idempotencyKey: string;
  stage?: RoutingStage;
  stepId?: string;
  attempt?: number;
  changeSummary?: string;
  delivery?: SnapshotDeliveryV1;
  deadletter?: SnapshotDeadletterV1;
  event: InternalEventV2;
}

// Topic/Subject constants (keep identical across drivers)
export const INTERNAL_INGRESS_V1 = 'internal.ingress.v1';
export const INTERNAL_ROUTES_V1 = 'internal.routes.v1';
export const INTERNAL_BOT_REQUESTS_V1 = 'internal.bot.requests.v1';
export const INTERNAL_BOT_RESPONSES_V1 = 'internal.bot.responses.v1';
export const INTERNAL_EGRESS_V1 = 'internal.egress.v1';
export const INTERNAL_DEADLETTER_V1 = 'internal.deadletter.v1';
export const INTERNAL_STORY_ENRICH_V1 = 'internal.story.enrich.v1';
export const INTERNAL_PERSISTENCE_SNAPSHOT_V1 = 'internal.persistence.snapshot.v1';
// Router DLQ default target when no rules match (per sprint-100 technical architecture)
export const INTERNAL_ROUTER_DLQ_V1 = 'internal.router.dlq.v1';
// User-enriched stream default (Auth service output; Router default input per sprint-104)
export const INTERNAL_USER_ENRICHED_V1 = 'internal.user.enriched.v1';
export const INTERNAL_MCP_REGISTRATION_V1 = 'internal.mcp.registration.v1';
// Sprint 253: New alignment topics
export const INTERNAL_AUTH_V1 = 'internal.auth.v1';
export const INTERNAL_ENRICHED_V1 = 'internal.enriched.v1';
export const INTERNAL_SYSTEM_EVENTS_V1 = 'internal.system.events.v1';
// Sprint 338: Context pack enrichment topic (analysis stage)
export const INTERNAL_CONTEXT_V1 = 'internal.context.v1';
// Sprint 341: 5-stage agent flow topics (Attention → Contextualization → Analysis → Reaction → Introspection)
export const INTERNAL_CONTEXTUALIZATION_V1 = 'internal.contextualization.v1';
export const INTERNAL_ANALYSIS_V1 = 'internal.analysis.v1';
export const INTERNAL_REFLEX_V1 = 'internal.reflex.v1';

// ---------------------------------------------------------------------------------------------
// Sprint 70: Bit lifecycle events (event-driven tool discovery)
// Architecture: planning/sprint-69-jgzfwu/technical-architecture.md §3.2
// Plan/decisions: planning/sprint-70-5nkkqh/execution-plan.md (D2, D6, D8)
//
// Bit lifecycle events are plain JSON payloads (not Envelope v1 / InternalEventV2).
// Producers: every Bit (base class), gated by feature flag `bit.lifecycle.events.enabled`.
// Consumer: tool-orchestrator, gated by `tool.lifecycle.discovery.enabled`.
// ---------------------------------------------------------------------------------------------

/** Published once by a Bit after it starts listening (and after its MCP registration). */
export const INTERNAL_BIT_STARTED_V1 = 'internal.bit.started.v1';
/** Published once by a Bit at the start of graceful shutdown, before resources are released. */
export const INTERNAL_BIT_STOPPED_V1 = 'internal.bit.stopped.v1';
/**
 * Reserved; NOT emitted in Sprint 70. A restarted container is a new process and cannot know it
 * restarted, so tool-orchestrator detects restarts by comparing `instanceId` against bit_registry (D2).
 */
export const INTERNAL_BIT_RESTARTED_V1 = 'internal.bit.restarted.v1';
/**
 * Sprint 71: published periodically (BIT_HEARTBEAT_INTERVAL_MS, default 30 s) by every Bit that
 * published `started`, while ENABLE_BIT_LIFECYCLE_EVENTS is on. tool-orchestrator uses it to detect
 * Bits that died without publishing `stopped` (planning/sprint-71-ygjyxw/execution-plan.md D2–D5).
 */
export const INTERNAL_BIT_HEARTBEAT_V1 = 'internal.bit.heartbeat.v1';

export type BitLifecycleEventType = 'started' | 'restarted' | 'stopped' | 'heartbeat';
export type BitCategory = 'platform' | 'domain';
/** MCP exposure as advertised on the wire; 'none' means the Bit serves no MCP control plane. */
export type BitMcpExposure = 'platform-only' | 'platform+domain' | 'none';

/** Base shape shared by all Bit lifecycle events. */
export interface BitLifecycleEventV1 {
  v: '1';
  eventType: BitLifecycleEventType;
  /**
   * `bit-<bitName>-<instanceId>-<eventType>`; stable per (process, eventType) for idempotent handling.
   * Heartbeats append a per-process sequence number (`…-heartbeat-<seq>`): Redis idempotency keys on
   * topic + correlationId, so a stable heartbeat id would drop every heartbeat after the first for the
   * idempotency TTL (300 s on staging) and make live Bits look dead.
   */
  correlationId: string;
  /** Random UUID generated once per Bit process. Distinguishes restarts and stale events (D2, D6). */
  instanceId: string;

  bitName: string;              // Service name, e.g. 'llm-bot'
  bitCategory: BitCategory;
  bitProfile: string;           // 'core' | 'gateway' | 'llm' | 'mcp-server'
  mcpExposure: BitMcpExposure;

  // Service discovery
  host: string;                 // e.g. 'llm-bot.bitbrat.local'
  port: number;
  /** Present only when MCP is enabled. Byte-identical to the internal.mcp.registration.v1 `url` (D8). */
  mcpEndpoint?: string;
  healthEndpoint: string;       // e.g. 'http://llm-bot:3000/healthz'

  timestamp: string;            // ISO 8601
  /**
   * Sprint 71 (additive): heartbeat period of this Bit process. Present on `started` and `heartbeat`
   * only when heartbeats are enabled. tool-orchestrator monitors only Bits that advertise it, and sizes
   * their timeout as max(BIT_HEARTBEAT_TIMEOUT_MS, 3 × heartbeatIntervalMs).
   */
  heartbeatIntervalMs?: number;
  /**
   * Sprint 71 (additive, BL-013): when this Bit process announced itself (ISO 8601), on `started` and
   * `heartbeat`. Lets tool-orchestrator tell a NEWER instance whose `started` was lost (promote it to the
   * started path) from an OLDER instance still shutting down (ignore it).
   */
  instanceStartedAt?: string;
  metadata?: {
    reason?: string;
    graceful?: boolean;
    uptime?: number;
    previousStatus?: string;
    [key: string]: unknown;
  };
}

export interface BitStartedEventV1 extends BitLifecycleEventV1 {
  eventType: 'started';
  /**
   * Present ('bearer') when the Bit's MCP endpoint requires a bearer token (the Bit has MCP_AUTH_TOKEN).
   * Consumers must use the variable reference `Bearer ${MCP_AUTH_TOKEN}` (as internal.mcp.registration.v1
   * does); the token value is never sent.
   */
  mcpAuth?: 'bearer';
  /** Counts of MCP primitives this Bit serves; absent when mcpExposure is 'none'. */
  mcpCapabilities?: {
    tools: number;
    resources: number;
    prompts: number;
  };
}

export interface BitStoppedEventV1 extends BitLifecycleEventV1 {
  eventType: 'stopped';
  metadata: {
    reason: string;             // close() reason, e.g. 'manual', 'signal:SIGTERM', 'process-exit'
    graceful: boolean;          // false when the reason indicates an error
    uptime?: number;            // ms since start(), when known
    [key: string]: unknown;
  };
}

/** Reserved; not emitted in Sprint 70 (see INTERNAL_BIT_RESTARTED_V1). */
export interface BitRestartedEventV1 extends BitLifecycleEventV1 {
  eventType: 'restarted';
  metadata: {
    reason: string;
    previousStatus: string;     // 'running' | 'degraded' | 'stopped'
    [key: string]: unknown;
  };
}

/** Liveness self-assessment carried by heartbeats (from the Bit's readinessCheck). */
export type BitHeartbeatHealth = 'healthy' | 'degraded' | 'unhealthy';

/** Sprint 71: periodic liveness signal (see INTERNAL_BIT_HEARTBEAT_V1). */
export interface BitHeartbeatEventV1 extends BitLifecycleEventV1 {
  eventType: 'heartbeat';
  heartbeatIntervalMs: number;
  /** Same as BitStartedEventV1.mcpAuth, so a promoted heartbeat (BL-013) records the auth reference. */
  mcpAuth?: 'bearer';
  metadata: {
    uptime: number;             // ms since start()
    health: BitHeartbeatHealth; // healthy: readinessCheck passed/absent; degraded: false; unhealthy: threw
    toolCount: number;          // MCP tools this Bit serves (0 when mcpExposure is 'none')
    [key: string]: unknown;
  };
}

const BIT_LIFECYCLE_EVENT_TYPES: readonly BitLifecycleEventType[] = ['started', 'restarted', 'stopped', 'heartbeat'];
const BIT_MCP_EXPOSURES: readonly BitMcpExposure[] = ['platform-only', 'platform+domain', 'none'];

/**
 * Runtime guard for inbound lifecycle payloads (delivery is at-least-once and producers may be
 * older/newer builds). Checks the fields consumers rely on; unknown extra fields are allowed.
 */
export function isBitLifecycleEventV1(value: unknown): value is BitLifecycleEventV1 {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  const nonEmpty = (x: unknown) => typeof x === 'string' && x.length > 0;
  return (
    e.v === '1' &&
    BIT_LIFECYCLE_EVENT_TYPES.includes(e.eventType as BitLifecycleEventType) &&
    nonEmpty(e.bitName) &&
    nonEmpty(e.instanceId) &&
    nonEmpty(e.correlationId) &&
    nonEmpty(e.timestamp) &&
    BIT_MCP_EXPOSURES.includes(e.mcpExposure as BitMcpExposure) &&
    (e.mcpEndpoint === undefined || nonEmpty(e.mcpEndpoint)) &&
    typeof e.port === 'number' &&
    (e.heartbeatIntervalMs === undefined || isPositiveFiniteNumber(e.heartbeatIntervalMs)) &&
    (e.instanceStartedAt === undefined || (nonEmpty(e.instanceStartedAt) && !Number.isNaN(Date.parse(e.instanceStartedAt as string))))
  );
}

function isPositiveFiniteNumber(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x > 0;
}

/**
 * Stricter guard for heartbeats: requires a positive heartbeatIntervalMs and the liveness metadata
 * the monitor relies on. A heartbeat that fails this guard is ignored (never recorded as liveness).
 */
export function isBitHeartbeatEventV1(value: unknown): value is BitHeartbeatEventV1 {
  if (!isBitLifecycleEventV1(value) || value.eventType !== 'heartbeat') return false;
  const e = value as unknown as Record<string, unknown>;
  const m = e.metadata as Record<string, unknown> | undefined;
  return (
    isPositiveFiniteNumber(e.heartbeatIntervalMs) &&
    !!m && typeof m === 'object' &&
    typeof m.uptime === 'number' &&
    typeof m.toolCount === 'number' &&
    ['healthy', 'degraded', 'unhealthy'].includes(m.health as string)
  );
}

// ---------------------------------------------------------------------------------------------
// Sprint 71: Tool lifecycle events
// Architecture: planning/sprint-69-jgzfwu/technical-architecture.md §3.3, §5
// Plan/decisions: planning/sprint-71-ygjyxw/execution-plan.md (D1, D7)
//
// DEPRECATED (Sprint 72, D18): no longer published. tool-orchestrator publishes the InternalEventV2
// tool.<eventType>.v2 events on internal.tool.*.v2 instead (see the Sprint 72 section below). The v1
// constants, types, guard and schema are kept unchanged for reference and old consumers.
//
// Plain JSON payloads (not Envelope v1), published by tool-orchestrator's ToolEventPublisher AFTER the
// registry write succeeds, gated by feature flag `tool.lifecycle.events.enabled`. Fail-open: a failed
// publish never fails the transition. Schema: documentation/schemas/tool-lifecycle-event.v1.json.
//
// Emission map (D7): registered = new registry row; updated = status transition (active<->degraded,
// deprecated->active); deprecated = source Bit stopped; removed = registry row deleted.
// A heartbeat timeout publishes `updated` (status active->degraded), NOT `deprecated`.
// ---------------------------------------------------------------------------------------------

/** A tool was added to the registry (new row; re-discovery of an existing tool does not emit). */
/** @deprecated Sprint 72: use INTERNAL_TOOL_REGISTERED_V2 (InternalEventV2). */
export const INTERNAL_TOOL_REGISTERED_V1 = 'internal.tool.registered.v1';
/** A tool's registry state changed (Sprint 71: status transitions). */
/** @deprecated Sprint 72: use INTERNAL_TOOL_UPDATED_V2 (InternalEventV2). */
export const INTERNAL_TOOL_UPDATED_V1 = 'internal.tool.updated.v1';
/** A tool was deprecated (Sprint 71: its source Bit stopped). */
/** @deprecated Sprint 72: use INTERNAL_TOOL_DEPRECATED_V2 (InternalEventV2). */
export const INTERNAL_TOOL_DEPRECATED_V1 = 'internal.tool.deprecated.v1';
/** A tool's registry row was deleted (admin delete or duplicate cleanup). */
/** @deprecated Sprint 72: use INTERNAL_TOOL_REMOVED_V2 (InternalEventV2). */
export const INTERNAL_TOOL_REMOVED_V1 = 'internal.tool.removed.v1';

export type ToolLifecycleEventType = 'registered' | 'updated' | 'deprecated' | 'removed';

/** Registry status values as carried on the wire (mirrors tool-orchestrator's ToolStatus, D1). */
export type ToolLifecycleStatus = 'active' | 'degraded' | 'deprecated' | 'disabled';

/** What caused the transition. Lets consumers tell lifecycle-driven changes from admin actions. */
export type ToolLifecycleTrigger =
  | 'discovery'           // new tool found by discovery/registration (registered)
  | 'bit.started'         // source Bit (re)started: reactivation (updated)
  | 'bit.stopped'         // source Bit stopped gracefully (deprecated)
  | 'bit.heartbeat'       // degraded Bit heartbeated again: recovery (updated)
  | 'heartbeat.timeout'   // source Bit went silent: degradation (updated)
  | 'admin'               // admin tool action (removed)
  | 'dedupe';             // duplicate-row cleanup (removed)

/**
 * Base shape shared by all tool lifecycle events.
 * @deprecated Sprint 72: v1 is no longer published; the same fields are the payload of ToolLifecycleEventV2.
 */
export interface ToolLifecycleEventV1 {
  v: '1';
  eventType: ToolLifecycleEventType;
  /** Random UUID per published event (consumer dedupe key). */
  eventId: string;
  /**
   * Links the event to its cause: the triggering Bit lifecycle event's correlationId when there is one
   * (e.g. `bit-utility-<instance>-stopped`), otherwise `tool-<eventType>-<eventId>`.
   */
  correlationId: string;
  timestamp: string;            // ISO 8601
  toolId: string;
  /** Source server name (`sourceMetadata.mcpServer.name`), e.g. 'utility'; absent for compositions. */
  origin?: string;
  trigger: ToolLifecycleTrigger;
}

export interface ToolRegisteredEventV1 extends ToolLifecycleEventV1 {
  eventType: 'registered';
  canonicalName: string;
  displayName?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  namespaces: string[];
  /** Registry source type ('mcp' | 'internal' | 'composition'); `name`/`mcpEndpoint` when known. */
  source: { type: string; name?: string; mcpEndpoint?: string };
  status: ToolLifecycleStatus;
  registeredAt: string;         // ISO 8601
  registeredBy: string;         // 'tool-orchestrator'
}

export interface ToolFieldChange {
  field: string;                // Sprint 71: 'status'
  oldValue: unknown;
  newValue: unknown;
}

export interface ToolUpdatedEventV1 extends ToolLifecycleEventV1 {
  eventType: 'updated';
  changes: ToolFieldChange[];   // non-empty
  /** Human/LLM-readable cause, e.g. 'No heartbeat from utility for 95s (timeout 90s)'. */
  reason?: string;
  updatedAt: string;
  updatedBy: string;            // 'tool-orchestrator'
}

export interface ToolDeprecatedEventV1 extends ToolLifecycleEventV1 {
  eventType: 'deprecated';
  reason: string;
  replacementToolId?: string;
  deprecatedAt: string;
  sunsetDate?: string;
}

export interface ToolRemovedEventV1 extends ToolLifecycleEventV1 {
  eventType: 'removed';
  reason: string;               // e.g. 'admin delete', 'duplicate of mcp:foo'
  removedAt: string;
  removedBy: string;            // 'tool-orchestrator' | 'admin'
}

export type AnyToolLifecycleEventV1 =
  | ToolRegisteredEventV1
  | ToolUpdatedEventV1
  | ToolDeprecatedEventV1
  | ToolRemovedEventV1;

const TOOL_LIFECYCLE_EVENT_TYPES: readonly ToolLifecycleEventType[] = ['registered', 'updated', 'deprecated', 'removed'];
const TOOL_LIFECYCLE_TRIGGERS: readonly ToolLifecycleTrigger[] = [
  'discovery', 'bit.started', 'bit.stopped', 'bit.heartbeat', 'heartbeat.timeout', 'admin', 'dedupe',
];
const TOOL_LIFECYCLE_STATUSES: readonly ToolLifecycleStatus[] = ['active', 'degraded', 'deprecated', 'disabled'];

/** Topic for each tool lifecycle event type. @deprecated Sprint 72: use TOOL_LIFECYCLE_TOPICS_V2. */
export const TOOL_LIFECYCLE_TOPICS: Readonly<Record<ToolLifecycleEventType, string>> = {
  registered: INTERNAL_TOOL_REGISTERED_V1,
  updated: INTERNAL_TOOL_UPDATED_V1,
  deprecated: INTERNAL_TOOL_DEPRECATED_V1,
  removed: INTERNAL_TOOL_REMOVED_V1,
};

/**
 * Runtime guard for tool lifecycle payloads; checks base fields plus the per-type required fields.
 * @deprecated Sprint 72: use isToolLifecycleEventV2.
 */
export function isToolLifecycleEventV1(value: unknown): value is AnyToolLifecycleEventV1 {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  const nonEmpty = (x: unknown) => typeof x === 'string' && x.length > 0;
  const base =
    e.v === '1' &&
    TOOL_LIFECYCLE_EVENT_TYPES.includes(e.eventType as ToolLifecycleEventType) &&
    nonEmpty(e.eventId) &&
    nonEmpty(e.correlationId) &&
    nonEmpty(e.timestamp) &&
    nonEmpty(e.toolId) &&
    TOOL_LIFECYCLE_TRIGGERS.includes(e.trigger as ToolLifecycleTrigger) &&
    (e.origin === undefined || nonEmpty(e.origin));
  if (!base) return false;

  switch (e.eventType as ToolLifecycleEventType) {
    case 'registered': {
      const src = e.source as Record<string, unknown> | undefined;
      return (
        nonEmpty(e.canonicalName) &&
        typeof e.description === 'string' &&
        !!e.inputSchema && typeof e.inputSchema === 'object' &&
        Array.isArray(e.namespaces) &&
        !!src && typeof src === 'object' && nonEmpty(src.type) &&
        TOOL_LIFECYCLE_STATUSES.includes(e.status as ToolLifecycleStatus) &&
        nonEmpty(e.registeredAt) &&
        nonEmpty(e.registeredBy)
      );
    }
    case 'updated':
      return (
        Array.isArray(e.changes) &&
        e.changes.length > 0 &&
        e.changes.every((c) => !!c && typeof c === 'object' && nonEmpty((c as Record<string, unknown>).field)) &&
        nonEmpty(e.updatedAt) &&
        nonEmpty(e.updatedBy)
      );
    case 'deprecated':
      return nonEmpty(e.reason) && nonEmpty(e.deprecatedAt);
    case 'removed':
      return nonEmpty(e.reason) && nonEmpty(e.removedAt) && nonEmpty(e.removedBy);
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Sprint 72: External MCP server import (InternalEventV2)
// Plan/decisions: planning/sprint-72-5vrcoa/execution-plan.md (D1, D2, D7, D8, D16, D17, D19)
//
// A client (brat `tool import`, dev MCP `mcp.import`) sends an InternalEventV2 of type
// `mcp.import.requested.v1` as a plain api-gateway frame. event-router's `mcp-import-request` rule
// routes it to tool-orchestrator on INTERNAL_MCP_IMPORT_REQUESTED_V1 (a routing-slip step topic).
// tool-orchestrator answers with `mcp.import.completed.v1` or `mcp.import.failed.v1`: same
// correlationId, ingress, identity and egress, returned to the requester with next() and also
// published as a notification on INTERNAL_MCP_IMPORT_COMPLETED_V1 / INTERNAL_MCP_IMPORT_FAILED_V1.
// Requests never carry secret values: credentials are referenced by name (auth.secretRef, D7).
// Schema: documentation/schemas/mcp-import-event.v1.json.
// ---------------------------------------------------------------------------------------------

/** Routing-slip step topic: event-router delivers import requests to tool-orchestrator here (D19). */
export const INTERNAL_MCP_IMPORT_REQUESTED_V1 = 'internal.mcp.import.requested.v1';
/** Notification: an import or removal finished (also returned to the requester through egress). */
export const INTERNAL_MCP_IMPORT_COMPLETED_V1 = 'internal.mcp.import.completed.v1';
/** Notification: an import or removal was rejected or failed (also returned to the requester). */
export const INTERNAL_MCP_IMPORT_FAILED_V1 = 'internal.mcp.import.failed.v1';

/** InternalEventV2 `type` values of the three import events. */
export const MCP_IMPORT_REQUESTED_TYPE = 'mcp.import.requested.v1';
export const MCP_IMPORT_COMPLETED_TYPE = 'mcp.import.completed.v1';
export const MCP_IMPORT_FAILED_TYPE = 'mcp.import.failed.v1';

/** Annotation kind tool-orchestrator adds to the outcome event (D8). */
export const MCP_IMPORT_RESULT_ANNOTATION_KIND = 'mcp.import.result';

export type McpImportAction = 'import' | 'remove';
/**
 * `streamable-http` is the supported transport; `sse` is accepted as an alias for the same client
 * (the Bits' label). `stdio` is part of the contract but always rejected with UNSUPPORTED_TRANSPORT (D2).
 */
export type McpImportTransport = 'streamable-http' | 'sse' | 'stdio';
export type McpImportClientSource = 'brat-cli' | 'dev-mcp-tool';

/** Payload of `mcp.import.requested.v1` (D1). Unknown fields are rejected by the guard. */
export interface McpImportRequestPayloadV1 {
  /** Default 'import'. 'remove' needs only `serverName` (D9). */
  action?: McpImportAction;
  /** External server name; tool-orchestrator enforces `^ext-[a-z0-9][a-z0-9-]{0,40}$` (D4). */
  serverName: string;
  /** Required for 'import'. */
  transport?: McpImportTransport;
  /** Required for 'import': the server's MCP endpoint (http/https; network policy D3). */
  url?: string;
  /** Bearer credential by reference only: `secretRef` names an EXTERNAL_MCP_* env var (D7). */
  auth?: { type: 'bearer'; secretRef: string };
  options?: {
    /** Only these tool names are imported; others are reported as `skipped`. */
    toolFilter?: string[];
    /** Roles a user needs to use the imported tools (rbac.userRoles.required). */
    requiredRoles?: string[];
    /** Not supported: only `false` is accepted. */
    autoUpdate?: false;
  };
  /** Informational client hint; never used for authorization (D16). */
  client?: { source: McpImportClientSource; version?: string };
}

/**
 * Who asked, derived by tool-orchestrator from the gateway-stamped `ingress.principal` (D15/D16) and
 * the connection identity. Never taken from the request payload.
 */
export interface McpImportRequestedBy {
  /** Token owner from ingress.principal.uid; 'anonymous' when the connection had no valid token. */
  principal: string;
  /** The connection's routing/display id (identity.external.id), e.g. 'brat-dev-mcp:chat'. */
  connectionUserId: string;
  clientSource?: McpImportClientSource;
}

export type McpImportToolStatus = 'registered' | 'updated' | 'skipped' | 'removed';

export interface McpImportToolResult {
  /** Tool name as the external server reports it. */
  name: string;
  /** Name the tool is exposed under (`external.<server>.<tool>`, D5); absent for skipped tools. */
  exposedName?: string;
  status: McpImportToolStatus;
  /** Why a tool was skipped or removed (e.g. 'not in toolFilter', 'invalid inputSchema'). */
  reason?: string;
}

/** Payload of `mcp.import.completed.v1` (D1). */
export interface McpImportCompletedPayloadV1 {
  action: McpImportAction;
  serverName: string;
  tools: McpImportToolResult[];
  summary: { registered: number; updated: number; skipped: number; removed: number };
  requestedBy: McpImportRequestedBy;
}

export const MCP_IMPORT_ERROR_CODES = [
  'INVALID_REQUEST',
  'FORBIDDEN',
  'EXPIRED',
  'UNSUPPORTED_TRANSPORT',
  'URL_NOT_ALLOWED',
  'NAME_CONFLICT',
  'SECRET_NOT_FOUND',
  'CONNECTION_FAILED',
  'TIMEOUT',
  'NO_TOOLS_MATCHED',
  'TOO_MANY_TOOLS',
  'NOT_FOUND',
  'NOT_EXTERNAL',
  'INTERNAL_ERROR',
] as const;

export type McpImportErrorCode = (typeof MCP_IMPORT_ERROR_CODES)[number];

/** Payload of `mcp.import.failed.v1` (D1). */
export interface McpImportFailedPayloadV1 {
  action: McpImportAction;
  /** Empty when the request carried no usable server name (INVALID_REQUEST). */
  serverName: string;
  error: { code: McpImportErrorCode; message: string };
  requestedBy: McpImportRequestedBy;
}

export type McpImportRequestedEvent = InternalEventV2 & {
  type: typeof MCP_IMPORT_REQUESTED_TYPE;
  payload: McpImportRequestPayloadV1;
};
export type McpImportCompletedEvent = InternalEventV2 & {
  type: typeof MCP_IMPORT_COMPLETED_TYPE;
  payload: McpImportCompletedPayloadV1;
};
export type McpImportFailedEvent = InternalEventV2 & {
  type: typeof MCP_IMPORT_FAILED_TYPE;
  payload: McpImportFailedPayloadV1;
};

/** Size caps the request guard enforces (also stated in the JSON schema). */
export const MCP_IMPORT_LIMITS = {
  serverNameMaxLength: 64,
  urlMaxLength: 2048,
  listMaxItems: 256,
  listItemMaxLength: 256,
  secretRefMaxLength: 128,
  versionMaxLength: 64,
} as const;

export type McpImportValidation<T> = { ok: true; value: T } | { ok: false; reason: string };

const MCP_IMPORT_ACTIONS: readonly McpImportAction[] = ['import', 'remove'];
const MCP_IMPORT_TRANSPORTS: readonly McpImportTransport[] = ['streamable-http', 'sse', 'stdio'];
const MCP_IMPORT_CLIENT_SOURCES: readonly McpImportClientSource[] = ['brat-cli', 'dev-mcp-tool'];
const MCP_IMPORT_TOOL_STATUSES: readonly McpImportToolStatus[] = ['registered', 'updated', 'skipped', 'removed'];

/** Fields that would let a request run commands or inject credentials or headers (D2, D7). */
const MCP_IMPORT_FORBIDDEN_FIELDS = ['command', 'args', 'env', 'headers', 'connectionConfig'] as const;
const MCP_IMPORT_REQUEST_FIELDS = ['action', 'serverName', 'transport', 'url', 'auth', 'options', 'client'];

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

function nonEmptyString(x: unknown, maxLength = Infinity): x is string {
  return typeof x === 'string' && x.trim().length > 0 && x.length <= maxLength;
}

function unknownKeys(obj: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(obj).filter((k) => !allowed.includes(k));
}

function checkStringList(x: unknown, field: string): string | null {
  if (x === undefined) return null;
  if (!Array.isArray(x)) return `${field} must be an array of strings`;
  if (x.length > MCP_IMPORT_LIMITS.listMaxItems) return `${field} has more than ${MCP_IMPORT_LIMITS.listMaxItems} entries`;
  if (!x.every((s) => nonEmptyString(s, MCP_IMPORT_LIMITS.listItemMaxLength))) {
    return `${field} entries must be non-empty strings of at most ${MCP_IMPORT_LIMITS.listItemMaxLength} characters`;
  }
  return null;
}

/**
 * Validates the payload of `mcp.import.requested.v1` (shape only; naming, network and secret policy
 * are tool-orchestrator's, D3–D7). Rejects forbidden fields (command, args, env, headers,
 * connectionConfig), `autoUpdate: true`, a client-declared `requestedBy`, and any other unknown field.
 * On success returns the payload with `action` defaulted to 'import'.
 */
export function validateMcpImportRequestPayload(value: unknown): McpImportValidation<McpImportRequestPayloadV1> {
  if (!isPlainObject(value)) return { ok: false, reason: 'payload must be an object' };
  const p = value;

  for (const field of MCP_IMPORT_FORBIDDEN_FIELDS) {
    if (field in p) return { ok: false, reason: `field '${field}' is not allowed (remote HTTP servers only; credentials by secretRef)` };
  }
  if ('requestedBy' in p) return { ok: false, reason: "field 'requestedBy' is not allowed (derived from the gateway principal)" };
  if ('autoUpdate' in p) return { ok: false, reason: "field 'autoUpdate' is not supported" };
  const extra = unknownKeys(p, MCP_IMPORT_REQUEST_FIELDS);
  if (extra.length > 0) return { ok: false, reason: `unknown field(s): ${extra.join(', ')}` };

  const action = (p.action ?? 'import') as McpImportAction;
  if (!MCP_IMPORT_ACTIONS.includes(action)) return { ok: false, reason: "action must be 'import' or 'remove'" };
  if (!nonEmptyString(p.serverName, MCP_IMPORT_LIMITS.serverNameMaxLength)) {
    return { ok: false, reason: `serverName must be a non-empty string of at most ${MCP_IMPORT_LIMITS.serverNameMaxLength} characters` };
  }

  if (p.transport !== undefined && !MCP_IMPORT_TRANSPORTS.includes(p.transport as McpImportTransport)) {
    return { ok: false, reason: "transport must be 'streamable-http', 'sse' or 'stdio'" };
  }
  if (p.url !== undefined && !nonEmptyString(p.url, MCP_IMPORT_LIMITS.urlMaxLength)) {
    return { ok: false, reason: `url must be a non-empty string of at most ${MCP_IMPORT_LIMITS.urlMaxLength} characters` };
  }
  if (action === 'import') {
    if (p.transport === undefined) return { ok: false, reason: 'transport is required for import' };
    if (p.url === undefined) return { ok: false, reason: 'url is required for import' };
  }

  if (p.auth !== undefined) {
    if (!isPlainObject(p.auth)) return { ok: false, reason: 'auth must be an object' };
    const authExtra = unknownKeys(p.auth, ['type', 'secretRef']);
    if (authExtra.length > 0) return { ok: false, reason: `auth only accepts type and secretRef (got ${authExtra.join(', ')}); secret values are never sent` };
    if (p.auth.type !== 'bearer') return { ok: false, reason: "auth.type must be 'bearer'" };
    if (!nonEmptyString(p.auth.secretRef, MCP_IMPORT_LIMITS.secretRefMaxLength)) {
      return { ok: false, reason: 'auth.secretRef must be a non-empty string' };
    }
  }

  if (p.options !== undefined) {
    if (!isPlainObject(p.options)) return { ok: false, reason: 'options must be an object' };
    const o = p.options;
    for (const field of MCP_IMPORT_FORBIDDEN_FIELDS) {
      if (field in o) return { ok: false, reason: `options.${field} is not allowed` };
    }
    const optExtra = unknownKeys(o, ['toolFilter', 'requiredRoles', 'autoUpdate']);
    if (optExtra.length > 0) return { ok: false, reason: `unknown option(s): ${optExtra.join(', ')}` };
    if (o.autoUpdate !== undefined && o.autoUpdate !== false) return { ok: false, reason: 'options.autoUpdate: true is not supported' };
    const listError = checkStringList(o.toolFilter, 'options.toolFilter') ?? checkStringList(o.requiredRoles, 'options.requiredRoles');
    if (listError) return { ok: false, reason: listError };
  }

  if (p.client !== undefined) {
    if (!isPlainObject(p.client)) return { ok: false, reason: 'client must be an object' };
    const clientExtra = unknownKeys(p.client, ['source', 'version']);
    if (clientExtra.length > 0) return { ok: false, reason: `unknown client field(s): ${clientExtra.join(', ')}` };
    if (!MCP_IMPORT_CLIENT_SOURCES.includes(p.client.source as McpImportClientSource)) {
      return { ok: false, reason: "client.source must be 'brat-cli' or 'dev-mcp-tool'" };
    }
    if (p.client.version !== undefined && !nonEmptyString(p.client.version, MCP_IMPORT_LIMITS.versionMaxLength)) {
      return { ok: false, reason: 'client.version must be a short non-empty string' };
    }
  }

  return { ok: true, value: { ...(p as unknown as McpImportRequestPayloadV1), action } };
}

export function isMcpImportRequestPayloadV1(value: unknown): value is McpImportRequestPayloadV1 {
  return validateMcpImportRequestPayload(value).ok;
}

/**
 * Structural check of the InternalEventV2 envelope fields the import flow relies on: v '2',
 * correlationId, type, ingress, identity.external, egress and routing. Unknown extra fields are allowed.
 */
export function isInternalEventV2Envelope(value: unknown): value is InternalEventV2 {
  if (!isPlainObject(value)) return false;
  const e = value;
  const ingress = e.ingress;
  const identity = e.identity;
  const egress = e.egress;
  const routing = e.routing;
  return (
    e.v === '2' &&
    nonEmptyString(e.correlationId) &&
    nonEmptyString(e.type) &&
    isPlainObject(ingress) && nonEmptyString(ingress.ingressAt) && nonEmptyString(ingress.source) && nonEmptyString(ingress.connector) &&
    isPlainObject(identity) && isPlainObject(identity.external) &&
    nonEmptyString(identity.external.id) && nonEmptyString(identity.external.platform) &&
    isPlainObject(egress) && typeof egress.destination === 'string' && nonEmptyString(egress.connector) &&
    isPlainObject(routing) && nonEmptyString(routing.stage) && Array.isArray(routing.slip) && Array.isArray(routing.history)
  );
}

function isRequestedBy(x: unknown): x is McpImportRequestedBy {
  return (
    isPlainObject(x) &&
    nonEmptyString(x.principal) &&
    nonEmptyString(x.connectionUserId) &&
    (x.clientSource === undefined || MCP_IMPORT_CLIENT_SOURCES.includes(x.clientSource as McpImportClientSource))
  );
}

function isCount(x: unknown): boolean {
  return typeof x === 'number' && Number.isInteger(x) && x >= 0;
}

/** Validates the payload of `mcp.import.completed.v1`. */
export function isMcpImportCompletedPayloadV1(value: unknown): value is McpImportCompletedPayloadV1 {
  if (!isPlainObject(value)) return false;
  const p = value;
  const s = p.summary;
  return (
    MCP_IMPORT_ACTIONS.includes(p.action as McpImportAction) &&
    nonEmptyString(p.serverName) &&
    Array.isArray(p.tools) &&
    p.tools.every((t) =>
      isPlainObject(t) &&
      nonEmptyString(t.name) &&
      (t.exposedName === undefined || nonEmptyString(t.exposedName)) &&
      MCP_IMPORT_TOOL_STATUSES.includes(t.status as McpImportToolStatus) &&
      (t.reason === undefined || typeof t.reason === 'string')) &&
    isPlainObject(s) && isCount(s.registered) && isCount(s.updated) && isCount(s.skipped) && isCount(s.removed) &&
    isRequestedBy(p.requestedBy)
  );
}

/** Validates the payload of `mcp.import.failed.v1`. */
export function isMcpImportFailedPayloadV1(value: unknown): value is McpImportFailedPayloadV1 {
  if (!isPlainObject(value)) return false;
  const p = value;
  const err = p.error;
  return (
    MCP_IMPORT_ACTIONS.includes(p.action as McpImportAction) &&
    typeof p.serverName === 'string' &&
    isPlainObject(err) &&
    MCP_IMPORT_ERROR_CODES.includes(err.code as McpImportErrorCode) &&
    nonEmptyString(err.message) &&
    isRequestedBy(p.requestedBy)
  );
}

/** InternalEventV2 envelope carrying a valid `mcp.import.requested.v1` payload. */
export function isMcpImportRequestedEvent(value: unknown): value is McpImportRequestedEvent {
  return isInternalEventV2Envelope(value) && value.type === MCP_IMPORT_REQUESTED_TYPE && isMcpImportRequestPayloadV1(value.payload);
}

/** InternalEventV2 envelope carrying a valid `mcp.import.completed.v1` payload. */
export function isMcpImportCompletedEvent(value: unknown): value is McpImportCompletedEvent {
  return isInternalEventV2Envelope(value) && value.type === MCP_IMPORT_COMPLETED_TYPE && isMcpImportCompletedPayloadV1(value.payload);
}

/** InternalEventV2 envelope carrying a valid `mcp.import.failed.v1` payload. */
export function isMcpImportFailedEvent(value: unknown): value is McpImportFailedEvent {
  return isInternalEventV2Envelope(value) && value.type === MCP_IMPORT_FAILED_TYPE && isMcpImportFailedPayloadV1(value.payload);
}

// ---------------------------------------------------------------------------------------------
// Sprint 72: Tool lifecycle events v2 (InternalEventV2)
// Plan/decisions: planning/sprint-72-5vrcoa/execution-plan.md D18 (replaces the Sprint 71 v1 events)
//
// tool-orchestrator's ToolEventPublisher publishes one InternalEventV2 per tool on
// internal.tool.{registered,updated,deprecated,removed}.v2 with `type` 'tool.<eventType>.v2', after the
// registry write succeeds, gated by tool.lifecycle.events.enabled, fail-open (Sprint 71 rules unchanged).
// - payload: the Sprint 71 body (eventType, eventId, toolId, origin?, trigger, per-type fields);
// - correlationId: the cause's (Bit lifecycle event, heartbeat timeout or import request), otherwise
//   `tool-<eventType>-<eventId>`. Several events can share one correlationId, so the bus attribute
//   `idempotencyKey` is the payload's eventId (consumer dedupe must not collapse a batch);
// - the Sprint 71 `timestamp` is `ingress.ingressAt`;
// - envelope: the service-event convention (src/common/events/service-event.ts).
// Schema: documentation/schemas/tool-lifecycle-event.v2.json.
// ---------------------------------------------------------------------------------------------

export const INTERNAL_TOOL_REGISTERED_V2 = 'internal.tool.registered.v2';
export const INTERNAL_TOOL_UPDATED_V2 = 'internal.tool.updated.v2';
export const INTERNAL_TOOL_DEPRECATED_V2 = 'internal.tool.deprecated.v2';
export const INTERNAL_TOOL_REMOVED_V2 = 'internal.tool.removed.v2';

/** Topic for each tool lifecycle event type (v2). */
export const TOOL_LIFECYCLE_TOPICS_V2: Readonly<Record<ToolLifecycleEventType, string>> = {
  registered: INTERNAL_TOOL_REGISTERED_V2,
  updated: INTERNAL_TOOL_UPDATED_V2,
  deprecated: INTERNAL_TOOL_DEPRECATED_V2,
  removed: INTERNAL_TOOL_REMOVED_V2,
};

export type ToolLifecycleEventTypeV2 = `tool.${ToolLifecycleEventType}.v2`;

/** InternalEventV2 `type` for each tool lifecycle event type. */
export const TOOL_LIFECYCLE_EVENT_TYPES_V2: Readonly<Record<ToolLifecycleEventType, ToolLifecycleEventTypeV2>> = {
  registered: 'tool.registered.v2',
  updated: 'tool.updated.v2',
  deprecated: 'tool.deprecated.v2',
  removed: 'tool.removed.v2',
};

/**
 * What caused the transition (v2). Sprint 71 triggers plus the Sprint 72 import triggers:
 * `import` (tool registered, updated or removed by an import request), `external.unreachable`
 * (probe failures degraded an imported server's tools) and `external.recovered` (probe success).
 */
export type ToolLifecycleTriggerV2 = ToolLifecycleTrigger | 'import' | 'external.unreachable' | 'external.recovered';

type ToolEventEnvelopeFields = 'v' | 'correlationId' | 'timestamp' | 'trigger';

export type ToolRegisteredPayloadV2 = Omit<ToolRegisteredEventV1, ToolEventEnvelopeFields> & { trigger: ToolLifecycleTriggerV2 };
export type ToolUpdatedPayloadV2 = Omit<ToolUpdatedEventV1, ToolEventEnvelopeFields> & { trigger: ToolLifecycleTriggerV2 };
export type ToolDeprecatedPayloadV2 = Omit<ToolDeprecatedEventV1, ToolEventEnvelopeFields> & { trigger: ToolLifecycleTriggerV2 };
export type ToolRemovedPayloadV2 = Omit<ToolRemovedEventV1, ToolEventEnvelopeFields> & { trigger: ToolLifecycleTriggerV2 };

export type AnyToolLifecyclePayloadV2 =
  | ToolRegisteredPayloadV2
  | ToolUpdatedPayloadV2
  | ToolDeprecatedPayloadV2
  | ToolRemovedPayloadV2;

/** A tool lifecycle event as published on internal.tool.*.v2. */
export type ToolLifecycleEventV2<P extends AnyToolLifecyclePayloadV2 = AnyToolLifecyclePayloadV2> = InternalEventV2 & {
  type: ToolLifecycleEventTypeV2;
  payload: P;
};

const TOOL_LIFECYCLE_TRIGGERS_V2: readonly ToolLifecycleTriggerV2[] = [
  ...TOOL_LIFECYCLE_TRIGGERS, 'import', 'external.unreachable', 'external.recovered',
];

/**
 * Validates a v2 tool lifecycle payload: the Sprint 71 per-type rules (via the v1 guard on an equivalent
 * body) with the v2 trigger set.
 */
export function isToolLifecyclePayloadV2(value: unknown): value is AnyToolLifecyclePayloadV2 {
  if (!isPlainObject(value)) return false;
  if ('v' in value || 'correlationId' in value || 'timestamp' in value) return false; // envelope fields live on the event
  if (!TOOL_LIFECYCLE_TRIGGERS_V2.includes(value.trigger as ToolLifecycleTriggerV2)) return false;
  // Reuse the per-type checks: a v1-shaped copy with placeholder envelope fields and a v1 trigger.
  return isToolLifecycleEventV1({ ...value, v: '1', correlationId: 'x', timestamp: 'x', trigger: 'discovery' });
}

/** InternalEventV2 envelope carrying a valid tool lifecycle payload whose type matches its eventType. */
export function isToolLifecycleEventV2(value: unknown): value is ToolLifecycleEventV2 {
  if (!isInternalEventV2Envelope(value) || !isToolLifecyclePayloadV2(value.payload)) return false;
  const payload = value.payload as AnyToolLifecyclePayloadV2;
  return value.type === TOOL_LIFECYCLE_EVENT_TYPES_V2[payload.eventType] && nonEmptyString(value.ingress.ingressAt) &&
    !Number.isNaN(Date.parse(value.ingress.ingressAt));
}
