# Sprint 75: Tool Workbench Phase 1 — Technical Architecture

**Sprint**: sprint-75-nblegy
**Date**: 2026-12-11
**Status**: Architecture approved by the human on 2026-12-11 (§1, H10–H14). No implementation before an approved `execution-plan.md` (AGENTS.md §2.4)
**Branch**: feature/sprint-75-nblegy-sprint-75-tool-management-ui-t
**Requirements**: `planning/sprint-75-nblegy/phase1.yaml` (UI Intent Specification `bitbrat.tool-workbench.phase-1`); format reference `planning/ui_req.yaml`
**Audience**: the LLM coding agent that implements this sprint

## Executive Summary

Phase 1 lets an operator, or an agent acting for one, see how registry tools appear to a consumer of tool-orchestrator: find a tool, compare what two discovery configurations advertise, inspect the source of a difference, and hand the same inquiry to someone else.

The sprint builds five things:

1. **`admin-ui`**, a new Bit. It serves the platform's first web application and one read API. The tool workbench is its first module; later admin screens are added as further modules.
2. **A web application** (React, Vite, TypeScript) with three views: catalog, comparison, inspector. All inquiry state lives in the URL, so a link reproduces the inquiry.
3. **An agent interface**: four tools in the `bitbrat-dev` MCP server that call the same read API with the agent's own token.
4. **Operator sign-in** through the existing `oauth-flow` Bit, extended with login routes for Twitch and Discord.
5. **tool-orchestrator changes**: one shared module that builds advertised names for both serving paths, the registry ID carried on every advertised tool (`_meta`), an explanation read, and fixes for four anomalies found during research.

**Core principles**:

1. **One implementation, two interfaces.** Browser and agent call the same HTTP API. No comparison, matching or filtering logic exists only in the web application.
2. **Observation is not simulation.** A comparison is built from real MCP `tools/list` calls against tool-orchestrator endpoints, each with its time and completion state.
3. **Identity needs evidence.** Two spellings are grouped only when tool-orchestrator itself asserts the registry ID. Everything else stays an unresolved name.
4. **Say "unknown" when it is unknown.** Absence is reported only when the relevant capture completed. A cause is shown only when tool-orchestrator supplies it.
5. **Read-only.** Phase 1 changes no registry data through the workbench.

---

## Table of Contents

0. [How to Use This Document](#0-how-to-use-this-document)
1. [Decisions From the Human](#1-decisions-from-the-human)
2. [Current State](#2-current-state)
3. [Architecture Overview](#3-architecture-overview)
4. [Contracts](#4-contracts)
5. [tool-orchestrator Changes](#5-tool-orchestrator-changes)
6. [The admin-ui Bit](#6-the-admin-ui-bit)
7. [Authentication and Authorization](#7-authentication-and-authorization)
8. [Web Application](#8-web-application)
9. [Agent Interface](#9-agent-interface)
10. [Configuration, Build and Deployment](#10-configuration-build-and-deployment)
11. [Testing and Validation](#11-testing-and-validation)
12. [Work Packages](#12-work-packages)
13. [Decision Record](#13-decision-record)
14. [Gaps, Risks, Open Items and Follow-ups](#14-gaps-risks-open-items-and-follow-ups)

---

## 0. How to Use This Document

| Marker | Meaning |
|---|---|
| **MUST** | Required. Comes from the UI Intent Specification, the human's decisions (§1), or a platform rule (CLAUDE.md, AGENTS.md). |
| **SHOULD** | Preferred. Deviate only with a reason, and record it in §13. |
| **VERIFY** | A fact this design depends on that was read in code or data but not executed. Check it before building on it. If it is false, stop and record the conflict in `request-log.md`. |
| `D-n` | A design decision, listed in §13. |
| `WP-n` | A work package, listed in §12. |

Rules for the implementing agent:

- Write `execution-plan.md` and `backlog.yaml` from §12 and get them approved before any code change (AGENTS.md §2.4).
- Names of files, routes, tools, parameters and environment variables in this document are the contract between work packages. Change one only by updating this document in the same commit.
- Do not import from `./deprecated`. Do not create a pull request; the human opens it.
- Staging is shared. Reading is allowed. Ask the human before any deploy, migration, flag change or container stop on staging, and run `gcloud auth print-access-token >/dev/null; echo $?` before asking.
- The validation target is `staging` only (human direction, REQ-007; the local stack was tried and is not used). Do not use agent-dev contexts for this sprint (approved assumption; they are unreliable). Wherever this document says a check runs "on local", read "on staging"; the execution plan and backlog state which evidence is a test and which is a staging walk.
- Line numbers in this document refer to base commit `42646efd`.

---

## 1. Decisions From the Human

Recorded from the 2026-12-11 exchange (`request-log.md`, Requests 2 to 4).

| # | Question | Decision |
|---|---|---|
| H1 | Where the workbench runs | A generic `admin-ui` Bit. The tool workbench is its first module; other admin UI needs follow. |
| H2 | Human sign-in | Reuse the existing OAuth flow; rely for now on Twitch or Discord authentication. |
| H3 | Authorization granularity | One coarse read permission that sees the whole registry of the environment. |
| H4 | Which LLMs get the toolset | Operator and coding agents only, through `bitbrat-dev` MCP tools that call the same read API with the agent's own token. Not offered to the chat LLM. |
| H5 | What a "configuration" is | Root, a namespace list, or "llm-bot as deployed" read from the running llm-bot. No saved configurations. |
| H6 | Registry ID on `tools/list` | Approved: each advertised tool carries its registry ID in `_meta`, and both serving paths build names in one shared module. |
| H7 | Anomalies found in research | Fix them in this sprint. |
| H8 | Frontend stack | React, Vite, TypeScript as an isolated package, built into static files and served by the Bit. No component library was requested. |
| H9 | Depth of "spelled on the wire" | Compare what tool-orchestrator endpoints advertise. llm-bot's derived spellings are a later phase. |

Approved assumptions:

- One environment per inquiry. No cross-environment comparison.
- Observations are live and not stored. A share link holds configuration references, filters and selection; the recipient re-observes.
- An endpoint is this environment's tool-orchestrator root or a valid namespace path, never a free-form URL.
- Phase 1 is read-only.
- Validation target: `staging` only (amended in REQ-007; was `local` and `staging`).

Decisions given with the approval of this document (2026-12-11):

| # | Subject | Decision |
|---|---|---|
| H10 | Browser-facing host of oauth-flow and admin-ui on staging | `staging.bitbrat.lan`. The human states sign-in will work through this host. Concrete values are in §10.3. |
| H11 | Root order (§5.3) | Confirmed: admin, then domain, then platform, under the same cap. |
| H12 | First operator | `twitch:91960688`, set in `ADMIN_UI_OPERATORS` on staging. |
| H13 | Role name for the role-to-permission map | `admin`. |
| H14 | Staging writes | Approved: apply migration 036 (§5.5) and grant `tool:inspect` to the agent token (§9). Both are done in their work packages, under the conditions in §11.3. |

---

## 2. Current State

Read in code at base commit `42646efd` unless marked otherwise.

### 2.1 Serving paths in tool-orchestrator

| Fact | Where |
|---|---|
| Root `/mcp` is served by the base class route (`app.all("/mcp")`), which calls the overridden `getMcpServer()`. The service's own `POST /mcp` handler in `setupNamespaceMcpRoutes()` is never reached. | `src/common/base-server.ts:2622`, `src/apps/tool-orchestrator-service.ts:1526`, `:680-700` |
| `/mcp/<namespace>` is served by `getMcpServerForNamespaces()`; a path includes its sub-namespaces. | `src/apps/tool-orchestrator-service.ts:709-762`, `:1945-2100` |
| Advertised name = every entry of `tool.namespaces` joined by `.`, then `.`, then `canonicalName`. Example from a test: `platform/admin.platform.bit.health`. | `:1629-1633`, `:2041-2045`, `__tests__/mcp-namespace-endpoints.test.ts:129-131` |
| Only root shortens names over 128 characters (abbreviate namespaces, then truncate and append a hash of the tool ID). | `:1639-1690` |
| Only root has a cap (`MCP_MAX_TOOLS_LIST`, default 200). Order: admin tools (`tool.*`, `model.*`, `composition.*`), then all `bit.*` tools uncapped, then domain tools in whatever room is left. | `:1535-1561` |
| Only root appends the orchestrator's own tools (`tool.list`, `composition.get`, `bit.*`, …) under bare, sanitised names. | `:1806-1890` |
| Served tools: status `active`, `degraded`, or deprecated because the Bit stopped. | `modules/lifecycle/tool-status-policy.ts` (`isServableTool`) |
| A namespace endpoint with zero tools declares no tools capability, so `tools/list` can answer JSON-RPC `-32601`. | `:2013-2016`; noted in `src/common/profiles/mcp-client-profile.ts:186-188` |
| Both endpoint kinds check `MCP_AUTH_TOKEN` (header `x-mcp-token`, `?token=`, or `Authorization: Bearer`) when the variable is set. | `src/common/base-server.ts:2580-2603` |
| `registerTool` in MCP SDK 2.0 accepts `_meta?: Record<string, unknown>`. | `node_modules/@modelcontextprotocol/server/dist/createMcpHandler-*.d.mts` |

### 2.2 Registry and compositions

| Fact | Where |
|---|---|
| Row type `ToolRegistryDocument`: `id`, `canonicalName`, `description?`, `source` (`internal`, `mcp`, `composition`), `sourceMetadata`, `inputSchema`, `outputSchema?`, `rbac`, `config`, `health`, `status`, `tags`, `namespaces?`, `lifecycle?`, timestamps. | `src/apps/tool-orchestrator-service/modules/types/tool-registry-document.ts` |
| `tool.list` filters by `source`, `status`, `category`, `tags` only. No text search, namespace filter or paging. It returns full rows. | `src/apps/tool-orchestrator-service.ts:814-838` |
| `tool.get({ toolId })` returns one row. `composition.get({ name, version? })` returns a compiled definition (`metadata`, `spec.steps`, `dependencies`). | `:843-866`, `:2351`, `src/common/composition/types.ts:417-438` |
| A composition step's `call` holds a registry ID (`mcp:get_state` in `examples/compositions/grockle.yaml`). | `examples/compositions/grockle.yaml` |
| `ToolRegistry.registerTool` throws when another row has the same `canonicalName` (`findDuplicates`). | `modules/registry/tool-registry.ts:52-66`, `:338-343` |
| `ToolRegistry.importFromBit` writes `namespaces: [originServer]` without validation. No production code calls it (**VERIFY** with a repo-wide search). Confirmed in BL-002: only the definitions in `tool-registry.ts`, `in-memory-tool-registry.ts` and `interfaces.ts`. | `modules/registry/tool-registry.ts:516-690` |
| `ToolGateway` executes `internal` tools from a private `internalTools` map that holds one handler. | `modules/gateway/tool-gateway.ts:150`, `:186-200`, `:751-790` |

### 2.3 Staging data (one read of `platform_tool_registry`, 2026-12-11, 259 rows)

| Observation | Consequence |
|---|---|
| 204 rows are `bit.*`; 55 are domain tools. | With the default cap, root advertises all 204 `bit.*` rows and no domain tool. Whether staging overrides `MCP_MAX_TOOLS_LIST` was not checked. |
| 190 rows share a canonical name with another row. | The registry ID is the only identity. Canonical name is display data. |
| No row belongs to tool-orchestrator itself. | Root advertises about 30 names with no registry identity. |
| 258 rows have exactly one namespace, the origin Bit's name (`utility`, `llm-bot`, …). These came from a Sprint 68 SQL update, not from current code. | New rows get heuristic namespaces (`platform/admin`, `domain`, …) from `assignNamespaces`. Two conventions coexist (follow-up F2). |
| Two rows have namespace `Tavily Web Search`. | Not a valid namespace path; no namespace endpoint can serve them, and their advertised name contains spaces. |
| One composition (`grockle`, five namespaces). Longest advertised name: 72 characters. | The 128-character rule is not exercised by current data. |
| No row has `outputSchema`. No row has a required role. | The inspector shows "not recorded" for both on current data. |
| Staging llm-bot uses `TOOL_ORCHESTRATOR_NAMESPACES: utility,image-gen-mcp,domain,creative/image` (from saved notes, 2026-12-08; the overlay is untracked). | "llm-bot as deployed" has four namespace endpoints on staging. |

### 2.4 Browser and identity infrastructure

| Fact | Where |
|---|---|
| The repository has no frontend code, `express.static`, CORS, cookie or session handling. | repo-wide search |
| The only caller identity is a bearer token checked against table `api_tokens` (ID = SHA-256 of the token; `permissions` JSONB column; 5-minute cache). | `src/services/api-gateway/auth.ts`, `migrations/005_api_tokens_permissions.sql` |
| Existing permission strings: `event:inject`, `mcp:import`. | `src/services/api-gateway/ingress.ts:165`, `modules/import/mcp-import-handler.ts:59` |
| `oauth-flow` obtains integration tokens. Its callback stores the token under `<provider>:<identity>` and returns JSON. It never returns who signed in, has no hand-off, and accepts any `:identity`. | `src/services/oauth/routes.ts:29-100`, `auth-token-store.ts:105-110` |
| Twitch: the user ID is read from the validate endpoint; the login name is dropped. Discord: no call to `/users/@me`. | `src/services/twitch-oauth.ts:152-161`, `src/services/oauth/providers/discord-adapter.ts:96-108` |
| `TwitchAdapter.getAuthorizeUrl` falls back to the broad default scopes when `scopes` is empty. | `src/services/oauth/providers/twitch-adapter.ts:66` |
| Platform users: table `auth_users`, ID `<provider>:<external id>`, field `roles: string[]`, `status`. No `admin` or `operator` role is defined. Roles change through chat enrichment or the auth Bit's `update_user` tool. | `src/services/auth/user-repo.ts:6-40`, `:278`, `src/apps/auth-service.ts:217-529` |
| llm-bot reports its tool provider connections at `GET /_debug/mcp` (`servers` keyed by server name: `tool-orchestrator` or `tool-orchestrator:<namespace>`). | `src/apps/llm-bot-service.ts:191-200`, `src/common/mcp/namespace-endpoints.ts` |
| The dev MCP resolves only the api-gateway URL for a context. | `tools/brat/src/context/context-resolver.ts:260-297`, `gateway-discovery.ts` |

---

## 3. Architecture Overview

### 3.1 Components

```text
 Browser (operator)                     Coding agent (Claude Code, etc.)
   │  session cookie                        │  stdio
   ▼                                        ▼
 ┌──────────────────────────┐        ┌──────────────────────────────┐
 │ Web app (static files)   │        │ bitbrat-dev MCP server       │
 │ web/admin-ui             │        │ tools.catalog / tools.compare│
 └────────────┬─────────────┘        │ tools.inspect / tools.explain│
              │ same origin          └───────────────┬──────────────┘
              ▼                                      │ Authorization: Bearer <api token>
 ┌───────────────────────────────────────────────────▼──────────────┐
 │ admin-ui Bit                                                     │
 │  /auth/*            sign-in, session                             │
 │  /api/v1/session    who am I, which modules                      │
 │  /api/v1/tools/*    tool workbench module (catalog, comparison,  │
 │                     inspection, explanation, configurations)     │
 │  /*                 static files + SPA fallback                  │
 └───┬──────────────────────┬───────────────────┬───────────────┬───┘
     │ MCP tools/list       │ MCP tools/call    │ HTTP GET      │ read
     │ (observation)        │ tool.list,        │ /_debug/mcp   │
     ▼                      ▼ tool.get, …       ▼               ▼
 ┌──────────────────────────────────┐   ┌──────────┐   ┌─────────────────┐
 │ tool-orchestrator                │   │ llm-bot  │   │ PostgreSQL      │
 │  /mcp            (root)          │   └──────────┘   │ api_tokens      │
 │  /mcp/<namespace>                │                  │ auth_users      │
 └──────────────────────────────────┘                  └─────────────────┘

 Sign-in:  Browser ──► admin-ui /auth/login/<provider> ──► oauth-flow /oauth/login/<provider>/start
           ──► Twitch or Discord ──► oauth-flow /oauth/login/<provider>/callback
           ──► admin-ui /auth/callback (signed assertion) ──► session cookie
```

### 3.2 Responsibilities

| Component | Owns | Does not own |
|---|---|---|
| tool-orchestrator | Registry, advertised-name construction, identity assertion (`_meta`), explanation of why a tool is or is not advertised | Comparison, sessions, HTML |
| admin-ui Bit | Sessions and permission checks, configuration resolution, observation of endpoints, comparison, inspection assembly, static files | Registry data, name construction, any registry write |
| Web application | Presentation, URL state, navigation | Matching, filtering rules, authorization decisions |
| bitbrat-dev MCP tools | Context-to-URL resolution, passing parameters and the agent's token | Any logic beyond parameter mapping and output trimming |
| oauth-flow | The OAuth exchange with Twitch and Discord; issuing a short-lived login assertion | Sessions, permissions |

### 3.3 Flow of a comparison

1. The caller sends two configuration references (§4.2).
2. admin-ui resolves each to a list of endpoint references. `consumer:llm-bot` is resolved from llm-bot's `/_debug/mcp`.
3. admin-ui observes every distinct endpoint once, in parallel: MCP `initialize`, then `tools/list` to the last page. Each observation records time and state.
4. For each advertised tool, admin-ui reads the identity assertion from `_meta` and checks it against a `tool.list` snapshot.
5. A pure function builds comparison rows (§4.6).
6. The response carries both sides' resolved configurations, every observation's metadata, and the rows.

---

## 4. Contracts

Shared types and codecs live in `src/types/tool-workbench.ts` (Zod schemas plus inferred types, no Node-only imports) so the Bit, the dev MCP tools and the web application use one definition. **MUST**: the web application imports this file through a Vite alias; it does not redeclare these shapes.

### 4.1 Endpoint reference

A string. Grammar:

```text
endpoint-ref  = "root" / "ns:" namespace-path
namespace-path = segment *( "/" segment )       ; segment = 1*( a-z / 0-9 / "-" )
```

- `root` is `<base>/mcp`. `ns:domain/creative` is `<base>/mcp/domain/creative`.
- `<base>` comes from the admin-ui's `TOOL_ORCHESTRATOR_URL` through `orchestratorBase()` and `namespaceEndpointUrl()` in `src/common/mcp/namespace-endpoints.ts`. **MUST**: no caller-supplied text other than a validated namespace path reaches a URL.
- Validate `namespace-path` with `NAMESPACE_PATTERN` from the same file.

### 4.2 Configuration reference

A string. Grammar:

```text
config-ref = "root" / "ns:" namespace-list / "consumer:" consumer-id
namespace-list = namespace-path *( "," namespace-path )
consumer-id = "llm-bot"
```

Resolution result:

```ts
interface ResolvedConfiguration {
  ref: string;                       // as given, after normalisation
  label: string;                     // "Root", "Namespaces: utility, domain", "llm-bot as deployed"
  source: 'inline' | 'consumer';
  endpoints: string[];               // endpoint references; may be empty
  resolvedAt: string;                // ISO 8601
  notes: {                           // from parseNamespaceList(); empty arrays when none
    rejected: { entry: string; reason: string }[];
    collapsed: { namespace: string; coveredBy: string }[];
    duplicates: string[];
  };
  consumer?: {                       // only for source 'consumer'
    id: 'llm-bot';
    connections: { serverName: string; endpoint: string; status: string }[];
  };
  unavailable?: { code: 'consumer_unreachable' | 'consumer_response_invalid'; message: string };
}
```

Rules:

- `ns:` lists are parsed with `parseNamespaceList()` (same normalisation, de-duplication and ancestor collapsing llm-bot applies). An `ns:` reference with no valid entry is a `400 invalid_request`.
- `consumer:llm-bot`: `GET ${LLM_BOT_URL}/_debug/mcp`, 5 s timeout. A server named `tool-orchestrator` maps to `root`; `tool-orchestrator:<namespace>` maps to `ns:<namespace>` (prefix constant `NAMESPACE_SERVER_PREFIX`). Other servers are ignored. Zero matching servers is a valid result with `endpoints: []` and label "llm-bot as deployed (no tool-orchestrator connection)". **VERIFY** the response shape of `/_debug/mcp` (`servers` as an object keyed by server name with a `status` field).
- A consumer that cannot be reached yields `unavailable`, not an HTTP error for the whole comparison. That side then has no observations and every row's presence on that side is `unknown`.

### 4.3 Selection reference

```text
selection-ref = "tool:" registry-id / "adv:" endpoint-ref "|" advertised-name
```

Examples: `tool:mcp:get_state`, `adv:ns:domain|domain/creative.generate_image`, `adv:root|tool.list`. Split `adv:` on the first `|`. The whole value is percent-encoded in a URL.

### 4.4 Observation

```ts
interface EndpointObservation {
  endpoint: string;                         // endpoint reference
  path: string;                             // "/mcp" or "/mcp/<namespace>"; never the host or credentials
  startedAt: string;
  capturedAt: string;                       // when the capture ended (success or failure)
  durationMs: number;
  state: 'complete' | 'partial' | 'failed';
  pages: number;
  count: number;                            // advertisements captured
  fromCache: boolean;
  error?: { code: 'timeout' | 'unauthorized' | 'unreachable' | 'http' | 'protocol'; message: string };
  advertisements: Advertisement[];
}

interface Advertisement {
  endpoint: string;
  name: string;                             // exactly as returned by tools/list
  description?: string;
  identity: IdentityEvidence;
}

type IdentityEvidence =
  | { kind: 'endpoint-asserted'; toolId: string; derivation: Derivation; registryRecord: 'found' | 'missing' }
  | { kind: 'unresolved'; reason: 'no-assertion' | 'malformed-assertion' };

type Derivation = 'namespaced' | 'abbreviated' | 'truncated' | 'bare';
```

Capture rules (**MUST**):

- Use the MCP SDK `Client` with `StreamableHTTPClientTransport` and header `Authorization: Bearer ${MCP_AUTH_TOKEN}` (omit when unset). Precedent: `src/apps/tool-orchestrator-service/__tests__/mcp-namespace-endpoints.test.ts`.
- Call `tools/list` and follow `nextCursor` until it is absent. Only then is the state `complete`.
- A failure after at least one page gives `partial` with the pages captured so far. A failure before any page gives `failed`.
- After a successful `initialize`, a `-32601` answer to `tools/list` is `complete` with zero advertisements (§2.1).
- Per-endpoint timeout: `ADMIN_UI_OBSERVE_TIMEOUT_MS` (default 10000). Observe distinct endpoints in parallel, at most 8 at a time.
- `capturedAt` is the server clock of admin-ui.
- Close the client after each capture.

Identity rules (**MUST**):

- Read `tool._meta['bitbrat.ai/registry']`. A well-formed value (`{ toolId: string, derivation: Derivation }`) gives `endpoint-asserted`. A missing key gives `unresolved / no-assertion`. Any other shape gives `unresolved / malformed-assertion`.
- `registryRecord` is `found` when the `tool.list` snapshot used for this request contains `toolId`, else `missing`.
- Never derive identity by parsing a name.

### 4.5 Caching

- Observations: in memory, keyed by endpoint reference, kept `ADMIN_UI_OBSERVATION_TTL_MS` (default 15000). Only `complete` observations are cached, so a failed endpoint is retried on the next request.
- Registry snapshot (`tool.list`): in memory, `ADMIN_UI_REGISTRY_TTL_MS` (default 15000).
- `refresh=1` bypasses both for that request and replaces the cache entries.
- Concurrent requests for the same key share one in-flight capture.
- Nothing is written to a database, the bus or disk (approved assumption; also the platform rule against unbounded stored messages).

### 4.6 Comparison

```ts
interface Comparison {
  environment: string;
  generatedAt: string;
  sides: { a: ComparisonSide; b: ComparisonSide };
  rows: ComparisonRow[];
  summary: { same: number; spelling: number; onlyA: number; onlyB: number; indeterminate: number; unresolved: number };
  registry: { available: boolean; snapshotAt?: string };   // false: every assertion has registryRecord 'missing'
}

interface ComparisonSide {
  configuration: ResolvedConfiguration;
  observations: Omit<EndpointObservation, 'advertisements'>[];
}

interface ComparisonRow {
  key: string;                               // "tool:<id>" or "name:<advertised name>"; stable across refreshes
  identity:
    | { kind: 'registry'; toolId: string; registryRecord: 'found' | 'missing';
        canonicalName?: string; source?: string; status?: string; namespaces?: string[] }
    | { kind: 'unresolved'; name: string };
  a: SidePresence;
  b: SidePresence;
  difference: 'same' | 'spelling' | 'only-a' | 'only-b' | 'indeterminate';
}

interface SidePresence {
  state: 'advertised' | 'absent' | 'unknown';
  advertisements: { endpoint: string; name: string }[];
}
```

Algorithm (**MUST**; pure function `compareObservations()` in `src/common/tool-discovery/compare.ts`, no I/O):

1. Row key: an `endpoint-asserted` advertisement keys on `tool:<toolId>`. An `unresolved` advertisement keys on `name:<name>`.
2. Unresolved rows are never merged with a registry row or with another spelling. The same exact unresolved name on several endpoints is one row.
3. One registry ID advertised by several endpoints of a side lists every `{ endpoint, name }` on that side.
4. Presence per side: `advertised` when the side has at least one advertisement for the key (including from a `partial` observation). Otherwise `absent` when every observation of the side is `complete`. Otherwise `unknown`. A side whose configuration is `unavailable` is `unknown` for every row. A side with zero endpoints is `absent` for every row.
5. Difference: both `advertised` → `same` when the two sides' sets of names are equal, else `spelling`. `advertised` and `absent` → `only-a` or `only-b`. Any other combination → `indeterminate`.
6. The comparison carries no cause. Causes come only from the explanation read (§5.6).
7. Sort rows by `identity` display name (canonical name, else advertised name), then by key.

### 4.7 Inspection

```ts
interface Inspection {
  selection: string;                          // selection reference as given
  resolution: 'registry-tool' | 'unresolved-advertisement' | 'not-found';
  identityEvidence?: IdentityEvidence;        // for adv: selections
  tool?: {
    id: string; canonicalName: string; description?: string;
    source: string; status: string; lifecycle?: unknown;
    namespaces: string[];
    inputSchema?: unknown; outputSchema?: unknown;
    provenance: unknown;                      // sourceMetadata, verbatim
    accessRequirements: unknown;              // rbac, verbatim
    config?: unknown; health?: unknown;
    importedAt?: string; lastUpdatedAt?: string;
  };
  fields: Record<string, 'present' | 'not-recorded' | 'unavailable'>;  // keys: description, inputSchema, outputSchema, accessRequirements, provenance, composition
  advertisements: { endpoint: string; name: string; description?: string; capturedAt: string; observationState: string }[];  // description added in BL-017: for an unresolved advertisement it is all the advertisement carries
  observations: Omit<EndpointObservation, 'advertisements'>[];
  composition?: {
    name: string; version?: number; strategy?: string;   // strategy = the registry row's sourceMetadata.composition.strategy (BL-017)
    relationship: 'declared';
    steps: CompositionStepView[];
    returns?: unknown;
  };
  missing: ('registry-record' | 'composition-definition' | 'identity')[];
}

interface CompositionStepView {
  id: string;
  kind: 'call' | 'value';                     // a step with `call`, or a conditional value step
  call?: { ref: string; toolId?: string; found: boolean };   // ref as written in the definition
  condition?: unknown;                        // `when` or `if.condition`, verbatim
  bindings?: unknown;                         // `with`, or the then/else value expressions, verbatim
}
```

Rules:

- `tool:` selections call `tool.get`. `adv:` selections re-observe the named endpoint (cache applies), find the name, and follow the asserted ID; without an assertion the result is `unresolved-advertisement` with whatever the advertisement itself carries.
- Endpoints observed for `advertisements`: the endpoints of the `a` and `b` configurations when the request carries them; otherwise `root` plus one `ns:` endpoint for each of the tool's namespaces that is a valid path (at most 8).
- For `source: 'composition'`, call `composition.get({ name: tool.canonicalName })`. A missing definition sets `fields.composition = 'unavailable'` and adds `composition-definition` to `missing`; the rest is still returned.
- Resolve each step's `call` by exact match against registry IDs in the snapshot. Do not guess with prefixes.
- `accessRequirements` is what the registry records. The response never states whether a call would be authorized.
- A field the registry row lacks is `not-recorded`. `unavailable` is reserved for a failed read or a future permission rule.

### 4.8 Inquiry parameters

One set of parameters describes an inquiry in the browser URL, the HTTP API and the agent tools.

| Parameter | Meaning | Used by |
|---|---|---|
| `env` | Environment name. When present it must equal the server's `ADMIN_UI_ENVIRONMENT`. | all |
| `q` | Fragment of a registry ID, canonical name or advertised name (case-insensitive substring). | catalog, comparison (client filter) |
| `ns` | Namespace filter; matches the namespace and its sub-namespaces. | catalog |
| `source` | `internal`, `mcp` or `composition`. | catalog |
| `status` | Registry status. | catalog |
| `a`, `b` | Configuration references. | comparison, inspection, catalog (observed names) |
| `diff` | `1` shows differences only. | comparison |
| `sel` | Selection reference. | inspection |
| `refresh` | `1` bypasses caches. Not kept in share links. | all reads |

---

## 5. tool-orchestrator Changes

All paths are under `src/apps/tool-orchestrator-service/` unless they start with `src/`.

### 5.1 Shared advertisement module (WP-O1)

Create `modules/advertisement/advertisement-builder.ts`. Pure functions, no I/O, no logger.

```ts
export type EndpointScope =
  | { kind: 'root'; cap: number }
  | { kind: 'namespace'; paths: string[] };

export type Derivation = 'namespaced' | 'abbreviated' | 'truncated' | 'bare';

export interface PlannedAdvertisement {
  name: string;
  toolId?: string;                 // absent only for an own tool that has no registry row
  derivation: Derivation;
  origin: 'registry' | 'own';
}

export type OmissionReason =
  | 'over-cap' | 'duplicate-name' | 'missing-canonical-name' | 'invalid-name';

export interface AdvertisementPlan {
  advertised: PlannedAdvertisement[];            // in registration order
  omitted: { toolId: string; reason: OmissionReason }[];
}

/** Name for one registry tool, including the 128-character rule. */
export function advertisedName(tool: Pick<ToolRegistryDocument, 'id' | 'canonicalName' | 'namespaces'>):
  { name: string; derivation: Derivation } | { omitted: 'missing-canonical-name' };

/** Order and cap for root (§5.3). Identity for namespace scope. */
export function selectForScope(tools: ToolRegistryDocument[], scope: EndpointScope):
  { selected: ToolRegistryDocument[]; overCap: ToolRegistryDocument[] };

/** Full plan for an endpoint. `registryTools` are already servable and already filtered to the scope. */
export function planAdvertisements(input: {
  scope: EndpointScope;
  registryTools: ToolRegistryDocument[];
  ownTools: { name: string; toolId?: string }[];   // root only; pass [] for namespace scope
}): AdvertisementPlan;
```

Rules:

- Name: `namespaces.join('.') + '.' + canonicalName` when the tool has namespaces, else `canonicalName` (`namespaced`).
- Over 128 characters: first try each namespace reduced to its first character (`abbreviated`). If that is still too long, or the tool has no namespace, cut the name to 120 characters and append `_` plus the existing base-36 hash of `tool.id`, at most 6 characters (`truncated`). Keep the hash function byte-for-byte (`tool-orchestrator-service.ts:1668-1670`) so existing truncated names do not change.
- `invalid-name`: the final name contains a character outside `A-Z a-z 0-9 _ - . /`. Omit the tool.
- `duplicate-name`: a later tool whose name equals one already planned. First one wins; order is the selection order.
- Own tools (root only): name is the tool's registered name with characters outside `A-Za-z0-9_.-` replaced by `_` (current rule, `tool-orchestrator-service.ts:1817`); `derivation: 'bare'`. An own tool is skipped when a registry tool already took that name.

Both serving paths (`getMcpServer()` and `getMcpServerForNamespaces()`) **MUST** register exactly `plan.advertised`, in order, and log each omission once per build at debug level (existing event names may be kept).

Intended behaviour changes, and no others:

| Change | Before | After |
|---|---|---|
| 128-character rule on namespace endpoints | none | same rule as root |
| Invalid names | registered (or rejected by the SDK) | omitted with reason `invalid-name` |
| Root selection order and cap | §2.1 | §5.3 |
| Own-tool rows | none | §5.4 |
| `_meta` | none | §5.2 |

Before refactoring, add characterisation tests that pin current names for a fixture set (tools with zero, one and five namespaces; a name over 128 characters; two tools with one name; a tool without `canonicalName`). They must pass before and after, apart from the rows in the table above.

Remove the unreachable `POST /mcp` handler in `setupNamespaceMcpRoutes()` and the `namespaces.length === 0` branch of `getMcpServerForNamespaces()` once a test shows root is served by `getMcpServer()` (**VERIFY** with the existing real-client test pattern before deleting). BL-002 read result: the base constructor calls `initializeMcp` (`base-server.ts:227`) before the service's `setup()` registers its routes, so the base `/mcp` route answers first; BL-007 proves it with a test before anything is deleted.

### 5.2 Registry identity on advertised tools (WP-O2)

Every `server.registerTool(name, config, handler)` call in both paths **MUST** pass:

```ts
_meta: { 'bitbrat.ai/registry': { toolId: '<registry id>', derivation: '<Derivation>' } }
```

- Registry tools: `toolId` is `tool.id`.
- Own tools: `toolId` is the own-tool row's ID (§5.4). An own tool without a row gets no `_meta` key.
- Export the key as `REGISTRY_META_KEY` from `src/common/mcp/registry-meta.ts`, together with a parser `readRegistryMeta(meta: unknown)` that returns `{ toolId, derivation } | 'absent' | 'malformed'`. admin-ui uses the same parser.
- Add a real-client test: `listTools()` on root and on a namespace endpoint returns the key for registry tools.
- **VERIFY** that llm-bot ignores unknown `_meta` on tools (`src/common/mcp/bridge.ts:41-70` reads only `name`, `description`, `inputSchema`, `scopes`) with the existing llm-bot client tests. BL-002 read result: `translateTool` copies only `name`, `description`, `inputSchema` and `scopes`; BL-010 adds the test.

### 5.3 Root selection order and cap (WP-O3, anomaly 1)

New rule for root (`selectForScope` with `kind: 'root'`):

1. Groups by canonical name, unchanged definitions: admin (`tool.*`, `model.*`, `composition.*`), platform (`bit` or `bit.*`), domain (everything else).
2. Order: admin, then domain, then platform. Inside a group, ascending by `id`.
3. Take the first `cap` registry tools. The rest are `over-cap`.
4. Own tools are appended after and do not count toward the cap (unchanged).

Why: the platform group alone (204 rows on staging) now exceeds the default cap, so the old rule serves no domain tool on root. Per-Bit control-plane tools remain reachable on each Bit's namespace endpoint.

Also:

- Log `mcp_server.root_cap_applied` (warn) with `{ servable, advertised, omitted, omittedByGroup, cap }`, at most once per 10 minutes, using the existing `IntervalWarner`.
- Update `documentation/guides/tool-orchestrator.md` (the endpoint table near line 499) and `documentation/services/llm-bot.md`.
- This changes what a root-mode consumer receives (local llm-bot runs in root mode). The human confirmed the new order (H11).

### 5.4 Registry rows for the orchestrator's own tools (WP-O4, anomaly 2)

Goal: the orchestrator's own tools get a registry identity, so root's bare names resolve and the catalog can find them.

Row shape:

| Field | Value |
|---|---|
| `id` | `internal:tool-orchestrator/<registered name>` |
| `canonicalName` | the registered name (`tool.list`, `bit.info`, …) |
| `source` | `internal` |
| `sourceMetadata` | `{ bit: { name: 'tool-orchestrator', version } }` |
| `namespaces` | `['tool-orchestrator']` |
| `status` | `active` |
| `rbac`, `config`, `health` | same defaults the registry adapter writes for discovered tools |
| `inputSchema` | JSON Schema of the tool's Zod schema (BL-002: the base class does not convert schemas itself; `zodToJsonSchema` is imported in `base-server.ts:69` and unused. The MCP SDK converts with an internal `standardSchemaToJsonSchema` that it does not export. Use zod 4 `z.toJSONSchema(schema, { io: 'input' })` and prove with a test that the result equals what a real client receives from `tools/list` for the same tool) |

Steps:

1. `modules/registry/own-tool-rows.ts`: pure `buildOwnToolRow(name, tool, serviceVersion)` and `isOwnToolRow(row, serviceName)`. Precedent: `modules/import/external-tool-rows.ts`.
2. At startup, after own tools are registered and before the first `loadToolsFromRegistry()`: upsert one row per own tool through the document store, and delete own-tool rows whose tool no longer exists (`deleteTool` with `{ trigger: 'discovery', removedBy: 'tool-orchestrator' }`). Do **not** use `ToolRegistry.registerTool` for these rows: its duplicate check rejects canonical names such as `bit.info` that other Bits also have.
3. Publish `internal.tool.registered.v2` for newly created rows through the existing `ToolEventPublisher`, as discovery does.
4. `ToolGateway`: add `registerInternalTool(id: string, handler: InternalToolHandler): void`. The service registers each own tool's handler under its row ID, so a call through a namespace endpoint executes.
5. Root serving: the registry loop skips rows for which `isOwnToolRow` is true; the own-tool loop keeps advertising bare names and attaches the row ID in `_meta` with `derivation: 'bare'`. Root's own-tool names do not change.
6. Namespace serving: `/mcp/tool-orchestrator` serves the rows as `tool-orchestrator.<name>` through the gateway.

Checks (**VERIFY**):

- Heartbeat monitor and lifecycle coordinator select rows by `sourceMetadata.mcpServer.name`; own-tool rows have none and must never be degraded or deprecated by them. Add a test.
- `isSelfImport` still blocks every discovery path for the service's own name. Own-tool rows are written only by step 2.
- `composition.list_tools` and `tool.list` now include these rows; adjust count assertions in existing tests.

### 5.5 Namespace validity (WP-O5, anomaly 3)

1. `src/common/mcp/namespace-endpoints.ts`: add `toNamespaceSegment(raw)` (trim, lower-case, replace each run of characters outside `a-z0-9-` with `-`, strip leading and trailing `-`; `null` when empty) and `normalizeNamespacePath(raw)` (split on `/`, normalise segments, drop empty ones, join; `null` when nothing is left).
2. `ToolRegistry.registerTool`: normalise every namespace, drop `null`s, de-duplicate, then validate with `NAMESPACE_PATTERN`. Replace the looser regex in `validateNamespacePaths`.
3. `ToolRegistry.importFromBit`: remove it from the class, the interface and the in-memory registry if the search in §2.2 confirms no production caller; otherwise apply step 2 inside it.
4. Migration `migrations/036-normalize-tool-namespaces.sql` (hyphenated, as migrations 024 to 035 are named), idempotent: rewrite `data->'namespaces'` of every `platform_tool_registry` row with the same normalisation (lower-case, `regexp_replace`, de-duplicate), and remove `platform_tool_namespaces` rows whose path is not valid after re-creating the valid ones. Include a `SELECT` that lists affected rows, to run first.
5. Dry-run the migration on staging inside `BEGIN … ROLLBACK` and record the affected rows in the verification report. Expected: exactly the two `Tavily Web Search` rows (`mcp:tavily-search`, `mcp:tavily-extract`) become `tavily-web-search`. The human approved applying it (H14). Apply it only when the dry-run shows exactly that; if it shows any other row, stop and ask.

Effect on the wire: the two Tavily tools change from `Tavily Web Search.<name>` to `tavily-web-search.<name>`. Staging llm-bot's namespace list does not include them.

### 5.6 Explanation read (WP-O6)

New MCP tool on tool-orchestrator:

```ts
'tool.advertisement.explain'
input:  { toolId: string; endpoint: string }          // endpoint reference (§4.1)
output: {
  toolId: string; endpoint: string;
  outcome: 'advertised' | 'omitted';
  advertisedName?: string; derivation?: Derivation;
  reason?: 'not-found' | 'status-not-servable' | 'not-in-namespace'
         | 'over-cap' | 'duplicate-name' | 'missing-canonical-name' | 'invalid-name';
  detail?: { status?: string; namespaces?: string[]; cap?: number; servable?: number };
  evaluatedAt: string;
}
```

Evaluation, in this order, using the same code the serving paths use:

1. Row not found → `not-found`.
2. `isServableTool(row)` false → `status-not-servable`.
3. Namespace scope: the row is not in `servableTools(queryToolsByNamespacePrefix([path]))` → `not-in-namespace`. Use the registry query, not a second prefix predicate.
4. Build the plan for the scope; report `advertised` with the name, or the omission reason.

The tool is read-only, takes no RBAC roles, and is itself an own tool (so §5.4 gives it a row).

### 5.7 Not changed

- `tool.list`, `tool.get`, `composition.get` keep their inputs and outputs.
- No change to how discovery assigns namespaces to new rows (follow-up F2).
- No change to `/` inside advertised names (follow-up F3).

---

## 6. The admin-ui Bit

### 6.1 Service definition

Create with the generator, from the sprint worktree:

```bash
npm run brat -- bit create admin-ui --profile gateway --kind gateway --exposure platform-only --register --active
```

Then edit the generated entry in `architecture.yaml` to:

```yaml
  admin-ui:
    category: platform
    profile: gateway
    kind: gateway
    mcp:
      exposure: platform-only          # bit.* control plane only; the read API is HTTP (D-4)
    active: true
    description: 'Administrative web UI and read API. First module: tool workbench.'   # quoted: a plain scalar cannot contain ": "
    entry: src/apps/admin-ui-service.ts
    paths:
      - /api/*
      - /auth/*
      - /*
    env:
      - TOOL_ORCHESTRATOR_URL
      - LLM_BOT_URL
      - DATABASE_URL
      - ADMIN_UI_ENVIRONMENT
      - ADMIN_UI_PUBLIC_URL
    secrets:
      - MCP_AUTH_TOKEN
      - ADMIN_UI_SESSION_SECRET
```

- Keys listed under `env` and `secrets` are required at startup. Optional settings (§10.1) are delivered through env overlays and are not listed.
- The Bit subscribes to no topic and publishes none.
- **VERIFY** what `paths` drives in current tooling (documentation only, or routing) and keep the entry consistent with `oauth-flow`'s. BL-002 result: `paths` drives nothing at deploy time. Only `brat bit create` reads it (to stub `GET` handlers); the cloud load balancer map is a separate file (`infrastructure/cdktf/lb/url-maps/`). Keep it as documentation.

### 6.2 File layout

```text
src/apps/admin-ui-service.ts                 Bit subclass: wiring only
src/apps/admin-ui-service.test.ts
src/services/admin-ui/
  config.ts                                  reads and validates settings once at startup
  http/
    api-router.ts                            mounts /api/v1, error envelope, no-store headers
    errors.ts                                ApiError + code-to-status map
    static.ts                                express.static + SPA fallback
  auth/                                      §7
    principal.ts
    session.ts
    api-token-auth.ts
    login-routes.ts
    permissions.ts
    require-permission.ts
  modules/
    module.ts                                AdminModule interface + registry
    tools/
      index.ts                               the 'tools' AdminModule: routes for §6.4
      orchestrator-client.ts                 MCP client: callTool + observe
      observer.ts                            §4.4, §4.5
      configurations.ts                      §4.2
      catalog.ts
      comparison.ts                          orchestrates observe + compareObservations
      inspection.ts                          §4.7
src/common/tool-discovery/
  compare.ts                                 pure comparison (§4.6)
  references.ts                              parse/format endpoint, configuration, selection references
src/common/mcp/registry-meta.ts              §5.2
src/common/security/signed-token.ts          §7.4
src/types/tool-workbench.ts                  §4 Zod schemas and types
web/admin-ui/                                §8
```

### 6.3 Module system

```ts
export interface AdminModule {
  id: string;                         // 'tools'
  title: string;                      // 'Tool workbench'
  basePath: string;                   // '/tools' in the web app
  permission: string;                 // permission needed to see and use the module
  registerRoutes(router: Router, deps: AdminModuleDeps): void;   // mounted at /api/v1/<id>
}
```

- `admin-ui-service.ts` holds an array of modules. `/api/v1/session` lists them with a `permitted` flag for the caller.
- A later admin screen is a new directory under `modules/`, a new entry in the array, and a new route tree in the web application. Nothing else in the Bit changes.

### 6.4 HTTP API

All `/api/v1/tools/*` routes are `GET`, need permission `tool:inspect`, validate their query with the Zod schemas of §4, and answer with `Cache-Control: no-store`.

| Route | Query | Response |
|---|---|---|
| `/api/v1/session` | none | `{ authenticated, principal?, permissions, environment, loginMethods, modules }`. Always 200. |
| `/api/v1/tools/configurations` | `env? refresh?` | `{ presets: ResolvedConfiguration[] /* root, consumer:llm-bot */, namespaces: { path, toolCount }[], registry: { available, snapshotAt? } }`. `namespaces` lists every valid namespace of the registry and each ancestor, with the rows that endpoint would carry (the namespace or anything beneath it); it is empty and `registry.available` is false when the registry read failed (the presets do not depend on it). *(Amended in BL-015: `registry` and `refresh` added.)* |
| `/api/v1/tools/catalog` | `q? ns? source? status? a? b? limit? offset? env? refresh?` | `{ records, total, facets: { namespaces, sources, statuses }, observedNames, registry: { snapshotAt } }` |
| `/api/v1/tools/comparison` | `a b env? refresh?` | `Comparison` |
| `/api/v1/tools/inspection` | `sel a? b? env? refresh?` | `Inspection` |
| `/api/v1/tools/explanation` | `tool endpoint env?` | output of `tool.advertisement.explain`, or `{ outcome: 'unknown', message }` when the read fails |

Catalog details:

- `records`: `{ id, canonicalName, description?, source, status, namespaces }` from the `tool.list` snapshot, filtered and paged in `catalog.ts`, ordered by ID. Default `limit` 100; a larger value is capped at 500 (zero, negative and non-numeric values are `400`). *(Amended in BL-015: cap, not refusal; ordering stated.)*
- `q` matches `id` and `canonicalName`. `ns` matches a namespace or any sub-namespace by `/`-segment prefix.
- `observedNames`: present when `a` or `b` is given and `q` is set. Advertisements from those configurations' observations whose `name` contains `q`: `{ name, endpoint, capturedAt, identity }`. This is how an operator follows an observed name to its source.
- `facets.namespaces` is derived from the snapshot's rows (distinct namespaces with counts). No new orchestrator read is needed. All three facets describe the whole snapshot, not the current filter, so choosing one option does not hide the others; `total` describes the filter. *(Amended in BL-015.)*
- A failed `tool.list` is `503 catalog_unavailable`. A successful read with no match is `200` with `records: []`. **MUST** stay distinguishable (UIS `discover.failure`).

Error envelope: `{ "error": { "code": string, "message": string, "details"?: unknown } }`.

| Code | Status | When |
|---|---|---|
| `unauthenticated` | 401 | no valid session or token |
| `forbidden` | 403 | authenticated without the permission; `details.uid` is included so an admin can grant it |
| `invalid_request` | 400 | query fails validation |
| `environment_mismatch` | 409 | `env` differs from this server's; `details.environment` holds the server's |
| `not_found` | 404 | unknown route under `/api` |
| `catalog_unavailable` | 503 | registry read failed |
| `upstream_unavailable` | 503 | tool-orchestrator unreachable for a required call |
| `internal_error` | 500 | unexpected failure in admin-ui (added in BL-012: an unexpected exception needs an envelope, and no other code is true for it). The message is generic; details stay in the log. |

A comparison never fails because one endpoint failed: that endpoint's observation has state `failed` and the response is 200 (UIS `compare-configurations.failure`).

### 6.5 Calling tool-orchestrator

`orchestrator-client.ts` wraps the MCP SDK client.

- `callTool(name, args)`: connects to root `/mcp`, calls an own tool by bare name (`tool.list`, `tool.get`, `composition.get`, `tool.advertisement.explain`), parses `content[0].text` as JSON, closes. Headers: `Authorization: Bearer ${MCP_AUTH_TOKEN}`, `x-user-id: admin-ui:<principal uid>`, `x-correlation-id: <uuid>`.
- `observe(endpointRef)`: §4.4.
- Timeouts: 10 s per call. One retry on connection errors only.
- A `tool.list` payload is about 300 KB for 259 rows. Revisit in-process filtering when the registry passes 2,000 rows (follow-up F9).

### 6.6 Static files

- Serve `web/admin-ui/dist` (path from `ADMIN_UI_STATIC_DIR`, default `<cwd>/web/admin-ui/dist`) with `express.static`: hashed assets `Cache-Control: public, max-age=31536000, immutable`; `index.html` `no-cache`.
- SPA fallback: a `GET` that is not under `/api`, `/auth`, `/mcp`, `/healthz`, `/readyz`, `/livez` or `/_debug`, and accepts HTML, returns `index.html`.
- When the directory is missing, the fallback returns a plain page saying the web application was not built; the API still works. The Bit must start either way.
- Response headers for HTML: `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`.
- The base class registers `GET /` (`base-server.ts:1111-1160`). BL-002 result (D-20): the base constructor registers `GET /` in `registerHealth` (`base-server.ts:218`, route at `:1142`) before it runs `opts.setup` (`:220`), so a static handler mounted in `setup` cannot win for `/`. Add a small base-class option `registerRootRoute?: boolean` (default `true`), pass `false` from admin-ui, and mount the static handler in `setup`. Every other path (`/tools/compare`, assets) has no earlier route and works through `setup`.

### 6.7 Logging

Use `this.getLogger()`. Events: `admin_ui.request` (debug: route, uid, duration, status), `admin_ui.observation` (info: endpoint, state, count, pages, durationMs), `admin_ui.auth.login` (info: uid, method), `admin_ui.auth.denied` (warn: uid or `anonymous`, permission, route). Never log tokens, cookies, assertions or tool arguments.

---

## 7. Authentication and Authorization

### 7.1 Principal and permission

```ts
interface Principal {
  uid: string;                        // 'twitch:12345', 'discord:9876', an api_tokens owner, or 'dev:local'
  displayName?: string;
  method: 'oauth:twitch' | 'oauth:discord' | 'api-token' | 'dev';
  permissions: string[];
}
```

- New permission string: **`tool:inspect`**. It grants every read of the tools module (H3).
- Add it to the permissions table in `documentation/services/api-gateway.md`.

### 7.2 Three ways to authenticate

| Method | Caller | How | Permissions come from |
|---|---|---|---|
| OAuth sign-in | human, browser | §7.3; result is a session cookie | §7.5 |
| API token | agent; human fallback | `Authorization: Bearer <token>` on each API request; or `POST /auth/token` to turn a token into a session cookie | `api_tokens.permissions` of that token |
| Dev auto-grant | local development, tests | `ADMIN_UI_DEV_AUTO_GRANT=true`; a request with no credentials is `dev:local` | all module permissions |

- Token checks reuse the logic of `src/services/api-gateway/auth.ts`. Move `AuthService` and its stores to `src/common/auth/api-token-auth.ts` and re-export from the old path so api-gateway is unchanged (**SHOULD**; importing across `src/services/*` is the fallback).
- The token sign-in form exists so agents and humans share one credential type where OAuth cannot be used (§14.2 R1). It is shown on the login page below the OAuth buttons.
- Dev auto-grant follows the precedent of `API_GATEWAY_DEV_AUTO_GRANT`: set only in `env/local/admin-ui.yaml`, never in staging overlays, not listed in `architecture.yaml`. Log `admin_ui.dev_auto_grant_enabled` (warn) at startup when it is on.

### 7.3 OAuth sign-in through oauth-flow

oauth-flow becomes the identity broker; admin-ui keeps the session. The client secrets and provider redirect URIs stay in oauth-flow.

```text
1. Browser  GET admin-ui /auth/login/twitch?return_to=/tools/compare%3Fa%3Droot...
2. admin-ui sets cookie bb_admin_login=<nonce> (HttpOnly, SameSite=Lax, 10 min)
            302 → {OAUTH_FLOW_PUBLIC_URL}/oauth/login/twitch/start?request=<signed>
            request = sign({ client:'admin-ui', nonceHash:sha256(nonce), returnTo, iat, exp:+10min })
3. oauth-flow verifies request; checks client is in its allowlist
            302 → provider authorize URL
            state = sign({ purpose:'login', provider, client, nonceHash, returnTo, iat, exp:+10min })
4. Provider 302 → {OPERATOR_LOGIN_REDIRECT_BASE}/oauth/login/twitch/callback?code&state
5. oauth-flow verifies state; exchanges the code; reads the user's own ID and name;
            discards the provider token (never stored);
            302 → <allowlisted admin-ui callback>?assertion=<signed>
            assertion = sign({ sub:'twitch:12345', provider, username, client:'admin-ui',
                               nonceHash, returnTo, jti, iat, exp:+60s })
6. admin-ui /auth/callback verifies assertion; sha256(cookie nonce) must equal nonceHash;
            jti must be unused; clears bb_admin_login; sets the session cookie;
            302 → returnTo (must be a same-origin path starting with '/')
```

oauth-flow changes (`src/services/oauth/`):

1. New file `login-routes.ts` exporting a router with `GET /oauth/login/:provider/start` and `GET /oauth/login/:provider/callback`. Mount it in `src/apps/oauth-service.ts` **before** the legacy and generic routes.
2. `ProviderRegistry.register` rejects the key `login`. The generic routes reject `identity === 'login'` with 400. This keeps a sign-in from ever writing the shared `<provider>:<identity>` token record.
3. `OAuthProvider` gains an optional method `getUserIdentity(token: TokenPayload): Promise<{ id: string; username?: string }>`.
   - Twitch: call the validate endpoint (`https://id.twitch.tv/oauth2/validate`) and return `user_id` and `login`.
   - Discord: `GET https://discord.com/api/users/@me` with the user access token; return `id` and `username`.
4. Scopes for sign-in: Twitch none; Discord `identify` only (no `bot`, no permissions parameter). `TwitchAdapter.getAuthorizeUrl` currently replaces an empty list with the default scopes: change it so a provided `scopes` array, including an empty one, is used as given.
5. Redirect URI for sign-in: `${OPERATOR_LOGIN_REDIRECT_BASE}/oauth/login/<provider>/callback`, passed explicitly to `getAuthorizeUrl` and `exchangeCodeForToken`.
6. The callback never calls `tokenStore.putAuthToken`. Call `revokeToken` when the adapter has it; ignore failure.
7. Settings (all optional; sign-in answers `503 operator_login_disabled` when `OPERATOR_LOGIN_SECRET` is unset):
   - `OPERATOR_LOGIN_SECRET`: HMAC key shared with admin-ui.
   - `OPERATOR_LOGIN_REDIRECT_BASE`: public base URL of oauth-flow.
   - `OPERATOR_LOGIN_CLIENTS`: `admin-ui=<admin-ui public URL>/auth/callback`; comma-separated `name=url` pairs. Hand-off goes only to a listed URL.
8. State for sign-in uses `signed-token.ts` (§7.4), not `generateState`, because it must carry a payload.

admin-ui side (`auth/login-routes.ts`): `GET /auth/login/:provider`, `GET /auth/callback`, `POST /auth/token`, `POST /auth/logout`. Login methods are reported by `/api/v1/session`; a provider is listed only when `OAUTH_FLOW_PUBLIC_URL` and `OPERATOR_LOGIN_SECRET` are set and the provider name is in `ADMIN_UI_LOGIN_PROVIDERS` (default `twitch,discord`).

Human setup, outside the code (§14.3, S1): register the two sign-in redirect URIs in the Twitch and Discord developer consoles for each environment. The staging URIs are listed in §10.3.

### 7.4 Signed tokens and the session cookie

`src/common/security/signed-token.ts`:

```ts
export function signToken(payload: object, secret: string): string;        // base64url(JSON) + '.' + base64url(HMAC-SHA256)
export function verifyToken<T>(token: string, secret: string, now?: number): T | null;
```

- `verifyToken` returns `null` for a malformed token, a signature of the wrong length or value (compare with `crypto.timingSafeEqual` after a length check), a missing `exp`, or an `exp` in the past.
- No secret fallback. An empty secret throws at startup. Times (`iat`, `exp`, and the optional `now` argument) are epoch seconds. `issueToken(payload, secret, ttlSeconds)` adds `iat` and `exp`.

Session:

- Cookie `bb_admin_session` = `signToken({ uid, displayName, method, tokenId?, iat, exp }, ADMIN_UI_SESSION_SECRET)`. `tokenId` is set only for method `api-token` and holds the `api_tokens` row ID (the SHA-256 of the token, never the token).
- Attributes: `HttpOnly; SameSite=Lax; Path=/`; `Secure` when the request arrived over HTTPS (`x-forwarded-proto` or socket). Lifetime `ADMIN_UI_SESSION_TTL_HOURS` (default 12).
- Stateless: the cookie carries identity only. Permissions are resolved on each request (§7.5), so a revoked grant or a ban takes effect within the cache time.
- Parse and serialise cookies with the `cookie` npm package (new root dependency). Do not hand-parse the header.
- Used assertion IDs (`jti`) are kept in memory until their `exp`. admin-ui runs as one instance (`min:1 max:1`).
- `POST /auth/token` and `POST /auth/logout` require `Content-Type: application/json`; with `SameSite=Lax` this prevents cross-site form posts. Every other route is a `GET` read.

### 7.5 Where a signed-in human's permissions come from

Resolved per request, cached 60 s per `uid`:

1. `ADMIN_UI_OPERATORS`: comma-separated platform IDs (`twitch:12345,discord:9876`). A listed ID gets every module permission. This is the bootstrap path and needs no database row. The first operator on staging is `twitch:91960688` (H12).
2. Otherwise read `auth_users/<uid>` through `UserRepo.getById` (`src/services/auth/user-repo.ts`, document-store constructor, collection `auth_users`). Read-only; never call `ensureUserOnMessage`.
   - `status === 'banned'` → no permissions.
   - Map roles to permissions with `ADMIN_UI_ROLE_PERMISSIONS` (JSON, default `{"admin":["tool:inspect"]}`; role name `admin` agreed, H13).
3. No row and not listed → authenticated with no permissions. The web application shows the caller's platform ID and how access is granted.

Granting access to a person: add their platform ID to `ADMIN_UI_OPERATORS`, or set role `admin` on their `auth_users` row with the auth Bit's `update_user` tool (it replaces the whole `roles` array, so include the existing roles).

Session principals of method `api-token` take their permissions from the `api_tokens` row named by the cookie's `tokenId`, read on each request with the same cache as bearer requests. A deleted or expired row ends the session.

### 7.6 Security checklist

- No caller input reaches an outbound URL except a validated namespace path (§4.1).
- `returnTo` is accepted only as a path starting with a single `/`.
- The login assertion is the only credential that appears in a URL. It lives 60 seconds, is bound to the browser by the nonce cookie, and is single-use.
- Tokens entered in the browser are exchanged for a cookie at once and are not kept in web storage.
- Secrets are read with `getSecret` and validated at startup. Nothing secret is logged or returned.
- `/api` responses are `no-store`.

---

## 8. Web Application

### 8.1 Stack and layout

- React 19, Vite, TypeScript (strict), React Router, TanStack Query, Zod. Tests: Vitest and Testing Library.
- No component library. Semantic HTML (`table`, `details`, `dialog`, `nav`) and plain CSS with custom properties for light and dark themes (`prefers-color-scheme`).
- Isolated package in `web/admin-ui/` with its own `package.json`, lockfile, `tsconfig.json` and ESLint config. The root `tsconfig.json` and Jest `roots` do not include `web/`; add `web/**` to the root ESLint `ignores`.
- Vite alias `@contracts` → `../../src/types/tool-workbench.ts`. Keep that file free of Node-only imports. The web package's Zod major version **MUST** match the root's (4.x).
- Development: `vite` dev server with a proxy for `/api` and `/auth` to the local admin-ui Bit.

```text
web/admin-ui/
  index.html
  src/
    main.tsx                    router, query client
    app/shell.tsx               header (environment, user, module navigation), outlet
    app/session.ts              useSession(): GET /api/v1/session
    app/login.tsx               login methods, "signed in without access" page
    lib/api.ts                  fetch wrapper: error envelope → typed errors
    lib/inquiry.ts              URL ⇄ inquiry parameters (uses @contracts codecs)
    modules/tools/
      routes.tsx                /tools/catalog, /tools/compare
      catalog-view.tsx
      comparison-view.tsx
      inspector-panel.tsx
      configuration-picker.tsx
      observation-status.tsx
      schema-view.tsx
      share-menu.tsx
```

### 8.2 Routes and URL state

| Route | View |
|---|---|
| `/login` | sign-in methods |
| `/tools` | redirects to `/tools/catalog` |
| `/tools/catalog` | catalog; parameters `q ns source status a b sel` |
| `/tools/compare` | comparison; parameters `a b diff q sel` |

Rules (**MUST**):

- The URL is the only store of inquiry state (§4.8). Components read it with the router's search parameters; query keys derive from it. No inquiry state in React state, context or web storage.
- Every link and share action adds `env=<environment>`.
- Moving between catalog and comparison keeps `a` and `b` (UIS `discover.preserve: active comparison`).
- The inspector is a side panel driven by `sel` on either route, so the originating search or comparison and its selected row stay visible (UIS `inspect-selection.preserve`).
- Following a referenced call inside the inspector pushes a history entry with the new `sel`. The browser's Back, and a "Back to <previous>" control in the panel, return to the originating selection.
- Filter changes use `replace` navigation; selection changes use `push`.
- An unauthenticated visit to a deep link goes to `/login?return_to=<path and query>` and returns to the same inquiry after sign-in.

### 8.3 Views

Mapping to the UI Intent Specification:

| UIS item | Implementation |
|---|---|
| `catalog.information` | Table columns: registry ID, canonical name, description, source, status, namespaces. |
| `catalog.affordances` | Search box (`q`), namespace and source filters from `facets`, row click sets `sel`, state restored from the URL. When `a` or `b` is set and `q` matches advertised names, a second list "Observed names" shows name, endpoint, capture time and identity. |
| `comparison.information` | Header per side: configuration label, each endpoint with capture time, state and count. Table: one row per identity; a cell per side listing `endpoint: advertised name`; a difference badge; evidence shown as "registry ID asserted by endpoint" or "unresolved". |
| `comparison.affordances` | Two configuration pickers (presets, plus a namespace multi-select that writes an `ns:` reference), Compare, "Differences only" (`diff`), click a cell to inspect that side's advertisement (`sel=adv:…`) or the identity (`sel=tool:…`), Refresh, Share. |
| `inspector.information` | Sections: identity; advertised names by endpoint with capture time; input schema; output schema; registry status and lifecycle; recorded access requirements; provenance; composition definition and version. |
| `inspector.affordances` | Composition steps with conditions, calls and bindings; each resolved call is a link that sets `sel`; "Why absent here?" per endpoint calls the explanation read; Back; Share. |

Required wording and states (**MUST**):

- Access requirements section title: "Recorded access requirements", with the note "This is what the registry records. It is not a decision about whether a call would be authorized."
- Composition relationships are labelled "Declared in definition".
- A missing field shows "Not recorded". An unreadable field shows "Unavailable".
- Presence `unknown` is shown as "Unknown (capture incomplete)", never as absent.
- An explanation is shown as "tool-orchestrator's explanation, evaluated <time>". When the read fails, the cause is shown as "Unknown".
- Catalog: an empty result says "No tools match". A failed read says "Catalog unavailable" with Retry. They must look different.
- Comparison with a failed endpoint: completed captures stay on screen; the failed endpoint shows its error and a Retry control.
- After Refresh, a selection that no longer exists shows "The selected item is no longer advertised" and keeps the registry record when there is one.
- A link for another environment shows "This link is for environment <x>; you are on <y>".
- A shared selection the recipient cannot open shows "Not accessible or no longer present" without detail beyond the recipient's permissions.

Share menu: "Copy link" (current URL with `env`, without `refresh`) and "Copy for agent" (the equivalent agent tool name and JSON arguments, §9).

Data handling: comparison and catalog pages are a few hundred rows; render them without virtualisation. Use `placeholderData: keepPreviousData` so earlier results stay visible while a refresh runs.

### 8.4 Accessibility

- All controls reachable and operable by keyboard; visible focus.
- Data is in real tables with header cells and captions. Difference state is never conveyed by colour alone (text badge).
- The inspector is a labelled region; opening it moves focus to its heading, closing returns focus to the originating row.
- Status changes (capture finished, failed) are announced through one `aria-live="polite"` region.
- Colour contrast at least 4.5:1 in both themes.

---

## 9. Agent Interface

New file `tools/brat/src/dev-mcp/tools/tool-workbench.ts`, exporting `toolWorkbenchTools: ToolDefinition[]`, registered in `tools/brat/src/dev-mcp/server.ts` next to `mcpImportTools`. Pattern to copy: `tools/brat/src/dev-mcp/tools/mcp-import.ts`.

| Tool | Input (all also accept `context?: string`) | Calls |
|---|---|---|
| `tools.catalog` | `query?, namespace?, source?, status?, a?, b?, limit?, offset?, refresh?` | `GET /api/v1/tools/catalog` |
| `tools.compare` | `a, b, differencesOnly? (default true), limit? (default 200), refresh?` | `GET /api/v1/tools/comparison` |
| `tools.inspect` | `selection, a?, b?, refresh?` | `GET /api/v1/tools/inspection` |
| `tools.explain` | `toolId, endpoint` | `GET /api/v1/tools/explanation` |

Rules:

- Parameters map one-to-one to §4.8 (`query`→`q`, `namespace`→`ns`, `selection`→`sel`). The tool adds `env=<context name>`; a mismatch with the server's environment returns the API's `environment_mismatch` error unchanged.
- The tool performs no matching or classification. The only processing is output trimming for `tools.compare`: apply `differencesOnly` and `limit` to `rows`, and report `{ totalRows, returnedRows, truncated }` beside the unchanged `summary` and `sides`.
- Every result includes `shareUrl`: the browser URL for the same inquiry on that environment's admin-ui. This is how an agent hands an inquiry to a human; "Copy for agent" in the web application is the other direction.
- Token: same order as `resolveImportToken` in `tools/brat/src/business/mcp-import-request.ts` (rename it `resolveApiToken` and keep the old export). The token needs `tool:inspect` in `api_tokens.permissions`. Sent as `Authorization: Bearer`. Never printed. On staging, grant it by adding `tool:inspect` to the row of the token the dev MCP already uses (the row that holds `mcp:import`), with the idempotent `UPDATE` pattern of `documentation/guides/external-mcp-import.md` ("Granting mcp:import to a token"). No new token is issued, so no secret is created or moved. Approved by the human (H14).
- admin-ui URL for a context, first match wins:
  1. environment variable `ADMIN_UI_URL`;
  2. `executionContexts.<name>.runtime.adminUi.url` (add the optional field to `tools/brat/src/config/execution-context-schema.ts`);
  3. Docker discovery: generalise `discoverGatewayPort` in `tools/brat/src/context/gateway-discovery.ts` to `discoverServicePort(dockerHost, composeService)` and call it with `admin-ui`; host from the Docker host as `ContextResolver` does;
  4. otherwise fail with a message naming `ADMIN_UI_URL`.
- Errors from the API are returned as `isError: true` with the envelope's `code` and `message`.
- Document the four tools in `documentation/guides/mcp-dev-tools-reference.md`.

---

## 10. Configuration, Build and Deployment

### 10.1 Settings

| Name | Bit | Required | Default | Purpose |
|---|---|---|---|---|
| `TOOL_ORCHESTRATOR_URL` | admin-ui | yes | — | Base for endpoint URLs (any form `orchestratorBase` accepts) |
| `LLM_BOT_URL` | admin-ui | yes | — | Base URL of llm-bot for `/_debug/mcp` |
| `DATABASE_URL` | admin-ui | yes | — | `api_tokens`, `auth_users` reads |
| `ADMIN_UI_ENVIRONMENT` | admin-ui | yes | — | Environment name used in `env` (equals the execution context name) |
| `ADMIN_UI_PUBLIC_URL` | admin-ui | yes | — | Browser-facing base URL; used for share links and the sign-in callback |
| `MCP_AUTH_TOKEN` | admin-ui | secret | — | Calls to tool-orchestrator |
| `ADMIN_UI_SESSION_SECRET` | admin-ui | secret | — | Session cookie signing |
| `OPERATOR_LOGIN_SECRET` | admin-ui, oauth-flow | optional secret | unset = OAuth sign-in off | Signs request, state and assertion |
| `OAUTH_FLOW_PUBLIC_URL` | admin-ui | optional | unset = OAuth sign-in off | Browser-facing base URL of oauth-flow |
| `ADMIN_UI_LOGIN_PROVIDERS` | admin-ui | optional | `twitch,discord` | Providers offered |
| `ADMIN_UI_OPERATORS` | admin-ui | optional | empty | Platform IDs with every module permission |
| `ADMIN_UI_ROLE_PERMISSIONS` | admin-ui | optional | `{"admin":["tool:inspect"]}` | Role-to-permission map |
| `ADMIN_UI_DEV_AUTO_GRANT` | admin-ui | optional | `false` | Local only (§7.2) |
| `ADMIN_UI_SESSION_TTL_HOURS` | admin-ui | optional | `12` | Session lifetime |
| `ADMIN_UI_OBSERVE_TIMEOUT_MS` | admin-ui | optional | `10000` | Per-endpoint capture timeout |
| `ADMIN_UI_OBSERVATION_TTL_MS` | admin-ui | optional | `15000` | Observation cache |
| `ADMIN_UI_REGISTRY_TTL_MS` | admin-ui | optional | `15000` | Registry snapshot cache |
| `ADMIN_UI_STATIC_DIR` | admin-ui | optional | `web/admin-ui/dist` | Static files directory |
| `OPERATOR_LOGIN_REDIRECT_BASE` | oauth-flow | optional | — | Base of provider redirect URIs for sign-in |
| `OPERATOR_LOGIN_CLIENTS` | oauth-flow | optional | — | Allowed hand-off targets |

- Read optional numeric settings with the existing `readNumericSetting` helper so an invalid value is reported once at startup.
- Add `env/local/admin-ui.yaml` (with `ADMIN_UI_DEV_AUTO_GRANT: true`, `ADMIN_UI_ENVIRONMENT: local`) and extend `env/local/oauth-flow.yaml`. Staging overlays are untracked; list the keys the human must add in the verification report. Docker deploys pool every overlay into one `.env.brat`, so each name above must be unique across the platform.
- Document every name in `documentation/reference/environment-variables.md` and the secrets in `documentation/reference/secrets-catalog.md`.

### 10.2 Build

- `Dockerfile.base`, builder stage, after `npm run build`: `COPY web ./web`, then `npm --prefix web/admin-ui ci && npm --prefix web/admin-ui run build`. Runner stage: `COPY --from=builder /workspace/web/admin-ui/dist ./web/admin-ui/dist`.
- BL-002 result (D-21): `.dockerignore` does not exclude `web/`, but its entries `node_modules` and `dist` match only the context root, so a local `web/admin-ui/node_modules` would be copied into a build context. Add `**/node_modules` and `web/**/dist`. The staging build context is a synced copy made from a fixed list in `tools/brat/src/orchestration/docker/orchestrator.ts` (`filesToSync`, near line 640); `web` is not in it, so the web package would not reach staging. Add `web` to that list with `node_modules` and `dist` excluded from the transfer, covered by a test in the style of `orchestrator.dry-run-remote.spec.ts`.
- Root scripts: `build:web` (`npm --prefix web/admin-ui run build`), `test:web`, `lint:web`. `npm run build` stays TypeScript-only so service-only work is not slowed.
- `validate_deliverable.sh` for the sprint runs root build, lint, Jest, and the three web scripts.

### 10.3 Deployment

- Compose service: generated by `brat bit create`; host port variable `ADMIN_UI_HOST_PORT`, auto-assigned by PortManager otherwise. Add `MCP_AUTH_TOKEN` to its `environment` as other Bits do.
- `ADMIN_UI_PUBLIC_URL` must match how operators reach the Bit (`http://localhost:<port>` locally; `http://staging.bitbrat.lan:<port>` on staging). The published port can change between `--all` deploys; pin `ADMIN_UI_HOST_PORT` in the staging overlay.
- Order on staging: migration 036 dry-run and apply; deploy tool-orchestrator; deploy oauth-flow; deploy admin-ui; grant `tool:inspect`. The migration and the grant are approved (H14, conditions in §11.3). Each deploy still needs the human's confirmation at the time.
- Staging values (H10, H12). Observed on 2026-12-11: oauth-flow is published on host port 3001 (`OAUTH_FLOW_HOST_PORT` is set), and no container publishes port 80 or 443, so the scheme is `http`. **VERIFY** the port again before writing the overlay. BL-001 and BL-002 saw it again on 2026-12-11 (`0.0.0.0:3001->3000`); BL-034 reads it once more before the overlay is written.

  | Key | Bit | Staging value |
  |---|---|---|
  | `OAUTH_FLOW_PUBLIC_URL` | admin-ui | `http://staging.bitbrat.lan:3001` |
  | `OPERATOR_LOGIN_REDIRECT_BASE` | oauth-flow | `http://staging.bitbrat.lan:3001` |
  | `ADMIN_UI_HOST_PORT` | admin-ui | a free port, pinned; `<P>` below |
  | `ADMIN_UI_PUBLIC_URL` | admin-ui | `http://staging.bitbrat.lan:<P>` |
  | `OPERATOR_LOGIN_CLIENTS` | oauth-flow | `admin-ui=http://staging.bitbrat.lan:<P>/auth/callback` |
  | `ADMIN_UI_OPERATORS` | admin-ui | `twitch:91960688` |
  | `ADMIN_UI_ENVIRONMENT` | admin-ui | `staging` |
  | `OPERATOR_LOGIN_SECRET`, `ADMIN_UI_SESSION_SECRET` | secrets | generated by the human into `.secure.staging/.env`; never read or printed by the agent |

  Redirect URIs the human registers with the providers for staging: `http://staging.bitbrat.lan:3001/oauth/login/twitch/callback` and `http://staging.bitbrat.lan:3001/oauth/login/discord/callback`.

### 10.4 Documentation to write or update

| File | Change |
|---|---|
| `documentation/services/admin-ui.md` | new: purpose, routes, sign-in, permissions, settings, adding a module |
| `documentation/guides/tool-workbench.md` | new: walkthrough for humans and agents, reference grammar, what "unknown" means |
| `documentation/guides/tool-orchestrator.md` | endpoint table, name rules, root order, `_meta`, explanation read, own-tool rows |
| `documentation/services/llm-bot.md` | root order change |
| `documentation/services/api-gateway.md` | `tool:inspect` in the permissions table |
| `documentation/guides/mcp-dev-tools-reference.md` | four new tools |
| `documentation/reference/environment-variables.md`, `secrets-catalog.md` | §10.1 |
| `CLAUDE.md` | short entry for admin-ui modules and the workbench tools |
| `architecture.yaml` | `admin-ui` entry; oauth-flow optional settings as comments |

---

## 11. Testing and Validation

### 11.1 Automated tests

| Area | Test | Kind |
|---|---|---|
| Advertisement builder | names, 128 rule, duplicate, invalid name, root order and cap, own tools | Jest unit |
| Serving paths | characterisation before and after; `_meta` present on root and namespace; own-tool rows served on `/mcp/tool-orchestrator` and executable | Jest with a real SDK client over HTTP |
| Own-tool rows | upsert, stale-row removal, untouched by heartbeat and lifecycle handlers | Jest unit |
| Namespace normalisation | function cases; `registerTool` rejects nothing valid and stores normalised paths | Jest unit |
| Explanation | each reason, including `not-in-namespace` through the registry query | Jest unit |
| References | parse and format round trips; rejection of URLs and invalid paths | Jest unit |
| Comparison | every rule of §4.6, including partial, failed, zero-endpoint and unavailable sides, and multi-endpoint identities | Jest unit |
| Observer | pagination to completion, partial on mid-list failure, `-32601` as empty, timeout, cache and in-flight sharing | Jest with a stub MCP server |
| admin-ui API | each route; error codes; empty versus unavailable; environment mismatch; permission checks | Jest + supertest |
| Auth | signed token cases; session cookie; assertion replay and nonce mismatch; `returnTo` validation; permission resolution order | Jest unit + supertest |
| oauth-flow login | start and callback with stubbed provider; no token stored; `login` reserved; disabled without secret | Jest + supertest |
| Dev MCP tools | parameter mapping, `shareUrl`, trimming, error pass-through | Jest unit |
| Web application | URL ⇄ inquiry round trip; state preserved across view change and refresh; required wording of §8.3; keyboard path through compare → inspect → back | Vitest + Testing Library |

Persistence backends are not initialised in Jest; use the in-memory stores and fakes already in the repository (`modules/lifecycle/__fixtures__/fake-document-store.ts`, `modules/import/__fixtures__/import-harness.ts`).

### 11.2 Acceptance checks

`phase1.yaml` has no `acceptance` section. These checks are derived from its interactions for this sprint's verification report; they are not additions to the specification.

| ID | Check | UIS source |
|---|---|---|
| AC-1 | Searching a fragment of a registry ID or canonical name lists the matching records with ID, canonical name, source, status and namespaces. | `discover` |
| AC-2 | With a comparison active, searching a fragment of an advertised name lists the observed name with its endpoint and capture time, and opening it shows the registry record it is asserted to be. | `discover`, `inspect-selection` |
| AC-3 | With tool-orchestrator stopped, the catalog shows "Catalog unavailable"; with no match it shows "No tools match". | `discover.failure` |
| AC-4 | Comparing `root` with `consumer:llm-bot` shows each side's endpoints with capture time and state, and rows marked same, different spelling, only on one side. | `compare-configurations` |
| AC-5 | A tool advertised by two endpoints of one side appears once, with both endpoint names. | `compare-configurations.effect` |
| AC-6 | A name without an identity assertion is its own row and is never grouped with another spelling. | `compare-configurations.effect` |
| AC-7 | With one endpoint failing, the other captures stay visible, the failed endpoint is marked with Retry, and no row is shown as absent on that side. | `compare-configurations.failure` |
| AC-8 | Refresh keeps the configuration selections, the filters and the selection when it still exists. | `compare-configurations.preserve` |
| AC-9 | Inspecting `grockle` shows its steps, the condition, the two calls resolved to registry tools, and bindings, labelled as declared. | `inspect-selection` |
| AC-10 | The inspector shows recorded access requirements with the fixed note, and "Not recorded" for a missing output schema. | `inspect-selection` |
| AC-11 | A copied link opened in another browser by another authorized person reproduces the inquiry with new capture times. | `share-inquiry` |
| AC-12 | The same inquiry submitted through `tools.compare` and `tools.inspect` returns the same rows and inspection as the web application's API calls, and a `shareUrl` that opens it. | `share-inquiry`, UIS principle of equivalence |
| AC-13 | A link opened by a person without `tool:inspect` shows the no-access page; a link whose selection no longer exists says so. | `share-inquiry.failure` |
| AC-14 | Without credentials every `/api/v1/tools/*` route answers 401; with a token lacking the permission, 403. | preconditions |

### 11.3 Staging validation

Read-only unless a step says otherwise. Writes already approved by the human (H14):

- Migration 036, under the condition in §5.5 step 5 (dry-run shows exactly the two expected rows).
- The `tool:inspect` grant on the existing agent token row (§9). Check with a `SELECT` of `id` prefix and `permissions` before and after; never select or print a token value.

Every other write (each deploy, any other SQL, any flag) needs the human's confirmation at the time. Run `gcloud auth print-access-token >/dev/null; echo $?` before asking.

1. After the tool-orchestrator deploy: the maintained chat check (`node tools/staging-check/tool-args-check.js --context staging --verify-logs`) still passes. This guards the serving-path refactor.
2. `tools/list` on root and on `/mcp/utility` returns `_meta` with registry IDs; root now includes domain tools.
3. Walk AC-4, AC-9, AC-11 and AC-12 against staging data.
4. Sign in as `twitch:91960688` through Twitch (the human does this in a browser) and confirm the session shows `tool:inspect`. Sign in with Discord if configured. Record why a provider could not be used (§14.2 R1).

---

## 12. Work Packages

Each package is one or more intent-focused commits. "Done when" lists the evidence.

| WP | Title | Depends on | Done when |
|---|---|---|---|
| WP-C1 | Contracts: `src/types/tool-workbench.ts`, `src/common/tool-discovery/references.ts`, `compare.ts`, `src/common/mcp/registry-meta.ts`, `src/common/security/signed-token.ts` | — | unit tests of §11.1 for references, comparison, signed tokens pass |
| WP-O1 | Shared advertisement module; both serving paths use it | — | characterisation tests pass before and after; real-client tests pass |
| WP-O2 | `_meta` registry identity | WP-O1, WP-C1 | real-client test reads the key on root and namespace |
| WP-O3 | Root order and cap | WP-O1 | unit tests; docs updated |
| WP-O5 | Namespace normalisation and migration 036 | — | unit tests; migration dry-run output recorded |
| WP-O6 | `tool.advertisement.explain` | WP-O1, WP-C1 | unit tests for every reason |
| WP-O4 | Own-tool registry rows | WP-O1, WP-O2 | rows written at startup in a test; served and executable on `/mcp/tool-orchestrator`; root names unchanged |
| WP-A1 | `admin-ui` Bit skeleton: generator, config, module system, static serving, `/api/v1/session`, error envelope | WP-C1 | Bit starts locally; session route answers; static fallback works without a build |
| WP-A2 | Token authentication (bearer, and `POST /auth/token` to a session cookie), session cookie, logout, dev auto-grant, permission middleware | WP-A1, WP-C1 | supertest cases for 401, 403, 200; token sign-in sets a session |
| WP-A3 | Tools module: orchestrator client, observer, configurations, catalog, comparison, inspection, explanation routes | WP-A2, WP-O2 (WP-O6 for explanation) | API tests of §11.1; AC-1 to AC-10 and AC-14 through the API on local |
| WP-L1 | oauth-flow login routes and provider identity | WP-C1 | oauth-flow tests of §11.1 |
| WP-L2 | admin-ui OAuth sign-in and permission resolution for signed-in humans (§7.5) | WP-A2, WP-L1 | auth tests; a real sign-in with one provider (staging, or local when a provider refuses the staging URI) |
| WP-W1 | Web package, shell, session, login pages, build integration (`Dockerfile.base`, scripts) | WP-A1 | `npm run build:web` output served by the Bit |
| WP-W2 | Catalog view | WP-W1, WP-A3 | Vitest cases; AC-1 to AC-3 in the browser |
| WP-W3 | Comparison view and configuration picker | WP-W1, WP-A3 | AC-4 to AC-8 |
| WP-W4 | Inspector, composition view, explanation, share menu | WP-W2, WP-W3 | AC-9 to AC-11, AC-13 |
| WP-M1 | Dev MCP tools and admin-ui URL resolution | WP-A3 | unit tests; AC-12 |
| WP-D1 | Documentation (§10.4), env overlays, `architecture.yaml` | all | docs reviewed against the code |
| WP-V1 | Staging validation (§11.3) and verification report | all | report lists each AC with evidence |

Suggested order: WP-C1 → WP-O1 → WP-O2 → (WP-O3, WP-O5, WP-O6 in any order) → WP-A1 → WP-A2 → WP-A3 → WP-W1 → WP-W2 → WP-W3 → WP-W4 → WP-M1 → WP-L1 → WP-L2 → WP-O4 → WP-D1 → WP-V1.

- The workbench is usable with token sign-in after WP-W4; OAuth sign-in (WP-L1, WP-L2) does not block it. This is why the session cookie is part of WP-A2.
- `execution-plan.md` and `backlog.yaml` split these packages into backlog items and set the order actually followed: the specification's path first (contracts, identity, read API, web application, agent tools), then WP-O3, WP-O5, WP-O4, WP-L1 and WP-L2. Where the two differ, the backlog governs.
- WP-O4 is last among the orchestrator packages because it carries the most risk and nothing else depends on it: until it lands, root's own tools appear as unresolved names, which the workbench must handle anyway.

---

## 13. Decision Record

| ID | Decision | Why | Alternatives set aside |
|---|---|---|---|
| D-1 | A generic `admin-ui` Bit with modules; the tool workbench is module `tools`. | H1. One place for sessions, permissions and static files for future admin screens. | Serving from tool-orchestrator (puts web serving on the service llm-bot depends on); a local app started by `brat` (no stable share link). |
| D-2 | One HTTP read API serves both the browser and the agent tools. | UIS principle: equivalence across human and agent interfaces, no UI-only logic. H4. | Separate MCP tools on the Bit (they would be aggregated by tool-orchestrator and offered to the chat LLM). |
| D-3 | Comparison uses real `tools/list` captures, each with time and completion state. | UIS: "capture each endpoint's actual advertised list". | Asking tool-orchestrator what it would serve (a simulation, not an observation). |
| D-4 | admin-ui has `mcp.exposure: platform-only` and registers no domain MCP tool. | H4. | — |
| D-5 | Identity evidence is the `_meta` assertion on each advertised tool. Names are never parsed. | H6. Names are not invertible; canonical names are not unique; evidence arrives with the observation, so it cannot disagree with it. | A separate lookup read (can disagree after a registry cache refresh). |
| D-6 | Causes of absence come only from `tool.advertisement.explain`, on demand, labelled with their source. Otherwise "Unknown". | UIS: label unsupported causal explanations unknown. The shared builder makes the read cheap and exact. | Deriving causes in admin-ui from registry rows (duplicates orchestrator rules). |
| D-7 | Catalog search, filters and paging run in admin-ui over a cached `tool.list` snapshot. | The UIS names `tool.list` and `tool.get` as the catalog operations; 259 rows; the logic is shared by both interfaces. | A new search tool on tool-orchestrator (more surface for no present need). |
| D-8 | Root order becomes admin, domain, platform, with a deterministic order inside groups. | H7. The platform group alone exceeds the cap; the old rule serves no domain tool. | Raising the cap (does not fix the rule); capping each group separately (arbitrary quotas). |
| D-9 | Own tools get `internal:tool-orchestrator/<name>` rows; root keeps their bare names. | H7. Gives identity without renaming tools that callers use by bare name. | Serving them only under `tool-orchestrator.<name>` (breaks callers); `_meta` without rows (catalog still cannot find them). |
| D-10 | Namespaces are normalised at every writer and existing rows are migrated. | H7. | Rejecting invalid names at registration (the tool would silently not register). |
| D-11 | oauth-flow is the identity broker; admin-ui holds the session; the provider token is discarded. | H2. Client secrets and provider redirect URIs stay in one Bit; sign-in can never overwrite an integration token. | Running the OAuth exchange inside admin-ui (second holder of client secrets, second set of redirect URIs). |
| D-12 | Sign-in uses new routes under `/oauth/login/…`, not the generic `/:provider/:identity` routes. | The generic callback stores the token under a shared key and returns no user identity. | Reusing identity `operator` on the generic routes. |
| D-13 | Permissions for a signed-in human: operator list first, then role `admin` on `auth_users` through a configurable map. | H3. No operator role exists today; the list bootstraps access without a database row. | A new grants table (more than phase 1 needs). |
| D-14 | API-token authentication stays available to browsers as a fallback. | Agents need it (H4); Twitch does not accept non-HTTPS redirect URIs except localhost, which may block OAuth on staging. | OAuth only. |
| D-15 | Stateless signed session cookie; HMAC helper in `src/common/security`; `cookie` package for parsing. | No session store to operate; single instance. | Server-side sessions in Redis. |
| D-16 | Inquiry state lives only in the URL; one parameter set for URL, API and agent tools. | UIS `share-inquiry`; reproducibility. | Client-side stores. |
| D-17 | React, Vite, TypeScript in `web/admin-ui`, no component library. | H8. Small surface, few dependencies, semantic HTML for accessibility. | A component library (not requested; can be added per module later). |
| D-18 | "llm-bot as deployed" is read from llm-bot's `/_debug/mcp` connection list. | H5. It reports actual connections, not intended configuration; no llm-bot change needed. | Reading llm-bot's environment; a new llm-bot tool. |
| D-19 | Observations and registry snapshots are cached in memory for 15 s; nothing is stored. | Approved assumption; keeps catalog and comparison consistent within one interaction. | No cache (every keystroke re-observes); stored history (out of scope). |

| D-20 | The base class gets an option to skip its own `GET /`; admin-ui uses it so the web application is served at `/`. | BL-002: the base route is registered before any `setup` hook, so nothing mounted there can take `/`. | Serving the web application under a prefix (links would be `/ui/tools/...`, unlike the URLs in §8.2); removing the layer from Express's route stack (relies on internals). |
| D-21 | `web` is added to the staging sync list (without `node_modules` and `dist`) and `.dockerignore` excludes those directories anywhere. | BL-002: the sync list is fixed and omits `web`; a local `node_modules` would otherwise be copied into build contexts. | Listing web files in `additionalSyncPaths` (brittle); building the web application on the developer machine and syncing `dist` (the image build would depend on an uncommitted artifact). |
| D-22 | The staging admin-ui host port is **not** pinned (§10.3 said pin `ADMIN_UI_HOST_PORT`); PortManager assigns it, and `ADMIN_UI_PUBLIC_URL` / `OPERATOR_LOGIN_CLIENTS` are updated when it moves (it moved 3027 → 3028). | REQ-010: the human expects auto port assignment on deploy. Only strings that embed the port depend on it. | Pinning a port in the staging overlay. |
| D-23 | OAuth sign-in on staging relies on a manual redirect for now: the planned `OPERATOR_LOGIN_REDIRECT_BASE` is `http://localhost:3001` (commented in the staging overlay until `OPERATOR_LOGIN_SECRET` exists) and the visitor changes the host in the address bar; the §10.3 provider redirect URIs on `staging.bitbrat.lan` are not registered yet (BL-033). | REQ-010 item 5. | Registering staging redirect URIs before the first sign-in. |
| D-24 | `tool:inspect` was granted by the human on all four existing `api_tokens` rows, and a new row `sprint-75-check` (`tool:inspect` only, expires 2026-12-21) was created for the staging checks. §9 said grant the dev MCP token's row and issue no new token. | The dev MCP `.mcp.json` token is not an `api_tokens` row (BL-042), so it cannot carry the permission. REQ-012 (grant), REQ-017 (new token, approved). | Changing the dev MCP token (a secret move the agent may not make). |
| D-25 | Shared code changed outside the TA's scope: `CompositionRegistry` compiles a record's `definition` when the row has no compiled form (`src/common/composition/registry.ts`). | AC-9: the Postgres `compositions` table has no compiled column, so `composition.get` returned an empty body. REQ-019. | Re-registering the staging composition (REQ-018; would not fix other rows). |
| D-26 | The BL-019 evidence file is `evidence/bl-019-api-walk.md`, not `bl-019-staging-api.md` as its acceptance text says. | Named when the first walk was written. REQ-017. | Renaming (commits and later evidence already link it). |
| D-27 | AC-6 (a name without an identity assertion) and the 403 part of AC-14 are shown by tests, not on staging; both stay assigned to BL-038. | Staging has no unasserted advertisement (289 of 289 carry `_meta`) and every token there holds `tool:inspect`. REQ-028. | Creating a token without the permission or a fake endpoint on shared staging. |
| D-28 | The web application checks `env` before any API call and shows the wrong-environment page with a link that opens the same inquiry on the environment the user is on (§8 asked only for the message). | One request fewer, and a way forward. BL-025, REQ-026. | Showing only the API's 409 message. |
| D-29 | `tools.compare` `totalRows` counts the rows **after** `differencesOnly`, so `truncated` means "`limit` cut rows" (§9 names the fields but not what they count). | Unambiguous meaning for an agent. BL-026, REQ-027. | Counting before `differencesOnly`. |
| D-30 | `shareUrl` page: `tools.inspect` opens beside Compare when `a` and `b` are given, otherwise beside Catalog; `tools.explain` opens the tool's inspection on Catalog. | §9 does not name the page. BL-026, REQ-027. | Always Catalog. |
| D-31 | `discoverServicePort` refuses compose service names outside `[a-z0-9][a-z0-9_-]*` before building a shell command. | The name becomes part of a `docker ps` command run locally or over SSH. BL-026, REQ-027. | Quoting only. |

Record any deviation made during implementation as a new row here, with the request-log turn that approved it.

---

## 14. Gaps, Risks, Open Items and Follow-ups

### 14.1 Where the specification cannot be fully met today

| UIS item | Gap | Handling |
|---|---|---|
| `inspector.information`: output schemas | No registry row records one. | Shown as "Not recorded". |
| `inspector.information`: recorded access requirements | All rows have empty requirements on staging. | Shown as recorded (empty), with the fixed note. |
| `inspector.information`: composition version | The registry row has no version; `composition.get` returns the latest. | Version is taken from the returned definition. A selection cannot pin an older version in phase 1. |
| `compare-configurations`: causal explanation | Only what `tool.advertisement.explain` can prove. | Otherwise "Unknown". |
| `domain`: configuration | Only root, namespace lists and llm-bot. reflex and other consumers are not presets. | Listed in the guide. |
| `discover`: observed names | Only names from the endpoints of the active `a` and `b` configurations are searched. | Stated in the catalog view. |

### 14.2 Risks

| ID | Risk | Mitigation |
|---|---|---|
| R1 | Twitch's published rule accepts a non-HTTPS redirect URI only for `localhost`. Staging is reached over plain HTTP (no listener on 443 was seen). The human states `staging.bitbrat.lan` will work (H10); this was not tested. | Register the URIs first (S1). If a provider console or the sign-in itself refuses the URI, record it and use token sign-in (D-14) until an HTTPS address exists. |
| R2 | Refactoring both serving paths can change names llm-bot relies on. | Characterisation tests first (WP-O1); staging chat check (§11.3). |
| R3 | The root order change alters what a root-mode consumer sees. | Deterministic rule, log event, documentation. Confirmed by the human (H11). |
| R4 | Own-tool rows interact with lifecycle handling or duplicate checks in ways not seen in reading. | WP-O4 is isolated and last; dedicated tests; rows written outside `registerTool`. |
| R5 | `web/` not reaching the remote build context. | Confirmed by BL-002: it does not today. Fixed by D-21 in BL-020; the first deploy that includes the web build (BL-022) shows `index.html` inside the staging container. |
| R6 | Tokens and session cookies travel over plain HTTP on the staging LAN. | Accepted for phase 1 by H2/H3 context; `Secure` is set whenever HTTPS is used; note in the service doc. |
| R7 | A new Bit's `bit.*` tools may fail to register because `registerTool` rejects duplicate canonical names (read in code, not reproduced). admin-ui's own `bit.*` tools would then be missing from the registry. | Does not affect the workbench. Follow-up F1; record what staging shows after the admin-ui deploy. |

### 14.3 Resolved items and human setup

All six open items were answered on 2026-12-11.

| ID | Item | Resolution |
|---|---|---|
| O1 | Browser-facing URL of oauth-flow; redirect URI registration | Host `staging.bitbrat.lan` (H10); values in §10.3. Registration is setup step S1. |
| O2 | New root order | Confirmed (H11). |
| O3 | First operators | `twitch:91960688` (H12). |
| O4 | Role name `admin` | Agreed (H13). Giving a user this role also affects chat tool RBAC wherever a tool requires `admin` (none on staging today). |
| O5 | Migration 036 on staging | Approved (H14); condition in §5.5 step 5. |
| O6 | Agent token with `tool:inspect` on staging | Approved (H14); granted on the existing agent token row (§9). |

Steps only the human can do, needed before OAuth sign-in is validated on staging (WP-V1). They do not block any other work package.

| ID | Step |
|---|---|
| S1 | Register the two staging redirect URIs of §10.3 in the Twitch and Discord developer consoles. |
| S2 | Put `OPERATOR_LOGIN_SECRET` and `ADMIN_UI_SESSION_SECRET` into `.secure.staging/.env`, and the non-secret staging keys of §10.3 into the staging overlays (untracked). |

### 14.4 Follow-ups found during research, out of scope

| ID | Finding | Evidence |
|---|---|---|
| F1 | `ToolRegistry.registerTool` rejects a row whose canonical name already exists; discovery of a new Bit's `bit.*` tools likely fails. | `modules/registry/tool-registry.ts:52-66`; not reproduced |
| F2 | Two namespace conventions: staging rows carry origin-Bit names from a Sprint 68 SQL update; new rows get heuristic paths from `assignNamespaces`. | §2.3; `planning/sprint-68-e9oklk/SPRINT-SUMMARY.md:98-107` |
| F3 | Advertised names contain `/` from namespace paths; documentation in code says MCP names allow only `A-Za-z0-9_-.`. | `tool-orchestrator-service.ts:1626-1628` |
| F4 | `brat fleet` and dev MCP `fleet.list`/`fleet.info` build a tool-gateway style transport on the api-gateway URL; tool-gateway is inactive. | reported from reading `tools/brat/src/fleet/`; not run |
| F5 | `mcp.exposure` is not enforced at runtime (`isDomainExposed` is never called). | `src/common/base-server.ts:1839` |
| F6 | oauth-flow generic routes accept any `:identity`; state has no replay protection and falls back to `'dev-secret'`. | `src/services/oauth/routes.ts`, `src/services/twitch-oauth.ts:37-55` |
| F7 | tool-orchestrator `POST /v1/tools/:tool` checks only that the header starts with `Bearer `. | `tool-orchestrator-service.ts:568-579` |
| F8 | llm-bot's derived spellings (`mcp:<name>`, then a sanitised name cut at 128 characters) are not visible in the workbench. | H9; `documentation/guides/tool-orchestrator.md:195` |
| F9 | Move catalog search into tool-orchestrator when the registry passes about 2,000 rows. | §6.5 |
