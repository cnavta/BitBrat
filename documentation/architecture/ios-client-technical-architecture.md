# BitBrat iOS Client: Technical Architecture

**Author:** Mobile Architect
**Date:** 2026-12-18
**Status:** Proposal v1 (for review)
**Scope:** A native iOS app that is a BitBrat chat client first and a personal event gateway second, plus the platform changes each phase needs

---

## Executive Summary

**What:** A native Swift/SwiftUI app that connects to `api-gateway`, sends chat and device events as `internal.ingress.v1` events, and receives replies and platform-initiated events.

**How:** Phase 1 ships chat on the existing `/ws/v1` protocol with **no platform changes** (debug mode, section 8, is the one Phase 1 feature that needs a small gateway change). Phases 2 and 3 add what a phone needs and the gateway does not have today: delivery that survives a closed socket (per-user outbox, resume cursor, APNs), an HTTP ingress path that iOS can use from the background, per-device sign-in, and an on-device event-source framework.

**Why native:** the "event gateway" goal is made of OS integration points (background transfer, push, App Intents, Share and Notification extensions, location, HealthKit, Live Activities). Each is Swift-first and several can only be written natively. A cross-platform UI layer would cover the easy 30% (the chat screen) and add a bridge to the hard 70%.

| Decision | Recommendation |
|---|---|
| App technology | Swift 6, SwiftUI, structured concurrency. No cross-platform framework |
| Design centre | **Offline-first store and sync engine**; the WebSocket is an optimisation for the foreground, not the delivery guarantee |
| Phase 1 transport | Existing `wss://<gateway>/ws/v1`, `Authorization: Bearer <api token>` |
| Phase 2+ transport | WebSocket (foreground) + HTTPS `POST` (background ingress) + APNs (wake and notify) |
| Platform home for new server work | Extend `api-gateway` (it already owns WebSocket and webhook egress); no new Bit |
| Device events | New `device.<domain>.<verb>.v1` event types, routed by ordinary `event-router` rules |
| Contracts | Zod schemas in `src/types/` → JSON Schema → generated Swift `Codable` types |
| Repository | Separate `bitbrat-ios` repository; contracts stay in this one (open decision D1) |

**The single most important finding:** `api-gateway` delivers a reply only to a socket that is open on the instance that received the request. A phone's socket is closed most of the time. Chat works in the foreground today, but nothing else in the stated vision works until that is fixed (section 3).

---

## 1. Requirements and Assumptions

| # | Requirement | Phase |
|---|---|---|
| R1 | Send a chat message, see the reply, keep history on the device | 1 |
| R2 | Connect to any BitBrat deployment (local, staging, production, self-hosted) | 1 |
| R3 | A reply produced while the app is backgrounded is not lost, and the user is notified | 2 |
| R4 | Per-device credentials that expire and can be revoked | 2 |
| R5 | Relay non-chat events from the device (shortcuts, shared items, location, health, …) | 3 |
| R6 | Receive non-chat responses and act on them (notification, action, UI update) | 3 |
| R7 | New event sources and response handlers are added without touching the transport | 3 |

Assumptions (correct them if wrong; they change the design):

- iOS and iPadOS only for now. No Android, watchOS or macOS requirement, but nothing below blocks them.
- Minimum OS: current major release minus one, built with the current SDK (required for iPhone Duo, section 4.6).
- iPhone Duo (Apple's folding iPhone) is a first-class target from the first build, not a later adaptation.
- One user per device; a user may have several devices and several BitBrat servers.
- The first users are the platform's operators, on deployments they control. Public App Store distribution to third-party self-hosters is a later question (it changes push delivery, section 5.4).

---

## 2. What Exists Today

Read from the code on 2026-12-18. File references are the source of each statement.

| Area | Current behaviour | Source |
|---|---|---|
| Endpoint | WebSocket on `/ws/v1`; 401 on upgrade without a valid bearer token unless `API_GATEWAY_ALLOW_ANONYMOUS_WS=true` | `src/apps/api-gateway.ts` |
| Auth | Opaque 32-byte token; row ID is its SHA-256 in `api_tokens`; permissions from `api_tokens.permissions`; `expires_at` is honoured when present | `src/common/auth/api-token-auth.ts` |
| Token issue | The auth service's MCP tool creates a token and publishes `token.created.v1` (delivered to the user by DM); `brat seed` | `src/apps/auth-service.ts` |
| Inbound frame | `{type, payload, metadata: {id, timestamp}}`. `chat.message.send` → `chat.message.v1`. **Any other `type` is published as-is with `payload`** | `src/services/api-gateway/ingress.ts` |
| Identity | `identity.external = {id: <token owner uid>, platform: 'api-gateway'}`; gateway-owned `ingress.principal` on every event | `ingress.ts`, `principal.ts` |
| Reply routing | `egress.destination = internal.api.egress.v1.<instanceId>`, `egress.connector = 'api'` | `ingress.ts` |
| Outbound frame | `{type, payload: {text, channel}, metadata: {id: correlationId, timestamp, source}}`; chat types become `chat.message.received`, other types pass through with their payload | `src/services/api-gateway/egress.ts` |
| First frame | `connection.ready` with `{user_id, permissions}` | `api-gateway.ts` |
| Errors | `chat.error` echoing the request's `metadata.id` | `error-frame.ts` |
| Heartbeat | A `heartbeat` frame is accepted and ignored | `api-gateway.ts` |
| Multi-device | All sockets of one uid receive each reply | `egress.ts` |
| No socket open | `EgressResult.NOT_FOUND`: the reply is **dropped** (no queue, no dead letter on the per-instance topic) | `egress.ts`, `api-gateway.ts` |
| Response streaming | None. A reply arrives as one frame; progress messages (Sprint 36) arrive as extra frames | `llm-bot-service.ts` |
| Sign-in for people | Twitch/Discord sign-in through `oauth-flow` exists for admin-ui only (signed 60-second assertion to a registered client URL) | `documentation/services/admin-ui.md` |

**What this means for a phone**

| Gap | Effect on iOS | Fixed in |
|---|---|---|
| G1. Replies need a live socket | iOS suspends the app seconds after backgrounding and closes the socket. A 30-second LLM reply to a user who switched apps is lost | Phase 2 |
| G2. Replies are addressed to a gateway instance | A reconnect that lands on another instance, or a gateway restart (`HOSTNAME`/`K_REVISION` changes), orphans every in-flight reply | Phase 2 |
| G3. Ingress is WebSocket-only | Background work on iOS (share extension, geofence wake, background task) gets seconds of runtime; a WebSocket handshake is the wrong tool and cannot outlive the process. Background `URLSession` uploads can | Phase 2 |
| G4. No push channel | The platform cannot reach a user whose app is not open | Phase 2 |
| G5. Tokens are long-lived, pasted, not device-bound | Acceptable for operators in Phase 1, not for a device that can be lost | Phase 2 |
| G6. Plain frames accept any `type` | A device can publish `system.*` or `token.created.v1` shaped events. Downstream services that authorize on `ingress.principal` are safe; any that trust `type` alone are not. Needs an allowlist before the client base widens | Phase 2 |
| G8. Replies reach the client as text only | `CandidateV1` already carries `kind` (`text`, `rich`, `action`), `format` (`plain`, `markdown`, `html`) and `metadata`, but `EgressManager` sends only `{text, channel}`. An image URL or any other structured part of a reply is dropped at the gateway | Phase 2 (section 7) |
| G9. `!debug` does not work through `api-gateway` | The Slack, Twitch and Discord ingress clients detect `!debug`, authorize the user and set `qos.tracer` and `metadata.debug`; `api-gateway` does none of this. Debug messages are also addressed by channel with `identity.external.id = 'system'`, and `api-gateway` routes by user ID, so even a correctly flagged event's trace would be dropped | Phase 1 (section 8) |
| G10. Progress messages cannot be tied to their request | `feedback-middleware` publishes each progress message with a **new** `correlationId`; the original is only in candidate metadata and an annotation, which the gateway does not forward. The client sees an unrelated message | Phase 1 (section 8.2) |
| G7. Identity mapping | Events carry `platform: 'api-gateway'` with the token owner's uid (for example `twitch:123`) as the external ID. Whether auth enrichment resolves that to the same `auth_users` row as the user's Twitch identity must be verified, or the phone and Twitch chat become two users | Phase 1 (verify) |

---

## 3. Target Architecture

```
┌────────────────────────── iOS device ──────────────────────────┐        ┌──────────── BitBrat ────────────┐
│                                                                │        │                                 │
│  Event sources            Sync engine            UI            │        │  api-gateway                    │
│  ┌──────────────┐   ┌───────────────────┐   ┌──────────┐       │  WSS   │  ┌───────────────────────────┐  │
│  │ Chat composer│──▶│ Outbox  (SQLite)  │──▶│ SwiftUI  │       │◀──────▶│  │ /ws/v1 session (resume,   │  │
│  │ App Intents  │   │ Inbox   (SQLite)  │   │ @Observable      │        │  │  ack, hello)              │  │
│  │ Share ext.   │   │ Cursor, dedupe    │   └──────────┘       │ HTTPS  │  │ POST /client/v1/events    │──┼─▶ internal.ingress.v1
│  │ Location     │   └─────────┬─────────┘                      │───────▶│  │ GET  /client/v1/outbox    │  │        │
│  │ HealthKit …  │             │                                │        │  │ POST /client/v1/devices   │  │   event-router → Bits
│  └──────────────┘   ┌─────────▼─────────┐   Response handlers  │        │  └───────────▲───────────────┘  │        │
│                     │ Transport actor   │   ┌──────────────┐   │        │  ┌───────────┴───────────────┐  │        ▼
│                     │ WS │ HTTP │ BG up │──▶│ chat, notify,│   │        │  │ client_outbox (PostgreSQL)│◀─┼── internal.egress.v1
│                     └───────────────────┘   │ action, …    │   │        │  │ client_devices            │  │
│                                             └──────────────┘   │  APNs  │  │ PushManager (APNs)        │  │
│  Notification Service Extension ◀──────────────────────────────┼────────┼──┴───────────────────────────┘  │
└────────────────────────────────────────────────────────────────┘        └─────────────────────────────────┘
```

Three rules hold the design together:

1. **The device database is the source of truth for the UI.** Views read SQLite; they never read the socket. Sending a message writes an outbox row; the transport drains the outbox.
2. **Every client event has a client-generated UUID that becomes `correlationId`.** Retries reuse it. This matches the platform rule that consumers are idempotent on `correlationId`, and lets the gateway dedupe.
3. **Delivery to the device is a log with a cursor, not a stream.** The gateway numbers each user's outbound events; the device stores the last sequence it committed and asks for everything after it over whichever transport is available.

---

## 4. iOS Application

### 4.1 Technology choices

| Concern | Choice | Reason | Rejected |
|---|---|---|---|
| Language, UI | Swift 6 (strict concurrency), SwiftUI, `@Observable` | First-class access to every extension point the roadmap needs | React Native, Flutter, KMP: extensions (Share, Notification Service, Intents, widgets, Live Activities) still have to be native, so the team would own two stacks |
| App architecture | Feature modules over a shared `BitBratKit` Swift package; unidirectional data flow with plain `@Observable` models and actors | Small team, small UI surface; the complexity is in sync, not in screens | TCA or a redux layer: ceremony without a matching problem |
| Local store | SQLite through GRDB, in an **App Group** container | The Share extension, Intents and the Notification Service Extension are separate processes that must write the outbox and read the inbox; GRDB's WAL and observation handle multi-process access predictably | SwiftData: weaker cross-process story; Core Data: more code for the same result |
| WebSocket | `URLSessionWebSocketTask` | Supports the `Authorization` header on the upgrade request, no dependency | Starscream, Socket.IO |
| Background ingress | Background `URLSession` upload tasks | The OS finishes the upload after the app is suspended or killed | Keeping a socket alive in the background (not possible) |
| Secrets | Keychain, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, shared access group | Background tasks must read the token while the device is locked; never synced to iCloud | `UserDefaults`, files |
| Push | APNs directly (token-based `.p8` auth on the server) | No third-party SDK or data processor | Firebase Cloud Messaging |
| Dependencies | GRDB, plus a Markdown parser or renderer (section 7.1, decision D8) | Fewer supply-chain and Swift 6 migration risks | |
| Layout | Size-class driven: `NavigationStack` in compact width, `NavigationSplitView` in regular width (section 4.6) | One layout system covers ordinary iPhones, both iPhone Duo displays and iPad | Device checks, orientation checks, fixed widths |
| Tooling | Swift Package Manager, Swift Testing + XCTest UI tests, Xcode Cloud or fastlane, TestFlight. Xcode and SDK version that supports the full iPhone Duo inner display | | |

### 4.2 Modules

```
bitbrat-ios/
  App/                     App target: composition root, navigation, settings
  Features/
    Chat/                  Conversation list, transcript, composer
    Servers/               Add, pair and switch servers (execution contexts)
    Events/                Event log, source toggles, permission prompts  (Phase 3)
  Packages/BitBratKit/
    Contracts/             Generated Codable types (frames, client events); do not edit
    Transport/             WebSocketChannel, HTTPChannel, BackgroundUploader, reachability, backoff
    Store/                 GRDB schema and migrations: outbox, inbox, conversations, cursor, servers
    Sync/                  SyncEngine actor: drains outbox, applies inbox, owns the cursor
    Auth/                  Keychain, pairing, token refresh
    EventSources/          EventSource protocol and built-in sources                (Phase 3)
    Responses/             ResponseHandler protocol and registry                    (Phase 3)
  Extensions/
    NotificationService/   Fetches and stores the pushed event before it is shown  (Phase 2)
    Share/                 "Send to BitBrat"                                        (Phase 3)
    Intents/               App Intents and Shortcuts actions                        (Phase 3)
```

### 4.3 Sync engine

| State | Trigger | Behaviour |
|---|---|---|
| Foreground, online | Scene active | Open the socket, send `client.hello` with the cursor, drain the outbox over the socket, apply frames to the inbox, ack |
| Foreground, offline | Path monitor | Outbox rows stay `pending`; the UI shows them as queued; reconnect with exponential backoff and jitter (1 s to 60 s) |
| Background | Scene inactive | Close the socket deliberately. New outbox rows (from extensions, location wakes) go out through the background uploader |
| Woken by push | APNs | Notification Service Extension pulls `GET /client/v1/outbox?after=<cursor>` and writes the inbox so the notification shows real content and the app opens already up to date |
| Launch | Cold start | Render from SQLite at once, then catch up |

Outbox row states: `pending → sent → acknowledged`, or `failed` after the retry budget with a visible retry. A reply correlates to its request through `metadata.id`.

### 4.4 Chat feature (Phase 1)

- A conversation is a server plus a `channel` (the frame's `payload.channel`; default one conversation per server).
- User message: write outbox row and transcript row with a new UUID, send `{type: 'chat.message.send', payload: {text, channel}, metadata: {id}}`.
- Reply: `chat.message.received` with the same `metadata.id` appends an assistant row and clears the pending indicator.
- Progress messages (Sprint 36) arrive as `chat.message.received` frames with a **different** `metadata.id` (gap G10). Until the gateway adds `metadata.inReplyTo` (section 8.2) the app shows them as ordinary assistant rows; afterwards they update the pending indicator of the message they belong to.
- Debug mode (`!debug`, or the composer's debug toggle) is described in section 8.
- `chat.error` with the ID marks that message failed.
- No token streaming exists on the platform. The pending indicator plus progress messages cover the wait. If streaming is added later it should be a new outbound frame type (`chat.message.delta`), which the frame decoder ignores until then.
- Replies are rendered as Markdown (section 7.1). Copy, retry and local search are app-side only.

### 4.5 Servers and execution contexts

BitBrat is multi-deployment by design, so the app is too. A **server** record is `{name, baseURL, tokenRef, environment}`; all stored data is partitioned by server. Debug builds permit `ws://` to local hosts through a scoped App Transport Security exception; release builds require TLS.

Adding a server:

| Phase | Method |
|---|---|
| 1 | Scan a QR code or paste: `bitbrat://pair?url=<gateway>&token=<api token>`. A small `brat` command (`brat client pair`) prints the QR code for the current context |
| 2 | Sign in (section 5.3); the app receives a device-bound token and never sees a long-lived one |

---

### 4.6 Adaptive layout and iPhone Duo

iPhone Duo has two displays: a narrow outer display used folded and a much larger inner display used unfolded. The app treats this as a layout problem solved once, with size classes, so the same code serves every iPhone, both Duo displays and iPad.

**Verify before building.** The device shipped after the material this document's author can vouch for, and Apple's own documentation was not available when this section was written. The facts below come from third-party developer write-ups that disagree on some numbers (for example the inner display's size in points). Confirm each against Apple's documentation and a real device in Phase 0. The design deliberately depends on none of the numbers.

| Reported fact | Design consequence |
|---|---|
| Outer display is compact width; inner display is regular width | Layout switches on horizontal size class only |
| Apps built with an older SDK run in a smaller window on the inner display | Build with the SDK that supports the full inner display from the first commit |
| The inner display does not honour an app's supported interface orientations | Never branch on orientation; support all orientations |
| `UIScreen.main` can report the outer display while the app is on the inner one | Never read screen size; use the container's size (`GeometryReader`, `containerRelativeFrame`, `ViewThatFits`) |
| Part of the display is reserved (status and camera area) and exposed through the safe area | Content always respects the safe area; only backgrounds extend under it |
| The fold is reported to the app as a region | Read it at runtime behind one `FoldEnvironment` wrapper; keep text and controls off it |

**Layout**

| Width class | Where | Structure |
|---|---|---|
| Compact | Ordinary iPhones, Duo folded, iPad slide-over | `NavigationStack`: conversations → transcript; trace and details as sheets |
| Regular | Duo unfolded, iPad | `NavigationSplitView`: sidebar (servers, conversations) + transcript, with an optional inspector column |

- **Inspector column (regular width).** The debug trace (section 8.3), message details and, in Phase 3, the event log open beside the transcript, not over it. Watching a trace while the conversation continues is the main thing the inner display adds for operators.
- **Readable width.** The transcript column caps its line length; extra width goes to margins and the inspector, not to longer lines.
- **Rich content (section 7).** Images, tables and code blocks size to their column, never to the screen. The media viewer uses the whole inner display.
- **The fold.** When a column boundary can sit on the fold, it does. Nothing interactive and no single line of text is placed across it. The composer and its keyboard stay on one side.
- **No device checks.** No code asks "is this an iPhone Duo". Everything keys on size class, container size, safe area and the fold region, so future sizes work unchanged.

**Fold and unfold continuity**

Folding or unfolding mid-task must lose nothing. This falls out of rules the design already has, plus one more:

| State | Where it lives | Result |
|---|---|---|
| Messages, traces, outbox | SQLite (section 3, rule 1) | Unaffected by any layout change |
| Selected server, conversation, open inspector | One `NavigationModel` owned above both layouts | Stack and split view render the same selection; switching containers does not reset it |
| Composer draft | Persisted per conversation on every change | Survives the transition and app termination |
| Scroll position | Anchored to a message ID, not an offset | The same message stays in view after the width changes |
| Keyboard focus, in-flight send | Focus state in the model; sends are outbox rows | Typing continues; a send in progress is not tied to a view |

The socket is not affected by a fold; the scene stays active.

**Other surfaces**

- Share extension (Phase 3) and notification content use the same size-class rules.
- Live Activities, widgets and anything shown on the outer display while folded are Phase 4 options and should be evaluated for the outer display specifically.

**iPhone Duo checklist (applies to every screen, every phase)**

1. Correct in compact and regular width, in every orientation.
2. Fold and unfold with the screen open: selection, scroll anchor, draft and focus preserved.
3. No content under reserved areas or across the fold.
4. No fixed widths, screen-size reads, orientation branches or device checks (enforced by a lint rule where possible).
5. UI tests and snapshot tests run on both Duo displays in the simulator; release candidates are checked on a real device, because the simulator and published sizes are reported to differ.
6. App Store screenshots for iPhone Duo are produced from the first submission.

---

## 5. Platform Changes

All changes are additive. `/ws/v1` frames that exist today keep their meaning, so `brat chat`, dev MCP and web clients are unaffected. New topics and tables follow the existing naming and versioning rules.

### 5.1 Durable delivery: outbox and resume (fixes G1, G2)

| Piece | Design |
|---|---|
| `client_outbox` table | `(uid, seq BIGINT, correlation_id, frame JSONB, created_at, expires_at)`, primary key `(uid, seq)`; `seq` is monotonic per uid. Retention default 7 days (matches the NATS stream `max_age`) |
| Write path | `EgressManager` writes the outbound frame to `client_outbox` **before** attempting socket delivery, for connections that declared `durable: true` in `client.hello` |
| Addressing | New durable connections set `egress.destination` to the shared `internal.egress.v1` (already consumed by every instance) instead of the per-instance topic. The instance that owns the uid's socket delivers; exactly one instance (queue group) writes the outbox row |
| `client.hello` (client → gateway) | `{type: 'client.hello', payload: {protocol: 2, deviceId, durable: true, cursor: <last seq>, capabilities: [...]}}`. The gateway replays `seq > cursor`, then goes live |
| Outbound frames | Gain `metadata.seq`. Old clients ignore it |
| `client.ack` (client → gateway) | `{payload: {seq}}`; lets the gateway trim early and skip push for events already seen on another device |
| `GET /client/v1/outbox?after=<seq>&limit=` | The same log over HTTPS, for the Notification Service Extension and background refresh |
| Clients that never send `client.hello` | Exactly today's behaviour |

Delivery is at-least-once; the device dedupes on `(server, seq)` and on `correlationId` + frame type.

### 5.2 HTTP ingress (fixes G3)

`POST /client/v1/events`, bearer token, body `{events: [{id, type, occurredAt, payload}]}` (batch, up to a size limit).

- The handler reuses `IngressManager`, so an HTTP event is identical to a WebSocket frame downstream, including `ingress.principal`.
- `id` becomes `correlationId`. The gateway keeps a short dedupe window on `(uid, id)` and answers a repeat with 200, so background retries are safe.
- `occurredAt` is preserved in the payload; `ingress.ingressAt` stays the gateway's receive time. Events captured offline arrive late and consumers must be able to tell.
- Response: per-event `accepted | duplicate | rejected(reason)`.

### 5.3 Identity, tokens and permissions (fixes G5, G6, G7)

| Topic | Design |
|---|---|
| Sign-in | Reuse the operator sign-in pattern from Sprint 75: the app opens `oauth-flow` in `ASWebAuthenticationSession`; `oauth-flow` returns a 60-second signed assertion to the registered app callback; the app exchanges it at `POST /client/v1/token` for a device token. PKCE on the exchange, because a mobile app cannot hold a client secret |
| Device tokens | Same `api_tokens` table, plus `device_id`, `label`, `expires_at` (for example 90 days, sliding on use) and a `client:*` permission set. One row per device, so one device is revoked without touching the others |
| Permissions | `client:chat` (chat frames), `client:events` (`device.*` frames), `client:push` (register a device). Existing permissions (`event:inject`, `mcp:import`, `tool:inspect`) are never implied |
| Type allowlist | A principal whose token has only `client:*` permissions may publish `chat.message.send` and `device.*` types; anything else is answered with `chat.error`. Existing tokens keep today's behaviour until they are migrated |
| Identity | Decide and test in Phase 1: an `api-gateway` event from a token owned by `twitch:123` must enrich to the same `auth_users` row as that user's Twitch messages, so memory, roles and disposition follow the person across platforms |
| Revocation | `brat` command and, later, an admin-ui module listing devices per user |

### 5.4 Push (fixes G4)

| Piece | Design |
|---|---|
| Registration | `POST /client/v1/devices` `{deviceId, apnsToken, environment: sandbox|production, locale, capabilities}` → `client_devices` table; `DELETE` on sign-out. APNs `410 Unregistered` removes the row |
| Sender | `PushManager` in `api-gateway`, beside the existing `WebhookManager`. Triggered when an outbox row is written and no socket acks it within a short grace period |
| Payload | Alert push with `mutable-content`, carrying `{server, seq, correlationId}` and a generic body. The Notification Service Extension fetches the real frame from `/client/v1/outbox` and rewrites the notification, so message text does not transit APNs and the fallback text is harmless |
| Non-chat events | `egress.type` and a new optional `egress.metadata.push` hint (`alert`, `silent`, `none`) let the producing service choose. Silent pushes are throttled by iOS and must never carry anything that has to arrive |
| Credentials | APNs `.p8` key through `secureFiles` (`.secure.<ENV>/apns-auth-key.p8` → `/var/secrets/…`), plus `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` in `architecture.yaml` |
| Self-hosted caveat | Only the holder of the app's APNs key can push to it. While BitBrat's operators ship the app for their own deployments, direct APNs is correct. If the app is published for third-party self-hosters, a hosted push relay is needed (the Home Assistant model). `PushManager` should sit behind a `PushProvider` interface so a relay is a second implementation, not a redesign |

### 5.5 Summary of platform work

| Change | Service | Phase |
|---|---|---|
| `brat client pair` (QR code) | `tools/brat` | 1 |
| Debug mode: `!debug` and `payload.debug`, `debug:trace` permission, `debug.trace` frames, `metadata.inReplyTo` (section 8) | api-gateway, `brat chat` | 1 |
| Public TLS route to `/ws/v1` and `/client/v1/*` in each context | infrastructure | 1 |
| Identity mapping test and fix if needed | auth | 1 |
| `client_outbox`, `client.hello`, `client.ack`, `metadata.seq`, outbox read API | api-gateway, migration | 2 |
| `POST /client/v1/events` | api-gateway | 2 |
| Device tokens, `client:*` permissions, type allowlist, token exchange | api-gateway, oauth-flow, migration | 2 |
| `client_devices`, `PushManager`, APNs credentials | api-gateway, architecture.yaml | 2 |
| `format` and `parts` on chat frames; `client.part.action.v1` (section 7) | api-gateway, `src/types` | 2 |
| `device.*` event types, schemas, routing rules | `src/types`, event-router rules | 3 |
| Device capability registry available to Bits | api-gateway | 3 |

---

## 6. Event Gateway (Phase 3)

### 6.1 Model

The phone becomes an ingress connector that travels with the user. On the device, every source implements one protocol and writes to the same outbox the chat composer uses:

```swift
protocol EventSource: Sendable {
    static var id: String { get }                      // "location", "share", "shortcut"
    var requiredPermissions: [DevicePermission] { get }
    func start(emit: @Sendable (ClientEvent) async -> Void) async throws
    func stop() async
}

struct ClientEvent: Codable, Sendable {
    let id: UUID                // becomes correlationId
    let type: String            // "device.location.region_entered.v1"
    let occurredAt: Date
    let payload: JSONValue      // schema per type, generated from the contracts
}
```

Responses are symmetrical. A `ResponseHandler` registers for outbound frame types; unknown types are stored in the event log and otherwise ignored, so the platform can add types before the app understands them.

### 6.2 Event types

Naming follows the platform rule (`<domain>.<verb>.v<version>`, never mutate a version), under a `device.` prefix so the allowlist and routing rules are simple.

| Source | Example type | iOS mechanism | Background behaviour |
|---|---|---|---|
| Shortcuts and Siri | `device.shortcut.invoked.v1` | App Intents ("Send event to BitBrat", "Ask BitBrat") | Runs in the intent process; writes outbox, background upload |
| Share sheet | `device.share.item.v1` (URL, text, image reference) | Share extension | Same |
| Location | `device.location.region_entered.v1`, `…visit.v1` | Region monitoring, significant-change, visits | The OS wakes the app for seconds; background upload |
| Health and activity | `device.health.workout_completed.v1` | HealthKit observer queries with background delivery | Same; coarse, user-selected types only |
| Focus and device state | `device.focus.changed.v1` | Focus filter intents | Same |
| Notification actions | `device.notification.action.v1` | Notification categories | Same |
| Calendar, reminders, media, NFC | later | EventKit, MediaPlayer, Core NFC | Varies |

Shortcuts deserves to be first: a single "Send event" intent lets users wire hundreds of iOS triggers (time, arrival, charger, app opened, NFC tag, CarPlay) to BitBrat without the app implementing each one.

Large items (images, files) do not go in the event. The device uploads the blob, the gateway stores it through claim-check (`claim.blob.store`), and the event carries the blob ID.

### 6.3 Platform side

- No pipeline change is needed for ingress: plain frames already pass `type` and `payload` through, and `event-router` rules are JsonLogic over the event, so `device.*` types are routed by configuration.
- Each `device.*` type gets a Zod schema in `src/types/`, validated at the gateway, exported as JSON Schema for Swift code generation, and listed in the topic and event catalogs.
- Devices declare capabilities in `client.hello` (for example `["chat", "notify", "live-activity", "location"]`), the phone's counterpart of `ConnectorMetadata`. A Bit that wants to send a non-chat response can check that some device of the user can handle it.
- Outbound response types start small: `chat.message.received`, `client.notify.v1` (title, body, deep link, actions), `client.action.request.v1` (a named, user-approved action such as "open URL" or "run shortcut").

### 6.4 Privacy and consent

- Every source is off by default, enabled per server, and shows the exact event types it sends. An on-device event log shows what was sent and when.
- iOS permission prompts are requested at the moment a source is enabled, never at launch.
- Location and health payloads are minimised at the source (named regions, not coordinates, unless the user chooses otherwise).
- App Store review requires a purpose string and a privacy nutrition label entry for each data type; background location needs a clear user-facing justification. Plan the first submission around chat only and add sources in later releases.

### 6.5 Beyond events: device tools (option)

Once the device has a durable two-way channel and a capability registry, the device's capabilities can be registered with `tool-orchestrator` as tools (for example `device.reminder.create`, `device.location.current`) that the LLM calls and the phone executes with user consent. This fits the platform's MCP model and is the natural end state of "relaying events and receiving responses", but it depends on everything in Phases 2 and 3 and should be decided then.

---

## 7. Rich Content

Markdown works from Phase 1 with no platform change. Anything richer than text (images, files, buttons) needs the gateway to stop flattening replies to a string, and is delivered as a fixed set of typed **parts**, not as server-defined UI.

### 7.1 Markdown (Phase 1)

| Topic | Design |
|---|---|
| Input | The `text` of `chat.message.received`. Treated as Markdown (CommonMark plus GitHub tables, task lists and strikethrough) unless a `format` says otherwise (7.2) |
| Rendering | Native SwiftUI views per block: paragraphs, headings, lists, block quotes, tables (horizontal scroll), fenced code with a copy button and optional syntax colouring, links |
| Why not built-in | `AttributedString(markdown:)` and `Text` cover inline styling only (bold, italic, links, inline code). Blocks need a parser and a renderer (decision D8) |
| Raw HTML | Shown as literal text, never interpreted. No web view in the transcript |
| Images in Markdown | Rendered as a link in Phase 1; inline once the image allowlist exists (7.4) |
| Performance | A message is parsed once and the result cached by message ID and text hash; very long messages collapse with "Show more" |
| Storage | The transcript stores the source text, so a better renderer improves old messages too |
| Accessibility | Dynamic Type, VoiceOver reading order for lists and tables, code blocks announced as code |

### 7.2 Typed content parts (Phase 2)

`CandidateV1` already has what is needed (`kind`, `format`, `metadata`); only the gateway's outbound frame is too narrow (gap G8). The frame gains two optional fields and keeps `text`, so `brat chat`, dev MCP and any Phase 1 build keep working.

```json
{
  "type": "chat.message.received",
  "payload": {
    "text": "Here is the poster. Want a second version?",
    "format": "markdown",
    "parts": [
      { "type": "text",   "format": "markdown", "text": "Here is the poster." },
      { "type": "image",  "url": "https://…", "blobId": "…", "mimeType": "image/png",
        "width": 1024, "height": 1024, "alt": "Poster with a red fox" },
      { "type": "actions", "id": "a1", "actions": [
        { "id": "again", "label": "Second version" },
        { "id": "done",  "label": "Looks good", "style": "primary" } ] }
    ],
    "channel": "default"
  },
  "metadata": { "id": "<correlationId>", "seq": 412, "timestamp": "…", "source": "llm-bot" }
}
```

| Part type | Fields | Rendering |
|---|---|---|
| `text` | `text`, `format` (`plain`, `markdown`) | The Markdown renderer from 7.1 |
| `image` | `url` or `blobId`, `mimeType`, `width`, `height`, `alt` | Inline, tap to zoom, save and share |
| `file` | `url` or `blobId`, `name`, `mimeType`, `size` | Row with icon; opens in Quick Look |
| `link` | `url`, optional `title`, `description`, `imageUrl` | Preview card; metadata comes from the platform, the device does not fetch the page |
| `actions` | `id`, `actions[]` of `{id, label, style}` | Buttons under the message; disabled after one is used |
| `status` | `label`, optional `progress` (0 to 1) | Replaces the pending indicator; the natural shape for Sprint 36 progress messages |

Rules:

- **`text` is always present** and is a complete plain-language fallback. A client that does not understand `parts` loses formatting, never meaning.
- **Unknown part types are skipped**; if every part is unknown the client renders `text`.
- **The device declares what it renders** in `client.hello` (`capabilities: ["parts:image", "parts:actions", …]`). The gateway removes parts the device did not declare, so a producing Bit does not need to know the client.
- **Parts come from the selected candidate**: `format` from `candidate.format`, `parts` from `candidate.metadata.parts` when a Bit sets it. As a bridge for existing producers, the gateway maps known metadata (for example `metadata.imageUrl`) to a part. The schema lives in `src/types/client-protocol.ts` with the other frame contracts.
- **`html` is not a supported format** for this client. A candidate with `format: 'html'` is delivered as its `text` fallback.

### 7.3 Actions

Pressing a button sends an ordinary client event through the same outbox as everything else:

```json
{ "type": "client.part.action.v1",
  "payload": { "correlationId": "<message's correlationId>", "partId": "a1", "actionId": "again", "channel": "default" },
  "metadata": { "id": "<new UUID>" } }
```

It needs the `client:chat` permission, is routed by `event-router` like any other type, and reaches the Bit that offered the action through the routing rule for that type. The app marks the buttons as used locally at once and reconciles from the reply. Forms and free-text inputs are deliberately not in the first set: a follow-up chat message does the same job.

### 7.4 Media

| Topic | Design |
|---|---|
| Source | Prefer `blobId`: the device fetches `GET /client/v1/blobs/<id>` with its bearer token, and the gateway reads claim-check (`claim.blob.retrieve`). Claim-check's TTL is minutes, so the device downloads on receipt and keeps its own copy; media meant to stay available for days needs longer-lived storage, to be decided with the producing service |
| Remote URLs | Loaded only from a per-server allowlist of hosts delivered in `connection.ready`; any other URL is shown as a link. This stops a reply from making the phone call an arbitrary host (tracking, internal addresses) |
| Cache | On-disk, size-capped, keyed by `blobId` or URL, in the App Group so the Notification Service Extension can attach an image to the notification |
| Upload (user to platform) | Phase 3, with the Share extension: blob upload, then an event that carries the `blobId` (section 6.2) |

### 7.5 What is out of scope

| Not proposed | Reason |
|---|---|
| Server-driven UI (layouts or view trees sent by the platform) | Large attack and compatibility surface; every new layout becomes a protocol version. Typed parts cover the cases that exist |
| HTML or web views in the transcript | Script and tracking risk with untrusted content; breaks Dynamic Type and native selection |
| Token-by-token streaming | The platform does not stream (section 4.4). When it does, `chat.message.delta` frames append to a `text` part and the same renderer applies |

---

## 8. Debug Mode

Slack, Twitch and Discord users on an allowlist can prefix a message with `!debug` to watch the event move through the platform. Neither half works through `api-gateway` today (gap G9). This section adds both, for the app and for every other gateway client.

### 8.1 How debug mode works today

| Step | Behaviour | Source |
|---|---|---|
| Activation | The ingress client matches `!debug <message>`, strips the prefix and checks the sender against `DEBUG_USERS_SLACK`, `DEBUG_USERS_TWITCH` or `DEBUG_USERS_DISCORD` | `src/services/ingress/{slack,twitch,discord}/` |
| Unauthorized sender | Discord drops the message; Twitch treats it as an ordinary message | same |
| Confirmation | The client posts "Debug mode ON" with the correlation ID to the channel before publishing | same |
| Flagging | The envelope gets `qos.tracer = true` and `metadata.debug = {enabled, initiatedBy, feedbackChannel, startedAt}` | `envelope-builder.ts` |
| Progress | Every Bit, in `next()`, publishes a debug message (stage, step → next step, topic) | `src/common/base-server.ts` `sendDebugUpdate` |
| Completion | `complete()` publishes a summary (duration, stages traversed, status) | same |
| Debug message shape | A new `egress.deliver.v1` event straight to `internal.egress.v1`: `egress.connector` copied from the original event, `egress.channel = feedbackChannel`, `identity.external.id = 'system'`, `qos.tracer = false`, `metadata = {originalCorrelationId, debugMessageType: progress|completion, debugSource}`. Deduplicated per `(correlationId, service, type)` | same |
| Tool calls | A proposal exists to add tool call and response messages to the same channel | `documentation/architecture/debug-mode-tool-interaction-logging.md` |

Twitch also has a legacy `!trace` prefix that sets `qos.tracer` without debug feedback. It is not carried over; `fleet.trace` with the correlation ID serves that purpose.

### 8.2 Gateway changes

| Piece | Design |
|---|---|
| Activation by prefix | `IngressManager` applies the same `/^!debug\s+/i` match to `payload.text` of chat frames and strips it. Parity with the other platforms; works from `brat chat` and from the app's text field with no client logic |
| Activation by flag | `payload.debug: true` on a chat frame does the same without touching the text. This is what the app's toggle sends |
| Authorization | A new `debug:trace` permission, read from `ingress.principal.permissions` (the token's `api_tokens.permissions`). No per-platform user list: Sprint 72 made the token the only source of gateway permissions (decision D9) |
| Unauthorized | Nothing is published. The gateway answers `chat.error` with the frame's `metadata.id` and a clear message. The app then offers "Send without debug" |
| Flagging | The gateway sets `qos.tracer = true` and `metadata.debug = {enabled: true, initiatedBy: <principal uid>, feedbackChannel: <address below>, startedAt}`. Clients cannot set either field: plain frames are built by the gateway, and `event.inject.v2` does not copy `qos` or `metadata` |
| Feedback address | `feedbackChannel = "api:" + <connection id> + ":" + <conversation channel>`. Debug messages carry only a channel, so the user has to be encoded in it. This keeps routing stateless: any gateway instance can deliver, and it works with the Phase 2 outbox |
| Routing debug messages | `EgressManager` recognises a debug message (`egress.connector = 'api'` and `metadata.debugMessageType` set), parses the address from `egress.channel`, and delivers to that user's sockets instead of looking up `identity.external.id` (which is `'system'`). No `base-server` change is required |
| Outbound frame | A distinct type so clients never mistake a trace for a reply (below) |
| Confirmation | `debug.started` frame with the correlation ID. The client already knows the ID (it chose it as `metadata.id`), so this only confirms that debug mode was accepted |
| Request correlation | Every outbound frame gains `metadata.inReplyTo` when the event has an original correlation ID: debug messages (`metadata.originalCorrelationId`) and progress messages (the `progress_feedback` annotation or `candidate.metadata.originalCorrelationId`). This also closes gap G10 |
| Delivery class (Phase 2) | Debug frames are written to the outbox with a short retention (for example one hour) so a trace survives a brief background, and are never pushed (`push: none`) |

```json
{ "type": "debug.trace",
  "payload": {
    "kind": "progress",
    "source": "event-router",
    "text": "⚙️ **Stage: analysis**\n📍 Step: `llm-bot` → `egress`\n🔗 Topic: `internal.llmbot.v1`",
    "channel": "default" },
  "metadata": { "id": "<debug message id>", "inReplyTo": "<request correlationId>", "seq": 413, "timestamp": "…" } }
```

`kind` is `progress` or `completion` today. Any message a Bit sends through `sendDebugUpdate` arrives this way, so tool call and response messages need no further gateway or protocol work when they are added; the client treats an unknown `kind` as `progress`.

`brat chat` needs a small update to print `debug.started` and `debug.trace` frames.

### 8.3 App behaviour

| Topic | Design |
|---|---|
| Availability | The debug toggle in the composer is shown only when `connection.ready.permissions` contains `debug:trace` for the current server. Without it there is no debug UI at all |
| Sending | Toggle on: the frame carries `payload.debug: true` and the text unchanged. Typing `!debug …` by hand also works; the app recognises the prefix locally only to mark the message |
| Transcript | A debug message carries a small badge and a collapsible **Trace** under it, built from `debug.trace` frames whose `inReplyTo` is that message. Traces are never shown as assistant bubbles and never appear in the conversation list preview |
| Trace view | A timeline in arrival order: source service, text (rendered with the Markdown renderer from 7.1, since the existing messages use bold and inline code), relative time. The `completion` entry is summarised in the header (duration, stages) |
| Correlation ID | Shown in the trace header with a copy button, for `fleet.trace` and log searches |
| While waiting | A debug message's pending indicator shows the latest trace line, which is the most useful live feedback the app can give an operator |
| Not permitted | `chat.error` for a debug send shows "Debug mode is not enabled for this token" with a "Send without debug" action |
| Storage | Trace entries are stored with their message and deleted with it; a per-server setting clears all traces |
| Notifications | Debug frames never produce a notification |
| Unknown `debug.*` frames | Stored in the event log and otherwise ignored, like any unknown type |

### 8.4 Testing

- Gateway unit tests beside `src/services/api-gateway/`: prefix and flag activation, stripping, missing permission, a client-supplied `qos` or `metadata.debug` being ignored, debug-message routing by address, `inReplyTo` on debug and progress frames.
- Agent-dev: send `!debug hello` with a token that has `debug:trace`; expect `debug.started`, one `debug.trace` per routing step, a `completion`, then the reply. Repeat with a token without the permission and expect `chat.error` and no published event.

---

## 9. Security

| Risk | Control |
|---|---|
| Token theft from the device | Keychain, device-only accessibility, no iCloud sync; per-device tokens with expiry and revocation (Phase 2) |
| Token in a QR code or link (Phase 1) | Operator-only convenience; shown on a terminal, not sent over a network; replaced by sign-in in Phase 2 |
| Network interception | TLS required in release builds; certificate pinning is not recommended while servers are user-configurable |
| Forged event types from a client | `client:*` permissions plus the type allowlist (5.3); `ingress.principal` is always gateway-stamped |
| Message content in push | Generic push body; content fetched over TLS by the Notification Service Extension |
| Lost device | Revoke the device row; outbox access ends with the token |
| Untrusted content in replies | Replies can contain text the LLM took from tools or other users. Markdown is rendered natively with raw HTML shown as text; no web view. Links open only on a tap and show their destination; remote images load only from an allowlist (section 7.4). Action buttons send an event back to the platform and never run anything on the device by themselves |
| Debug traces expose internals (topics, service names, later tool arguments) | `debug:trace` permission from the token; the gateway alone sets `qos.tracer` and `metadata.debug`; traces go only to the initiating principal's devices and never into a push body (section 8) |
| Anonymous access | `API_GATEWAY_ALLOW_ANONYMOUS_WS` stays unset outside local development |
| Local data at rest | Database file protection `completeUntilFirstUserAuthentication`; optional Face ID gate on the UI |

---

## 10. Contracts and Testing

| Topic | Approach |
|---|---|
| Source of truth | Zod schemas in `src/types/client-protocol.ts` (frames) and `src/types/device-events.ts`, exported to `documentation/schemas/` as JSON Schema |
| Swift types | Generated into `BitBratKit/Contracts` in CI; a schema change fails the iOS build before it fails a user |
| Compatibility | Decoders ignore unknown fields and unknown frame types; `client.hello.protocol` lets the gateway refuse or adapt to old builds |
| Gateway tests | Jest unit tests beside `src/services/api-gateway/`; outbox, resume and dedupe get integration tests with two instances |
| Platform validation | Agent-dev context per change, driven by dev MCP `message.send` / `event.send` with `platform: 'api'` |
| App tests | Swift Testing for Sync, Store and Transport against a scripted fake gateway; a small UI test suite for the chat path, run in compact and regular width and across a fold and unfold (section 4.6) |
| End-to-end | The app's debug build points at a local or agent-dev stack; `fleet.trace` on the message's `correlationId` |
| Reference client | Extend `brat chat` to speak `client.hello`/resume first: it proves the protocol without Xcode in the loop |

---

## 11. Delivery Plan

| Phase | Outcome | App | Platform | Exit criteria |
|---|---|---|---|---|
| **0. Foundations** | Decisions closed, skeleton builds | Repository, CI, TestFlight, `BitBratKit` skeleton, contract generation | Decide D1 to D5; verify G7; public TLS route | A build on a device connects and receives `connection.ready`; the empty app shell uses the full inner display of an iPhone Duo and survives fold and unfold |
| **1. Chat** | Usable chat while the app is open | Servers, pairing, chat with Markdown rendering, local history, offline outbox, reconnect, debug toggle and trace view | `brat client pair`; debug mode in `api-gateway` (section 8) | A user holds a conversation, kills and reopens the app, and sees history; a message typed offline sends on reconnect; an operator sends `!debug hello` and sees the trace under the message; every Phase 1 screen passes the iPhone Duo checklist in section 4.6 |
| **2. Reliable delivery** | Nothing is lost; the user is notified | `client.hello`/resume, push registration, Notification Service Extension, sign-in, typed content parts | 5.1 to 5.4, section 7 | A reply to a backgrounded app arrives as a notification and is in the transcript on open; a gateway restart mid-request loses nothing; a device can be revoked; a generated image shows inline in the transcript |
| **3. Event gateway** | Device events in, typed responses out | Event-source framework, Shortcuts intent, Share extension, then location and others; response handlers; event log and consent UI | `device.*` schemas, routing rules, capability registry | A Shortcut automation produces an event that a routing rule turns into a notification on the phone, with the app never opened |
| **4. Options** | Decide when Phase 3 is in use | Device tools (6.5), Live Activities for long operations, widgets, watchOS, iPad layouts | `tool-orchestrator` registration | |

Chat in Phase 1 needs no platform work, so the app and the Phase 2 gateway changes can proceed in parallel. Debug mode is the one Phase 1 item that depends on a gateway change; it is small, self-contained and does not block the chat release.

---

## 12. Open Decisions

| # | Decision | Recommendation | Why it matters |
|---|---|---|---|
| D1 | App in a separate repository or under this one | Separate `bitbrat-ios`; contracts generated from this repository | Different toolchain, CI and release cadence; the cost is cross-repository contract changes |
| D2 | Distribution: operators' own deployments, or public App Store for any self-hoster | Start with the former | Decides whether a push relay is needed (5.4) and how much review-driven privacy work Phase 3 carries |
| D3 | Sign-in providers for mobile | Twitch and Discord through `oauth-flow` first; Sign in with Apple is required by App Store rules once third-party sign-in is offered to the public | Needs a mapping from an Apple ID to an `auth_users` row |
| D4 | Extend `api-gateway` or add a `device-gateway` Bit | Extend `api-gateway` | The outbox and resume fix G1 and G2 for every client, and webhook egress already lives there. Split later only if APNs or HTTP load argues for it |
| D5 | Minimum iOS version | Current minus one, built with the current SDK | Lower versions cost testing time and block newer App Intents and Observation features. The SDK, not the deployment target, decides whether the app fills the iPhone Duo inner display; fold-specific APIs are used behind availability checks |
| D6 | Conversation model: one thread per server, or many channels | One per server in Phase 1 | Multiple threads need a platform notion of conversation that `payload.channel` only approximates |
| D7 | Outbox retention and size limits | 7 days, capped per user | Storage growth versus how long a phone may stay offline |
| D9 | Who may use debug mode through the gateway | A `debug:trace` token permission, not a `DEBUG_USERS_API` list | Sprint 72 made the token the only source of gateway permissions; a second mechanism would have to be kept consistent with it |
| D8 | Markdown rendering: third-party SwiftUI renderer, or Apple's `swift-markdown` parser with an in-house renderer | Evaluate at Phase 0; prefer the in-house renderer over an unmaintained library | The renderer also draws the `text` part in section 7.2, handles untrusted input and must cope with long code blocks and tables; replacing it later touches every transcript row |

---

## References

- `documentation/services/api-gateway.md`: connections, principal, permissions
- `src/apps/api-gateway.ts`, `src/services/api-gateway/{ingress,egress,principal}.ts`: current protocol
- `src/types/events.ts`: `InternalEventV2`, `Egress`, `IngressPrincipal`
- `documentation/services/admin-ui.md`: sign-in through `oauth-flow`
- `documentation/guides/claim-check.md`: blob storage for large payloads
- `documentation/guides/adding-ingress-platform.md`: `ConnectorMetadata`, which device capabilities mirror
- `documentation/guides/dev-mcp-messaging.md`: test tooling used in section 10
- iPhone Duo (section 4.6), third-party and unverified: [dev.to: what changes in your Swift code](https://dev.to/arshtechpro/iphone-duo-for-ios-developers-what-actually-changes-in-your-swift-code-5gc5), [dev.to: what broke when my SwiftUI app met the iPhone Duo](https://dev.to/olivierbernal/what-broke-when-my-swiftui-app-met-the-iphone-duo-and-what-apples-checklist-missed-5fgb), [heynavid: sizes, hinge, fold and outer screen](https://heynavid.com/duo/developers/)
