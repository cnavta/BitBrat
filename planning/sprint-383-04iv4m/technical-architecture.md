# Star Citizen Telemetry Integration: Architecture Brief

Sprint 383 (sprint-383-04iv4m). Status: **reference only, not approved for implementation (closed 2026-12-28)**.

> **Outcome**: the human decided to build this integration as an app outside this repository (Request 4). Nothing in this brief is planned work here: decisions D1-D7 were not taken, and no execution plan was written. The API analysis (§1), signal catalog (§4), action gates (§6) and code gaps (§8) remain usable as input for the external app.
>
> **Revision after draft r1 (Request 3)**: the licence reading in §1.3 was corrected, and §2.1 adds the derived-events analysis. Where §2.1 differs from §3-§7, §2.1 is the later recommendation; §3-§7 were not reworked.

**What**: a local companion process, **`sc-link`**, runs on the player's gaming PC. It is the only component that talks to the game's gRPC `GameTelemetryService`. It reduces the 20 Hz frame stream to **session state, a low-rate situation snapshot, and discrete signals**, and sends them over an authenticated WebSocket to a new platform Bit, **`star-citizen-gateway`**. That Bit owns the live session model. It turns signals into `system.starcitizen.*` events for the routing pipeline, gives agents MCP tools and prompt context, and relays game-action commands back to `sc-link`, but only when the player asked for them.

**Why this shape**: the game serves telemetry only on `127.0.0.1:2942`, unencrypted, at 20 Hz. BitBrat runs on a server. Something has to run on the player's machine, and the raw stream must never reach the message bus (about 1.7M frames a day).

**Blocker**: the SDK licence (§4–5) restricts moving telemetry off the player's device, and bars telemetry-driven or non-player-initiated game actions. This shapes the design, and **decision D1 must be made before implementation** (§2).

Sources:
- SDK `sc-5.0.4` from `github.com/cig-oss/starcitizen-sdk` (proto files `api.proto` and `types.proto`, `docs/telemetry-service.md`, `SCHEMAS.md`, `LICENSES/LicenseRef-StarCitizen-Developer-Terms.txt`).
- The developer portal at `developers.robertsspaceindustries.com/sc/sdk/5.0.0/telemetry/`.
- The repo at `69195c6b`.

---

## 1. The Telemetry Service (what we are integrating)

### 1.1 Interface

| Aspect | Fact | Design consequence |
|---|---|---|
| Transport | gRPC (HTTP/2) hosted **by the game client**. Package `sc.game.telemetry.v1`, service `GameTelemetryService`. | Needs a gRPC client. The repo has none, and there is no `@grpc/*` or `protobufjs` dependency. |
| Address | `127.0.0.1:2942` by default. **External** access (`grpc.client.server.external=1`) binds `0.0.0.0` with **no TLS**. | The platform cannot dial in. A local edge process is required (§3.1). Never ask players to enable External. |
| Auth | Metadata `authorization: Bearer <passphrase>`, set by the player in-game. Wrong passphrase → `UNAUTHENTICATED`. A burst of bad passphrases → `RESOURCE_EXHAUSTED` for about 1 s. No passphrase yet → `UNAVAILABLE`. Regenerating the passphrase closes open streams with `UNAUTHENTICATED`. | The passphrase stays on the edge and never goes to the platform. The edge needs a re-prompt flow and must not retry-storm. |
| `TelemetryStream` | Server-streaming, full frames every `stream.interval.ms` (default 50 ms). No subscriptions or field selection. | All reduction happens at the edge. |
| `ListTriggerableActions` | Unary. Returns `{action_name, category, holdable}`. | Gives a dynamic action catalog for the agent tool. |
| `TriggerGameAction` | Unary. `{action_name, hold_ms≤10000}` → status `OK / UNKNOWN_ACTION / MAP_INACTIVE / RATE_LIMITED (same action <200 ms, or hold pending) / FAILED / HOLD_NOT_ALLOWED / FILTERED`. Needs **Game Telemetry Actions** on (off by default). No combat actions. | Write path (§6). |
| Concurrency | Several clients can connect at once. | `sc-link` can run beside the official Telemetry Viewer, StarDeck, etc. |
| Versioning | One proto set per game patch, with "no guarantee of backward compatibility". Additive changes stay in `v1`; a breaking change becomes `v2`. | Pin the protos at the edge, and give the platform a **BitBrat-owned normalized schema** (§3.4). |

### 1.2 Frame content (`TelemetryStreamResponse`)

| Sub-frame | Present when | Useful content for an agent |
|---|---|---|
| `header` | Always | `sequence` (liveness; a repeated value means a resend), `game_time_unix_ms` |
| `game` | Always | `state` FRONT_END/LOADING/IN_GAME, `menu_open`, `game_mode` (e.g. `SC_Default`, `EA_Duel`), optional `debug` (fps, ping, `shard_id/name`, server fps) |
| `actor.vitals` | Player exists | health, oxygen, hunger, thirst, body temperature (`Gauge` current/max), heart rate, gravity, pressure, intoxication 0–3 |
| `actor.state` | Player exists | locomotion ON_FOOT/EVA/SEATED, crew role, seat, operator mode (FLIGHT/COMBAT/TURRET/MISSILE/SCANNING/MINING/QUANTUM_NAVIGATION/REFUEL/SALVAGE), **`uec_balance`**, **location hierarchy** (system → planet → moon → local) + jurisdiction + armistice zone, **`crime_stat`**, `player_name`, **`tracked_contract`** (by revision: title, giver, current objective text, completed/total, `ends_at`) |
| `actor.environment` | Player exists | external temperature, radiation rate, breathable atmosphere |
| `vehicle.state` | Controlling a vehicle | name, manufacturer, type, health, shields (level + faces), power toggles, doors, **annunciators** (pwr/wpn/thr/shld/cool/qdrv/radr/prox/**hit**/**misl**), master mode NAV/SCM/STEALTH, **quantum travel** (state, destination, ETA, distance), flight state (landed, gear, VTOL), IFCS settings, instruments (speed, H2/QT fuel, G-meter, boost, altitude, heading) |
| `weapons` | Weapon controls available | preset group, per-weapon powered/ready, countermeasure counts |
| `turret` | Manned turret | light amplification only |
| `events` | Something happened | `GameEventType`: `ACTOR_SPAWN`, `ACTOR_DEAD`, `ACTOR_ENTER_SEAT`, `ACTOR_LEAVE_SEAT`, `ACTOR_RESPAWN`, `ACTOR_DOWNED`. **Type only, no payload.** |
| `force_feedback` | Not yet populated | Ignore |

There are only six native events, and they carry no payload. **Most of the "key events" an agent cares about must be derived from state transitions** (arrived at a moon, contract objective done, missile warning, fuel low, QT started or ended). Transition detection needs frame-rate data, so it belongs at the edge (§4).

### 1.3 Licence constraints (Star Citizen Developer Terms)

| Clause | Text (abridged) | Impact |
|---|---|---|
| §5 Data | "Keep telemetry on the player's device and connected local peripherals **unless the documentation expressly permits a specific transfer and the player enables it.**" "Do not … pool telemetry across players, track, profile or re-identify players." | **Sending telemetry to any BitBrat server, even a self-hosted one, is an off-device transfer.** The docs do describe a player-enabled **External** setting that accepts connections from other devices on a trusted network (`docs/telemetry-service.md`). That is an argument for a server on the player's own LAN, but whether it "expressly permits a specific transfer" is unconfirmed, and it does not cover a cloud server. → **D1**, §2.1 |
| §4 Actions | "Send only documented commands that **the player deliberately initiates**… A display may update automatically in response to telemetry. That update **must never trigger a gameplay action**." "Do not automate gameplay, use bots…" | **An agent must never fire a game action on its own initiative, from a telemetry signal, from a reflex or timer, or for a viewer.** Only on the linked player's explicit request (§6). |
| §4 Display | "Display only permitted data to the player it concerns." | Posting telemetry-derived content to public chat or a stream audience is a grey area → **D6** |
| §4 Disclosure | "Before installation, explain what the tool does, its limitations and how it uses data. Give a support and privacy contact." | `sc-link` first-run consent screen and docs |
| §2 Free | No fees, ads, sponsorship or paywalls. Commercial use needs written agreement. | No paid tier may gate this feature |
| §3 Branding | Own name; mark as unofficial; no CIG art or logos | Name it "sc-link", not "Star Citizen …"; no game icons in admin-ui |
| `SCHEMAS.md` | "intended for viewing your own telemetry data" | One link equals one player and their own data. No multi-player aggregation. |

---

## 2. Decisions Required

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **D1** | **Compliance with the §5 off-device rule (blocker)** | (a) Ask RSI for written permission or clarification on transfer to the player's own self-hosted platform, and build meanwhile with the transfer behind a per-player opt-in that is off by default. (b) Edge-only design: the LLM agent runs on the PC (no platform). (c) Proceed and accept the risk. | **(a)**. Build to a minimization standard that makes the request easy to grant: player opt-in per data tier, signals and coarse situation only, no raw frames, no persistence of telemetry beyond a short TTL, single player, no profiling. Fill in §1.3 with RSI's answer before any public release. |
| D2 | `sc-link` language | (a) TypeScript/Node (`@grpc/grpc-js` + `@grpc/proto-loader`, shares `src/types` Zod schemas, ships with `brat`). (b) Rust with the official SDK crates (reconnect/backoff, `sc-field-catalog`, `sc-telemetry-mock` already built). | **(a)**: one language, schema sharing, and reuse of `ApiGatewayClient` (`tools/brat/src/dev-mcp/api-gateway-client.ts:124`). Port the SDK's small reconnect rules (`after_rejection` 1 s wait, backoff). |
| D3 | Platform transport for `sc-link` | (a) **api-gateway `/ws/v1`** with a new reserved frame prefix `sc.*`, forwarded to a dedicated topic instead of `internal.ingress.v1`. (b) `star-citizen-gateway` exposes its own public WebSocket. | **(a)**. It reuses the existing public endpoint, TLS, `api_tokens` auth and per-connection egress routing (`src/services/api-gateway/egress.ts:68-80` already forwards non-chat `type`s). It adds no new internet-facing surface. |
| D4 | Game actions scope | MVP read-only / actions in a later phase / never | **Later phase (P3)**, player-initiated only, off by default at both ends (§6) |
| D5 | Who is "the player" | One linked player per `sc-link` (the streamer or owner) / many | **One per link**, bound to a BitBrat user identity. Multi-player is out of scope (§5 pooling ban). |
| D6 | Telemetry-derived content in public chat | Allow / allow with redaction / owner-only (DM, private overlay) | **Allow with redaction**: never broadcast `uec_balance`, `crime_stat`, shard, or `player_name` unless the player opts in. Commentary on deaths and arrivals is allowed. Confirm after D1. |
| D7 | `sc-link` distribution | `brat sc link` subcommand / standalone package or binary | **Start as `brat sc link`** (an oclif command extending `BratCommand`). Ship a standalone binary later if non-developers need it. |

### 2.1 Would sending only derived events comply? (Request 3)

An interpretation of the terms, not legal advice; only RSI can settle it. §5 does not define "telemetry" and does not mention derived data. Renaming an event does not change what it reveals.

| What leaves the PC | Example | Reading |
|---|---|---|
| Relabelled telemetry | `player.died`, `arrived: Hurston` | Still telemetry |
| Abstracted from telemetry | `stream.moment {intensity: high}` | Defensible, but still computed from telemetry and sent automatically |
| Player-initiated | Player presses "share this moment" | Stronger on consent; §5 also requires documented permission |
| Nothing | `sc-link` switches a scene in OBS on the same PC | Best fit with §5 |

- **Recommended shape**: categorize on the PC and keep the detailed situation there. Send only a small fixed set of generic events (no names, locations, values or free text), opt-in. Run OBS reactions locally. Keep detailed awareness off unless RSI approves it, or run it on the PC with a local model.
- **Tradeoff**: generic events support reactions, but not the awareness goal ("where am I?", "what's my contract?").
- **Hosted LLMs**: a prompt containing telemetry sent to a hosted provider is also an off-device transfer.
- **Public output**: §4 ("display only permitted data to the player it concerns") is a separate question for chat commentary.
- **Open question for RSI (not sent)**: may a player opt in to sending abstract events derived from telemetry, with no raw values, to their own self-hosted server? May they send a situation summary?

---

## 3. Target Architecture

```
 Gaming PC (player)                                   BitBrat platform
┌───────────────────────────────┐                ┌──────────────────────────────────────────────────────┐
│ Star Citizen client           │                │ api-gateway (/ws/v1)                                 │
│  gRPC 127.0.0.1:2942          │                │  sc.* frames ──► internal.starcitizen.link.v1        │
│      ▲ TelemetryStream 20Hz   │   WSS + api    │  (no persistence snapshot, no router)                │
│      │ TriggerGameAction      │   token with   │  ◄── internal.api.egress (sc.command.*)              │
│ ┌────┴──────────────────────┐ │   scope        │                       │                              │
│ │ sc-link (brat sc link)    │ ├──────────────► │                       ▼                              │
│ │  grpc client + reconnect  │ │ ◄────────────  │ star-citizen-gateway (new Bit, gateway profile)      │
│ │  frame reducer            │ │  commands      │  • session registry + liveness                       │
│ │  transition detector      │ │                │  • situation model (in-memory, TTL)                  │
│ │  consent tiers / redact   │ │                │  • signal → system.starcitizen.* ─► internal.ingress │
│ │  local action guard       │ │                │  • coarse state keys ─► internal.state.mutation.v1   │
│ │  capture/replay (dev)     │ │                │  • MCP: sc.situation.get, sc.session.status, …      │
│ └───────────────────────────┘ │                │  • enrichment step: sc_situation annotation          │
└───────────────────────────────┘                └──────────────┬───────────────────────────────────────┘
                                                                │ event-router (routing_rules)
                       ┌────────────────────────────────────────┼─────────────────────────┐
                       ▼                                        ▼                         ▼
                 llm-bot (react,                        reflex (deterministic:     event-stream-analyzer
                 comment, answer)                       OBS scene, templated msg)  (session recap observer)
```

### 3.1 `sc-link` (edge, on the gaming PC)

| Concern | Design |
|---|---|
| gRPC | `@grpc/grpc-js` with protos vendored at `vendor/starcitizen-sdk/sc-5.0.4/proto/` (keep the licence and NOTICE files). Load dynamically with `@grpc/proto-loader` so a patch only needs a proto drop and no codegen. |
| Connection lifecycle | States: `game_absent` (connection refused) → `auth_required` (UNAUTHENTICATED/UNAVAILABLE) → `streaming` → `stalled` (sequence not advancing for >2 s) → `in_menu` (no `actor`). Backoff 1 s→30 s. After an auth rejection, wait ≥1 s and **do not retry the same passphrase**; prompt the user instead. These states are reported upstream as `sc.link.status`. |
| Reduction | Keep the latest frame and the previous frame. Emit (1) **signals** at once (§4), (2) a **situation snapshot** on material change, debounced to at most 1 every 5 s, plus a keep-alive every 60 s, (3) never raw frames. |
| Contract cache | Cache `ContractDetails` by `revision` (it is sent only once per revision). |
| Consent tiers | Local config `~/.bitbrat/sc-link.yaml`: `tiers: {session: on, situation: on, vitals: off, economy: off, debug: off}`, `actions: {enabled: false, allow: [...]}`. Fields are stripped **before** they leave the PC. |
| Secrets | The game passphrase is stored locally (OS keychain where available) and never sent upstream. The platform credential is an `api_tokens` token with only the `starcitizen:link` permission. |
| Upstream | `ApiGatewayClient` (`autoReconnect`), connection id `?userId=sc-link:<name>`. This needs `principal.ts:18` to allow the `sc-link:` prefix. Hello frame: `{sdkVersion:"sc-5.0.4", schema:"sc.game.telemetry.v1", linkVersion, tiers, actionsEnabled}`. |
| Dev tooling | `--record <file>` writes SDK-compatible capture files (length-delimited `TelemetryStreamResponse`). `--replay <file>` runs a **TS mock `GameTelemetryService`** so the whole pipeline can be tested without the game. CI uses fixtures. |

### 3.2 Transport (api-gateway changes, small)

| Change | Why |
|---|---|
| Frames with `type` prefix `sc.` from principals holding `starcitizen:link` → publish to `internal.starcitizen.link.v1` **without** `publishPersistenceSnapshot` and without a routing slip | `src/services/api-gateway/ingress.ts:113-131` snapshots every frame today. Situation keep-alives must not be persisted or routed (they would DLQ at the router). |
| Allow the `sc-link:` connection-id prefix | `src/services/api-gateway/principal.ts:18` allows only `brat-chat:` and `brat-dev-mcp:` |
| Commands down: `star-citizen-gateway` publishes `sc.command.trigger_action` with `egress.connector:'api'` and `identity.external.id` = link connection id | This already works with `egress.ts:68-80` (non-chat types are forwarded as-is) |

Message volume follows the platform rule that high-volume messages need an expiry up front. Situation keep-alives and link status have a **fixed cadence and an expiry**: about 1/min plus at most 12/min on change, only while a session is active. `internal.starcitizen.link.v1` should use a short max-age (minutes) rather than the 7-day default.

### 3.3 `star-citizen-gateway` (new Bit)

`category: domain`, `profile: gateway`, `kind: pipeline-service`, `mcp.exposure: platform+domain`, `external: [starcitizen]`, `stage: [ingest, contextualization]`, single instance (`stateful: true`, in-memory session map; it rebuilds within 60 s of a restart from keep-alives).

| Responsibility | Detail |
|---|---|
| Session registry | `linkId → {ownerUserId, channel bindings, sdkVersion, tiers, status, lastSeenAt}`. Owner and binding come from the token principal (`ingress.principal.uid`) plus a registration table (§3.5). A link is marked `offline` after 3 missed keep-alives, which emits `system.starcitizen.link.offline`. |
| Situation model | Latest normalized `ScSituation` per link, in memory, TTL 10 min after the last frame. It is never persisted to Postgres as history. |
| Signals → pipeline | Each signal becomes `InternalEventV2 {type:'system.starcitizen.<domain>.<verb>', ingress:{connector:'starcitizen', source:'ingress.starcitizen'}, identity: owner, egress: owner's bound channel (e.g. the Twitch channel), payload:{signal, situationDigest}, externalEvent:{source:'starcitizen.telemetry', kind, version: sdkVersion}}`, published to `internal.ingress.v1`. event-router routes it like EventSub events. Adds `'starcitizen'` to `ConnectorType` (`src/types/events.ts:54`). |
| Coarse state | On change only, it proposes `sc.session.active`, `sc.location`, `sc.vehicle` and `sc.activity` (TTL 1 h) to state-engine. Then any rule or tool can use `state.get`. Add `sc.*` to state-engine `allowedKeys` (`src/apps/state-engine.ts:27`). Low rate keeps `mutation_log` growth small. |
| Context enrichment | A slip step on `internal.contextualization.v1` (ENRICH → NEXT). For an event from the link owner, or in a bound channel while a session is active, it adds an annotation `{kind:'context', value:{title:'Star Citizen — live situation', text:<≤600-char digest>}}`. It runs only when a router condition says a session is active, so other traffic pays nothing. This is needed because context-pack RAG skips events with no text (`context-pack-service.ts:352-359`). |
| MCP tools | See §5.2 |
| Command relay | Validates action requests (§6) and sends them to the link. Correlates the `sc.command.result` reply by `commandId` with a 5 s timeout. |

### 3.4 Platform schema (insulation from proto churn)

`src/types/starcitizen.ts` (Zod, shared by `sc-link` and the gateway) defines `ScLinkHello`, `ScLinkStatus`, `ScSituation`, `ScSignal` and `ScCommand`/`ScCommandResult`. They are normalized and versioned as `sc.link.v1`, with enums reduced to lowercase strings and units in field names. **Only `sc-link` knows the proto.** A game patch means a new vendored proto plus a mapper update in `sc-link`. The platform stays on `sc.link.v1` until BitBrat itself makes a breaking change.

`ScSituation` (draft):
```ts
{ linkId, sdkVersion, seq, gameTimeMs, observedAt,
  session: { state: 'front_end'|'loading'|'in_game', menuOpen, gameMode, playerPresent },
  actor?:  { locomotion, crewRole?, operatorMode?, seat?,
             location?: { path: string[], jurisdiction?, armistice },
             contract?: { title, giver?, objective?, done, total, endsAt? },
             vitals?: { healthPct, oxygenPct, hungerPct, thirstPct, bodyTempC, heartRate, intoxication },   // tier: vitals
             economy?: { uec, crimeStat } },                                                              // tier: economy
  vehicle?: { name, manufacturer, type, healthPct?, shieldPct?, masterMode?, landed, gear?,
              quantum?: { state, destination?, etaS? }, fuel: { h2Pct, qtPct? }, alerts: string[] },
  activity: 'menu'|'on_foot'|'eva'|'piloting'|'crewing'|'gunning'|'quantum'|'mining'|'salvage'|'scanning'|'dead'|'downed',
  debug?: { shard?, pingMs?, fps? } }                                                                     // tier: debug
```
`activity` is derived at the edge, and it gives the LLM a one-word summary of what the player is doing.

### 3.5 Configuration (architecture.yaml sketch)

```yaml
star-citizen-gateway:
  category: domain
  profile: gateway
  kind: pipeline-service
  mcp: { exposure: platform+domain }
  active: false                       # until D1 resolved
  external: [starcitizen]
  stage: [ingest, contextualization]
  entry: src/apps/star-citizen-gateway-service.ts
  dependencies: { infrastructure: [messaging, persistence] }
  topics:
    consumes: [internal.starcitizen.link.v1, internal.contextualization.v1]
    publishes: [internal.ingress.v1, internal.state.mutation.v1, internal.egress.v1]
  env:
    - SC_SITUATION_TTL_MS            # 600000
    - SC_LINK_OFFLINE_AFTER_MS       # 180000
    - SC_ACTIONS_ENABLED             # false (platform kill-switch)
    - SC_SIGNAL_COOLDOWNS_PATH       # config/starcitizen/signals.yaml
topics:
  internal.starcitizen.link.v1: { producers: [api-gateway], consumers: [star-citizen-gateway], schema: sc.link.v1 }
toolNamespaces:
  chat/starcitizen:       { kind: capability, tools: ["star-citizen-gateway:sc.situation.*", "star-citizen-gateway:sc.session.*", "star-citizen-gateway:sc.signals.*"] }
  automation/starcitizen: { kind: capability, audience: [operator], tools: ["star-citizen-gateway:sc.action.*"] }
```
Link-to-owner/channel bindings go in a Postgres table, `sc_links (link_id, owner_user_id, channels jsonb, tiers jsonb, actions_enabled, created_at)`, managed through MCP tools and, later, an admin-ui module.

---

## 4. Signals (the "key events")

The edge detects them with **hysteresis and per-signal cooldowns** so they don't flap. The gateway applies a second cooldown before routing, because reflex has no cooldown (gap, §8). Config: `config/starcitizen/signals.yaml`, in the same YAML-driven style as `config/twitch-eventsub/subscriptions.yaml` (`enabled`, `cooldownMs`, `tier`, `internalType`).

| Internal type | Source | Trigger | Default |
|---|---|---|---|
| `system.starcitizen.link.online` / `.offline` | link status | link connects, or misses keep-alives | on |
| `system.starcitizen.session.started` / `.ended` | `game.state` | → IN_GAME with an actor / → FRONT_END | on |
| `system.starcitizen.actor.spawned` / `.respawned` | native event | `ACTOR_SPAWN` / `ACTOR_RESPAWN` | on |
| `system.starcitizen.actor.downed` / `.died` | native event | `ACTOR_DOWNED` / `ACTOR_DEAD` (+ location, vehicle in payload) | on |
| `system.starcitizen.vehicle.boarded` / `.exited` | native seat events + `vehicle.state.name` | `ENTER_SEAT` as pilot or crew | on |
| `system.starcitizen.location.arrived` | `actor.state.location.hierarchy` | hierarchy stable for 10 s at a new body or local location | on |
| `system.starcitizen.location.jurisdiction_changed` / `armistice.entered` / `.left` | location | changes | off |
| `system.starcitizen.quantum.started` / `.arrived` | `quantum_travel.state` | → TRAVELING (with destination, ETA) / TRAVELING → COOLDOWN or IDLE | on |
| `system.starcitizen.contract.accepted` / `.objective_completed` / `.completed` / `.expiring` | `tracked_contract` | new `contract_id` / `objectives_completed`↑ / done==total or contract dropped after done / `ends_at` < 5 min | on |
| `system.starcitizen.vehicle.damaged` | `vehicle.health` | crosses 50 % or 25 % downward | on |
| `system.starcitizen.vehicle.threat` | annunciators `misl`/`hit` | → MAJOR_* (cooldown 60 s) | on |
| `system.starcitizen.vehicle.fuel_low` | instruments | H2 or QT < 15 % | on |
| `system.starcitizen.vehicle.landed` / `.launched` | `flight.state.is_landed` | changes while piloting | off |
| `system.starcitizen.actor.vitals_critical` | vitals (tier vitals) | health < 25 %, O₂ low, temperature extreme, overdose | off |
| `system.starcitizen.law.crimestat_changed` | `crime_stat` (tier economy) | changes | off |
| `system.starcitizen.economy.balance_changed` | `uec_balance` (tier economy) | \|Δ\| ≥ threshold | off |

Payload: `{signal, from?, to?, situationDigest}`. The digest is a few fields, not the full situation, so routing rules and prompts stay small.

---

## 5. Agent Capabilities

### 5.1 Awareness (passive)

| Mechanism | When | How |
|---|---|---|
| Situation annotation | Any chat message from the link owner, or in a bound channel, while a session is active | Gateway enrichment step (§3.3). llm-bot already merges `kind:'context'` annotations into `spec.contexts` (`src/services/llm-bot/processor.ts:392-396`). |
| State keys | Rules, reflex templates, other Bits | `state.get sc.activity` etc. (`chat/memory` already exposes `state.get`) |
| Session recap | Every N minutes, or at session end | An event-stream-analyzer observer on `system.starcitizen.*` → `system.summarization.report.v1` ("last 30 min: QT'd to Hurston, finished 2 delivery contracts, died once at Everus Harbor"). No new code, only configuration. |

### 5.2 MCP tools (`star-citizen-gateway`)

| Tool | Namespace | Purpose |
|---|---|---|
| `sc.situation.get {linkId?}` | `chat/starcitizen` | Current `ScSituation` plus a prose digest (default link = caller's owner) |
| `sc.session.status` | `chat/starcitizen` | Link online, game state, SDK version, last-frame age, actions enabled |
| `sc.signals.recent {limit, types?}` | `chat/starcitizen` | Ring buffer (last 50) of signals, so the agent can answer "what just happened?" |
| `sc.actions.list` | `automation/starcitizen` | Cached `ListTriggerableActions` (refreshed on session start) with categories |
| `sc.action.trigger {action, holdMs?}` | `automation/starcitizen` | Gated write path (§6) |
| `sc.link.register / list / update` | admin | Bind link → owner and channels, tiers, `actions_enabled` |

Add `chat/starcitizen` to llm-bot's `TOOL_ORCHESTRATOR_NAMESPACES` only while the integration is active. It is about 4 tools, under 1k tokens.

### 5.3 Reaction (active, through platform channels only)

| Pattern | Example | Mechanism |
|---|---|---|
| LLM commentary | death → in-character quip in Twitch chat; QT arrival → "Welcome to microTech" | `routing_rules` row matching `type` → slip `llm-bot` with a `kind:'prompt'` annotation (precedent: rule `progress-to-llm-bot`, `tools/brat/src/seeding/seed-data-definitions.ts:266-296`). Seeded per signal family. |
| Deterministic reaction | death → OBS "respawn" scene; threat → overlay flash | reflex on `eventTypes:['system.starcitizen.vehicle.threat']` → `obs.*` tool. These are **platform/stream actions, not game actions**, so they are allowed. |
| Proactive help | `fuel_low` while QT is planned → DM the owner "H2 at 12 %, refuel before jumping" | llm-bot rule with egress to the owner's DM |
| Narrative | story-engine adventure mode uses contract and location as story hooks | context annotation, later phase |

**No reaction may produce a `sc.command.*`.** This is enforced in §6, not left to convention.

---

## 6. Game Actions (write path), guarded by the licence

The rule: an action runs only when **the linked player** deliberately asked for **that action now**.

| Gate | Where | Enforcement |
|---|---|---|
| G1 Player opt-in | In-game "Game Telemetry Actions", plus `sc-link` `actions.enabled`, plus `sc_links.actions_enabled`, plus `SC_ACTIONS_ENABLED` | All four must be on. Any one of them is a kill-switch. |
| G2 Origin | gateway | `sc.action.trigger` is accepted only when the invoking event is a **`chat.message.v1` whose `identity` is the link owner** (MCP `userId` = owner) and the correlationId traces to that message. It is rejected when the invoking event type starts with `system.starcitizen.`, `system.timer`, or `scheduler`, or comes from reflex. Viewers are always rejected. |
| G3 One action per request | gateway | At most 1 action per inbound user message, so there are no LLM loops or sequences. Per-link limit 1 action / 2 s; the game itself rejects the same action within 200 ms. |
| G4 Allowlist | `sc-link` (final authority) | Local `actions.allow` list by category, defaulting to non-combat utility (lights, landing gear, doors, VTOL). The edge rejects anything not listed, even if the platform asks. |
| G5 Audit | gateway | Each command logs `{owner, sourceMessageId, action, status}` and the result goes back to the user ("landing gear: RATE_LIMITED"). |

`reflex` gets no access to `automation/starcitizen` (namespace `audience: [operator]` only, so it is not in the `reflexes` audience).

---

## 7. Phasing

| Phase | Scope | Exit criterion |
|---|---|---|
| **P0 Spike + compliance** | D1 request sent; `sc-link` gRPC spike against the real game; record 3 capture files (menu, on-foot, flight + QT + death) | A capture replays through the TS mock; RSI contact is logged |
| **P1 Read-only link (MVP)** | `sc-link` (connect, reconnect, consent tiers, hello/status/situation/native events); api-gateway `sc.*` forwarding; `star-citizen-gateway` session registry + `sc.session.status` + `sc.situation.get`; one router rule (`actor.died` → llm-bot) | In agent-dev, a replayed capture produces an llm-bot chat reply to a death, and `sc.situation.get` returns the situation |
| **P2 Awareness** | Full signal set (§4) + `signals.yaml` + cooldowns; enrichment annotation; state keys; `sc.signals.recent`; recap observer; docs (`documentation/guides/star-citizen-integration.md`, topic catalog) | Chat question "where am I and what's my contract?" answered from context, without a tool call |
| **P3 Actions** | §6 gates, `sc.actions.list` / `sc.action.trigger`, edge allowlist, audit | Owner "deploy landing gear" works; viewer request, reflex and signal-originated requests are rejected (tests) |
| P4 Extras | admin-ui `starcitizen` module (link status, live situation, signal log); OBS overlay reflexes; standalone `sc-link` binary | Defined later |

Testing:
- Unit-test the transition detector on capture fixtures (no game in CI).
- Contract tests between `sc-link` and the gateway on the Zod schemas.
- Run `sc-link --replay` against agent-dev for end-to-end runs.
- Validate with the live game on the owner's PC once per game patch.

---

## 8. Gaps and Changes Found in the Current Code

| Gap | Location | Needed for |
|---|---|---|
| No gRPC or protobuf dependency | `package.json` | `sc-link` (devDependency of the tools package only; the platform does not need gRPC) |
| api-gateway snapshots and routes every inbound frame | `src/services/api-gateway/ingress.ts:113-131` | `sc.*` bypass (§3.2) |
| Connection-id prefixes are hard-coded | `src/services/api-gateway/principal.ts:18` | `sc-link:` |
| No game `ConnectorType` | `src/types/events.ts:54` | `'starcitizen'` |
| state-engine `allowedKeys` is hard-coded, and `STATE_ENGINE_CONFIG_PATH` is unset everywhere | `src/apps/state-engine.ts:27` | `sc.*` keys |
| Reflex has no cooldown or debounce | `src/types/reflex.ts` | Mitigated by gateway cooldowns. A reflex `cooldownMs` is a worthwhile general backlog item. |
| context-pack RAG skips events without `message.text` | `src/apps/context-pack-service.ts:352-359` | Why situation context comes from a gateway enrichment step |
| No local or edge component pattern exists | — | `sc-link` sets the precedent; `brat` packaging (D7) |
| Unrelated inconsistency: obs-mcp is `active: true`, but namespace `automation/stream` says "reserved while obs-mcp is inactive" | `architecture.yaml:870`, toolNamespaces | Matters if OBS reflexes for SC are planned |

## 9. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| RSI says no to off-device transfer (D1) | Medium | Opt-in design with minimal data; fallback (b) edge-only agent; `active:false` until resolved |
| Breaking proto changes each patch | High | Edge-only proto knowledge; normalized `sc.link.v1`; tolerant decoding (ignore unknown fields, treat missing optional fields as absent); `sdkVersion` in hello; gateway warns on an unknown version |
| Signal noise spams chat | Medium | Hysteresis + 2-layer cooldowns + defaults off for noisy families; per-channel enablement |
| LLM tries to trigger actions from signals | Medium | Hard gates G2–G4 at two layers; tests |
| Passphrase leak | Low | Kept on the edge only; Local Only access; never logged |
| Link offline or game crash mid-session | High | Link status signals; situation TTL; the agent reports "no live telemetry" rather than stale state (`observedAt` in every digest) |
