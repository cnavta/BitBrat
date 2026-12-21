# Tool Namespace Redesign: Revised Namespaces and Assignments

Sprint 381 (sprint-381-td8yje). Status: **revision 4, all decisions recorded (D1–D6, Q1–Q8; 2026-12-18)**. Basis for `execution-plan.md` and `backlog.yaml`. Source data: staging Postgres (`platform_tool_registry`, `platform_tool_namespaces`, `reflexes`, `compositions`), read 2026-12-17/18.

**What**: a namespace is a **purpose-targeted view** of the tool registry. A tool can be in several views. Every functional tool is in exactly one **capability** namespace (what it does), and may also be in **purpose views** (who uses it, for what). The control plane (`bit.*`) lives only under `fleet/<service>`.
**Why**: today each tool's namespace is the name of the server it came from. 74% of registry tools are `bit.*` control-plane copies, and they ride along into every agent's tool list. Tool names also carry their namespaces, so the more views a tool is in, the longer its name gets.
**How**: 6 top-level namespaces + `external` and `unassigned`; 15 capability leaves of 2–9 tools (+1 reserved for OBS); purpose views on top of them. Tool names become short `<noun>.<verb>` names that do not depend on membership. Assignments live in `architecture.yaml`.

Token figures are estimates: `(description chars + inputSchema JSON chars) / 4`. They leave out the tool name and the provider's framing, so they are a lower bound that is still good for comparing options.

### Decisions recorded

| # | Decision | Effect on this design |
|---|---|---|
| D1 | Keep multi-membership: namespaces are purpose-targeted views | Capability namespaces + purpose views (§2, §3.2). The single-home rule from revision 1 is dropped. |
| D2 | Rename as needed; simple, meaningful names | Name rule independent of namespaces (§5.1) + a rename list (§4.3) |
| D3 | Tavily → `research/web` | §4.1 |
| D4 | `ban_user` is in both admin and chat | `user.ban` in `admin/identity` and in view `chat/moderation` (§3.2) |
| D5 | Top-level names approved | `chat`, `research`, `data`, `automation`, `admin`, `fleet` (+ `external`, `unassigned`) |
| D6 | Assignment source of truth in `architecture.yaml` | §5.2 |
| Q1 | llm-bot does not get `user.ban` by default | Chat profiles list `chat/*` leaves explicitly, not `chat` (§5.4) |
| Q2 | Rename in source | Owned tools renamed in `registerTool`; old rows retired; registry display name only for external tools (§5.3) |
| Q3 | YAML seeds, manual edit wins | §5.2 |
| Q4 | Reserve a namespace for OBS | `automation/stream` (§3.1) |
| Q5 | `chat/memory` view now; `chat/reminders` after the schedule schema trim | §3.2; `chat/reminders` is a follow-up (§7) |
| Q6 | `tool.get_metrics` → `tool.invocations` now; merge with `tool.metrics` later | §4.1; merge is a follow-up (§7) |
| Q7 | `grockle` → `image.generate_with_notes` | §4.1, §5.3 |
| Q8 | OBS reflexes not runnable while obs-mcp is inactive: known issue | Out of scope; §1.4 |

---

## 1. Current State (staging)

### 1.1 Registry

| Measure | Value |
|---|---|
| Active tools | 289 (258 `mcp`, 30 `internal`, 1 `composition`) |
| `bit.*` control-plane tools | **215 (74%)**, about 10.7k tokens: 11 per Bit × 17 Bits, plus 14 each for llm-bot and query-analyzer (`bit.llm.*`) |
| Functional tools | 74, about 13.2k tokens |
| Tools with `tags` / RBAC set | 0 / 0 |
| Namespace values on tools | 26: 21 server names, plus 5 on `grockle` (`domain, domain/creative, domain/image, creative/image, ai/generation`) |

**Assignment pattern**: each discovered tool's `namespaces` is `[<origin server>]`. tool-orchestrator's own rows are forced to `["tool-orchestrator"]` (`own-tool-rows.ts:104`). Imports default to `["external"]` (`import-policy.ts:48`). The Sprint 67 heuristic `assignNamespaces` (`tool-registry.ts:1301`) runs only when a new row arrives with none.

| Namespace (= server) | Tools | `bit.*` | Functional tools | ~Tokens |
|---|---|---|---|---|
| tool-orchestrator | 30 | 11 | tool.* (9), composition.* (6), model.* (4) | 3,600 |
| utility | 25 | 11 | bid.* (8), counter.* (6) | 2,290 |
| claim-check / event-stream-analyzer / reflex | 17 each | 11 | 6 each | 1,010 / 1,340 / 2,250 |
| scheduler / story-engine-mcp | 16 each | 11 | 5 each | 3,180 / 1,110 |
| auth / event-router / state-engine | 14 each | 11 | 3 each | 920 / 1,080 / 830 |
| llm-bot, query-analyzer | 14 each | 14 | none | 750 each |
| image-gen-mcp | 12 | 11 | generate_image | 660 |
| api-gateway, context-pack, disposition-service, ingress-egress, oauth-flow, persistence | 11 each | 11 | none | 545 each |
| tavily-web-search | 2 | 0 | tavily-search, tavily-extract | 770 |
| domain (+4 more on grockle) | 1 | 0 | grockle | 70 |

### 1.2 `platform_tool_namespaces`

| Finding | Detail |
|---|---|
| 32 rows, **25 unused** | Left over from the Sprint 67 heuristic: `admin`, `platform`, `platform/*` (9), `configuration`, `feature-flags`, `logging`, `monitoring`, `domain/analytics`, `domain/data`, `domain/storytelling`, `domain/streaming`, `platforms/obs`, `video/production`, `creative/writing`, `ai/models`, `tooling`, `external` |
| Counts are stale | `admin` and `platform/admin` both say 222; actual 0 |
| 19 namespaces in use have no row | Every server-name namespace except `tool-orchestrator`, `tavily-web-search` |
| No description or audience | `tags` always `[]` |

### 1.3 Mechanics that constrain the design

| Mechanic | Location | Consequence |
|---|---|---|
| `/mcp/<ns>` serves tools with a namespace equal to `<ns>` or starting with `<ns>/` | `postgres-store.ts` `array-prefix-match`; `tool-registry.ts:248` | Parents serve their leaves. **A view placed under a parent is pulled in by anyone who lists the parent** (relevant to `chat/moderation`, Q1). |
| A consumer lists namespaces in `TOOL_ORCHESTRATOR_NAMESPACES`, one connection each | `namespace-endpoints.ts`, `mcp-client-profile.ts` | An agent profile is a list of namespaces |
| A tool reachable through two connections is registered once; it stays while any connection still serves it | `client-manager.ts:302` (Sprint 73 D8) | **Multi-membership costs no extra tokens** when a consumer lists overlapping views, *provided the name is the same on every endpoint* |
| **Advertised name = all namespaces joined with `.` + `.` + canonicalName** | `advertisement-builder.ts:66-87` | Today, every added view makes the name longer and renames the tool everywhere. `grockle` reaches llm-bot as `domain_domain_creative_domain_image_creative_image_ai_generation_grockle`. Must change (§5.1). |
| llm-bot sanitizes names to `[a-zA-Z0-9_-]`, max 128 | `llm-bot/tools/registry.ts:147` | `bid.create` → `bid_create` |

### 1.4 Consumers and references

| Item | Detail |
|---|---|
| llm-bot (staging) | `utility,image-gen-mcp,domain,creative/image`: 38 tools, **22 of them `bit.*`**, about 3,020 tokens (36% control plane) |
| `TOOL_ORCHESTRATOR_NAMESPACES` placement | In the shared staging stack env, so every container gets it; only llm-bot acts on it |
| Composition `grockle` | Calls `mcp:get_state`, `mcp:generate_image` (affected by renames) |
| Reflexes (10) | Tool actions: `mcp_counter_increment`, `mcp_bid_submit` (names unchanged by §4.3); `mcp_obs-*` ×5 (**obs-mcp is `active: false`; its tools are not in the registry**, see Q4) |

---

## 2. Model

| Concept | Definition | Rule |
|---|---|---|
| **Capability namespace** | Groups tools by what they do (`chat/bidding`, `automation/schedules`) | Every functional tool is in **exactly one**. Together they partition the functional tools, so the catalog has no gaps and no ambiguity. |
| **Purpose view** | A curated, cross-cutting set for one agent purpose (`chat/moderation`, `admin/diagnostics`) | Optional, any number per tool. Holds tools whose capability namespace is elsewhere. |
| **Control plane** | `bit.*` of one Bit | Only in `fleet/<service>`. Never in a capability namespace or a view. |
| **Membership set** | `data.namespaces` of a registry row | Unordered; at least 1 entry (sprint 380 Q-3 `last-membership`) |
| **Tool name** | What an agent sees | Does not depend on membership (§5.1) |

### Principles

| # | Principle |
|---|---|
| P1 | Group by agent task, not by server |
| P2 | Control plane never shares a namespace with functional tools |
| P3 | Exactly one capability namespace per functional tool; any number of purpose views |
| P4 | Capability leaf: 2–10 tools, ≤ about 3k tokens. A view may be smaller (1 tool is fine). |
| P5 | At most 2 levels for functional namespaces; `fleet/<service>`, `external/<server>`, `unassigned/<server>` are the only 3rd-level paths |
| P6 | Names do not depend on membership; adding or removing a view never renames a tool |
| P7 | Fail closed: a tool with no mapping goes to `unassigned/<server>`, which no profile includes |
| P8 | Sensitive tools enter chat-facing views only deliberately, one tool at a time (no RBAC is set today, so membership is the real guard) |

---

## 3. Namespace Tree

```
chat/                    Audience-facing interaction
  chat/creative            [cap]  image generation
  chat/story               [cap]  choose-your-own-adventure sessions
  chat/bidding             [cap]  audience auctions / guess-the-number
  chat/counters            [cap]  audience counters and tallies
  chat/moderation          [view] moderation actions for a chat agent           (D4)
  chat/memory              [view] read per-user and world state                 (Q5)
research/
  research/web             [cap]  web search and extraction                     (D3)
data/
  data/state               [cap]  key/value world and user state
  data/claims              [cap]  claim-check event snapshots and blobs
automation/
  automation/schedules     [cap]  time-based events
  automation/reflexes      [cap]  pattern → tool reflexes
  automation/routing       [cap]  event-router JsonLogic rules
  automation/observers     [cap]  event-stream observers and metrics
  automation/stream        [cap]  OBS / stream production control (reserved; obs-mcp inactive)
admin/
  admin/tools              [cap]  tool registry, health, metrics, advertisement
  admin/compositions       [cap]  composition registry
  admin/models             [cap]  model registry and metrics
  admin/identity           [cap]  users, bans and API tokens
  admin/diagnostics        [view] read-only troubleshooting across services
fleet/
  fleet/<service>          bit.* of one Bit
external/<server>          imported tools awaiting review
unassigned/<server>        tools with no mapping (fail closed)
```

### 3.1 Capability namespaces

| Namespace | Description (→ `platform_tool_namespaces.description`) | Audience | Tools | ~Tokens |
|---|---|---|---|---|
| `chat/creative` | Generate images for chat users | chat | 2 | 185 |
| `chat/story` | Run interactive choose-your-own-adventure stories | chat | 5 | 570 |
| `chat/bidding` | Run audience bidding sessions and read results | chat | 8 | 970 |
| `chat/counters` | Create and update audience counters | chat | 6 | 775 |
| `research/web` | Search the web and extract page content | chat, operator | 2 | 770 |
| `data/state` | Read state keys and propose state mutations | chat, operator | 3 | 290 |
| `data/claims` | Retrieve event snapshots and temporary blobs by claim | platform services | 6 | 465 |
| `automation/schedules` | Create and manage scheduled events | operator | 5 | 2,635 |
| `automation/reflexes` | Create, test and manage reflexes | operator | 6 | 1,705 |
| `automation/routing` | Create and inspect routing rules | operator | 3 | 530 |
| `automation/observers` | Manage event-stream observers and read their metrics | operator | 6 | 795 |
| `automation/stream` | Control stream production (OBS scenes, sources, media) | operator, reflexes | 0 today (obs-mcp inactive); reserved | n/a |
| `admin/tools` | Inspect, configure and trace registry tools | admin | 9 | 1,130 |
| `admin/compositions` | Register and manage tool compositions | admin | 6 | 1,015 |
| `admin/models` | Register models and read model metrics | admin | 4 | 965 |
| `admin/identity` | Manage users, bans and API tokens | admin (restricted) | 3 | 380 |
| `fleet/<service>` | Control plane of one Bit | ops, `brat fleet` | 11 or 14 | 545 or 755 |

### 3.2 Purpose views

| View | Purpose | Members (capability namespace) | Tools | ~Tokens |
|---|---|---|---|---|
| `chat/moderation` | Let a chat agent act on abusive users (D4) | `user.ban` (admin/identity) | 1 | 115 |
| `chat/memory` | Let a chat agent read stored user notes and world state, without write access (Q5) | `state.get` (data/state) | 1 | 60 |
| `admin/diagnostics` | Read-only troubleshooting of a request or a misbehaving tool, without any write tool | `tool.trace`, `tool.health`, `tool.metrics`, `tool.invocations` (admin/tools); `model.metrics` (admin/models); `claim.event.status`, `claim.event.retrieve` (data/claims); `reflex.stats` (automation/reflexes); `observer.metrics` (automation/observers) | 9 | 935 |

Deferred view (Q5): `chat/reminders` (`schedule.create`, `schedule.list`, `schedule.delete` for "remind me in 10 minutes"), after the schedule schema trim (§7).

**Parent totals** (tools counted once): `chat` 23 / about 2.6k tokens (includes the views `chat/moderation` and `chat/memory`; chat profiles list leaves, Q1) · `automation` 20 / 5.7k · `admin` 22 / 3.5k (`admin/diagnostics` adds 4 tools from outside `admin`: about 3.8k total) · `data` 9 / 755 · `fleet` 215 / 10.7k.

---

## 4. Assignments

### 4.1 Functional tools (74), with new names

| Capability namespace | New name ← current name | Extra views |
|---|---|---|
| `chat/creative` | `image.generate` ← generate_image | |
| `chat/creative` | `image.generate_with_notes` ← grockle (composition) | |
| `chat/story` | `story.start` ← start_story · `story.get_scene` ← get_current_scene · `story.take_action` ← process_action · `story.save_scene` ← commit_scene · `story.update_world` ← update_world_state | |
| `chat/bidding` | `bid.create`, `bid.submit`, `bid.list`, `bid.close`, `bid.results` (unchanged) · `bid.highest` ← bid.getMax · `bid.lowest` ← bid.getMin · `bid.closest` ← bid.getClosest | |
| `chat/counters` | `counter.create`, `counter.get`, `counter.increment`, `counter.list`, `counter.snapshot`, `counter.delete` (unchanged) | |
| `research/web` | `web.search` ← tavily-search · `web.extract` ← tavily-extract | |
| `data/state` | `state.get` ← get_state | **chat/memory** |
| `data/state` | `state.list` ← get_state_prefix · `state.propose` ← propose_mutation | |
| `data/claims` | `claim.event.retrieve`, `claim.event.status` | admin/diagnostics |
| `data/claims` | `claim.event.exists`, `claim.blob.store`, `claim.blob.retrieve`, `claim.blob.exists` (unchanged) | |
| `automation/schedules` | `schedule.create` ← create_schedule · `schedule.get` ← get_schedule · `schedule.list` ← list_schedules · `schedule.update` ← update_schedule · `schedule.delete` ← delete_schedule | |
| `automation/reflexes` | `reflex.stats` | admin/diagnostics |
| `automation/reflexes` | `reflex.create`, `reflex.update`, `reflex.delete`, `reflex.list`, `reflex.test` (unchanged) | |
| `automation/routing` | `rule.create` ← create_rule · `rule.get` ← get_rule · `rule.list` ← list_rules | |
| `automation/observers` | `observer.metrics` ← event_stream_analyzer.metrics.get | admin/diagnostics |
| `automation/observers` | `observer.create`, `observer.update`, `observer.remove`, `observer.list`, `observer.status` ← event_stream_analyzer.observer.* | |
| `admin/tools` | `tool.trace` ← tool.trace_request · `tool.health` ← tool.get_health · `tool.metrics` · `tool.invocations` ← tool.get_metrics (Q6) | admin/diagnostics |
| `admin/tools` | `tool.list`, `tool.get`, `tool.refresh_health` (unchanged) · `tool.configure` ← tool.update_config · `tool.explain` ← tool.advertisement.explain | |
| `admin/compositions` | `composition.register`, `composition.get`, `composition.list`, `composition.list_tools`, `composition.stats`, `composition.delete` (unchanged) | |
| `admin/models` | `model.metrics` ← model.get_metrics | admin/diagnostics |
| `admin/models` | `model.register`, `model.get`, `model.list` (unchanged) | |
| `admin/identity` | `user.ban` ← ban_user | **chat/moderation** |
| `admin/identity` | `user.update` ← update_user · `token.create` ← create_api_token | |

### 4.2 Control plane (215)

| Namespace | Tools | Advertised as |
|---|---|---|
| `fleet/<service>` for api-gateway, auth, claim-check, context-pack, disposition-service, event-router, event-stream-analyzer, image-gen-mcp, ingress-egress, oauth-flow, persistence, reflex, scheduler, state-engine, story-engine-mcp, tool-orchestrator, utility | `bit.info`, `bit.health`, `bit.readiness`, `bit.config.get`, `bit.config.describe`, `bit.flags.get`, `bit.flags.set`, `bit.log.level`, `bit.drain`, `bit.restart`, `bit.shutdown` | `<service>.bit.health` etc. (§5.1) |
| `fleet/llm-bot`, `fleet/query-analyzer` | the 11 above + `bit.llm.model`, `bit.llm.promptPreview`, `bit.llm.toolFilter` | same |

`bit.*` names are the platform control-plane contract (`documentation/reference/bit-control-plane.md`) and are not renamed.

### 4.3 Naming convention (D2)

| Rule | Example |
|---|---|
| `<noun>.<verb>`; lowercase; `_` between words | `schedule.create`, `story.take_action` |
| The noun is the thing acted on, not the service | `observer.*`, not `event_stream_analyzer.observer.*` |
| Standard verbs: `get`, `list`, `create`, `update`, `delete`; domain verbs where clearer | `bid.submit`, `bid.close`, `story.take_action` |
| Names already following the rule stay | `bid.*`, `counter.*`, `reflex.*`, `claim.*`, `composition.*` |

38 of 74 functional tools are renamed; 36 keep their names. The new names are shorter on average (for example, `event_stream_analyzer.observer.create` (37 chars) becomes `observer.create` (15)).

### 4.4 Namespace table rows

| Action | Rows |
|---|---|
| Delete | all 32 current rows (backup table first, as migration 036 did) |
| Create | 16 capability leaves (incl. reserved `automation/stream`), 2 views, 6 parents, 19 `fleet/<service>`; each with `description`, `audience`, `kind` (`capability` / `view` / `fleet` / `holding`) |
| Stop storing `toolCount` | compute it when read |

---

## 5. Required Mechanics Changes

### 5.1 Name rule (P6)

| | Rule |
|---|---|
| Today | all namespaces + `.` + canonicalName |
| **New** | `bit.*`: always `<origin service>.<canonicalName>`. Everything else: `advertisedName` if the mapping sets one (external tools only, e.g. `web.search`), else canonicalName. |

On staging, 215 of 289 rows share a canonical name with another row; all are `bit.*`, and every functional name is unique. Qualifying `bit.*` **always** (rather than "when shared") keeps a name from changing when some other row appears later. A functional tool whose advertised name would collide with an existing row's is refused at registration (logged, row not written), so names stay unique without a qualifier. The name is identical on every endpoint, so overlapping views are deduplicated by llm-bot (§1.3), and membership edits never rename a tool.

### 5.2 Assignments in `architecture.yaml` (D6)

Proposed: a central `toolNamespaces` section, because a view spans services and needs one owner (Q3 covers the edit model):

```yaml
toolNamespaces:
  chat/bidding:
    kind: capability
    description: Run audience bidding sessions and read results
    audience: [chat]
    tools: ["utility:bid.*"]                 # <service>:<canonicalName glob>
  chat/moderation:
    kind: view
    description: Let a chat agent act on abusive users
    audience: [chat]
    tools: ["auth:user.ban"]
  research/web:
    kind: capability
    description: Search the web and extract page content
    audience: [chat, operator]
    tools:
      - { match: "tavily-web-search:tavily-search", as: web.search }   # external: advertised-name override
      - { match: "tavily-web-search:tavily-extract", as: web.extract }
  # fleet/<service> is implicit: every bit.* → fleet/<origin service>
  # no match → unassigned/<origin service>
```

Edit model (Q3): YAML sets memberships for new rows and for rows nobody has edited by hand. A row edited through sprint 380's flow carries the `namespaceAssignment` marker and keeps its memberships; admin-ui shows where it differs from YAML so the change can be written back to `architecture.yaml` by PR. Deleting the row ends the override.

When obs-mcp is reactivated, its tools map to `automation/stream` (`obs-mcp:*`). Its 5 reflexes reach tools by name, not by namespace, so they are unaffected by the mapping.

Validation at load: every functional tool is matched by exactly one `capability` entry; `view` entries may only list tools that have a capability; no `bit.*` in capability or view entries. This section also replaces the contents of `platform_tool_namespaces` (description, audience, kind).

### 5.3 Rename mechanics

The registry ID derives from the tool name (`mcp:<name>`), so a rename creates new rows (Q2).

| Affected | Count | Action |
|---|---|---|
| Service `registerTool` names | 35 tools in 9 services | Rename in source |
| `grockle` composition | 1 (`mcp:get_state`, `mcp:generate_image`, and its own name) | New version with new calls |
| Reflex actions | 0 (`counter.increment`, `bid.submit` unchanged) | none |
| Old registry rows / `tool_usage` / metrics history | 38 rows | Retire old rows; history keeps the old IDs |
| External `tavily-*` | 2 | No source to change: registry-level display name (Q2) |
| Text that names old tools | scheduler guide context pack (`src/common/context/packs.ts`), composition-register guidance (`tool-orchestrator-service.ts:1251`, `tool-gateway.ts:666`), about 25 files under `documentation/`, `CLAUDE.md` | Update |

### 5.4 Consumer profiles

| Consumer | Profile | Tools | ~Tokens |
|---|---|---|---|
| llm-bot today | `utility,image-gen-mcp,domain,creative/image` | 38 (22 `bit.*`) | 3,020 |
| llm-bot, same functions | `chat/creative,chat/bidding,chat/counters` | 16 | 1,930 (−36%) |
| **llm-bot, recommended** | `chat/creative,chat/story,chat/bidding,chat/counters,chat/memory` | 22 | 2,560 |
| llm-bot + moderation (deliberate opt-in) | the above + `chat/moderation` | 23 | 2,675 |
| llm-bot + research | recommended + `research/web` | 24 | 3,330 |
| llm-bot + state writes | recommended with `data/state` instead of `chat/memory` | 24 | 2,790 |
| Operator agent | `automation,data/state` | 23 | 6,000 |
| Admin agent | `admin` (incl. diagnostics) | 26 | 3,780 |
| Troubleshooting agent | `admin/diagnostics` | 9 | 935 |
| Ops agent for one Bit | `fleet/<service>` | 11 | 545 |

Move `TOOL_ORCHESTRATOR_NAMESPACES` from the shared stack env to llm-bot's service env.

---

## 6. Coordination with Sprint 380

Sprint 380 builds audited add/remove of namespace memberships (admin-ui, `tool.namespaces.project`).

| 380 assumption | After this design | Action |
|---|---|---|
| Multi-membership | Kept (D1) | Compatible |
| Membership edit renames the tool on every endpoint (380 TA §2, `advertisement-builder.ts:66-87`) | **No rename** (§5.1) | 380's projection drops the rename case; simpler |
| `unseen-namespace`: only namespaces some row already has (Q-4) | New namespaces come from `architecture.yaml` and the migration | Land this sprint's namespace rows before 380's first staging walkthrough, or the walkthrough targets namespaces that are about to disappear |
| Manual edit owns the row's memberships (`namespaceAssignment`, 380 TA §4.7) | YAML seeds; manual edit wins (Q3) | Compatible; 380's marker is the override signal |
| `own` rows never editable, forced to `tool-orchestrator` | Own rows map to `admin/*` | Change `own-tool-rows.ts:104` to read the mapping |

---

## 7. Follow-ups (recommended, not required)

| Item | Benefit |
|---|---|
| Collapse the 215 `bit.*` rows into 11 parameterized `fleet.*` tools (`fleet.health({ bit })`) on tool-orchestrator | −204 rows; whole fleet for about 600 tokens instead of 10.7k; enables a `fleet/health` view for `admin/diagnostics` |
| Trim `schedule.create` + `schedule.update` schemas (10k chars, 40% of all functional schema text) | `automation/schedules` from about 2.6k to under 1k tokens; makes `chat/reminders` affordable |
| Add the `chat/reminders` view (Q5) once the schedule schemas are trimmed | Chat agents can set reminders at an acceptable token cost |
| Merge `tool.invocations` into `tool.metrics` (Q6) | One metrics tool instead of two overlapping ones |
| RBAC on `admin/identity`, `chat/moderation`, and `fleet/*` writes (`bit.shutdown`, `bit.restart`, `bit.flags.set`) | Defense in depth beyond membership (P8) |

---

## 8. Open Questions

None. All decisions are recorded in the table at the top (D1–D6, Q1–Q8). Implementation-level decisions are in `execution-plan.md` §4.
