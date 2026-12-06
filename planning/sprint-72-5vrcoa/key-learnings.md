# Key Learnings – sprint-72-5vrcoa

## Learning Records

### LEARN-001 – Compare stored JSON order-insensitively

- Statement: Equality checks between a document read back from PostgreSQL JSONB and a freshly built object must ignore object key order. JSONB returns keys shorter-first, not in insertion order.
- Kind: technical
- Derived from: OBS-005, FOLLOW-003; `139b4ff6` (`external-tool-rows.ts`); BL-017 S1, S8, S10
- Applies when: change detection, dedupe or "unchanged" decisions compare a stored `jsonb` value (schemas, configs, metadata) with a new one, especially when the decision publishes events.
- Does not apply when: both sides come from the same serialization path, or the comparison is already structural (sorted keys, deep-equal).
- Recommended action: compare with sorted keys (arrays keep their order) or a deep-equal. In tests, seed the stored side in JSONB order, or use a fake store that reorders keys.
- Confidence: high
- Tags: [postgresql, jsonb, change-detection, test-doubles]
- Supersedes: none

### LEARN-002 – A test double that is more faithful than production hides defects

- Statement: When code depends on a property of the storage layer (key order, type coercion, timestamps), a test double that preserves the property better than production lets the test pass while production fails.
- Kind: technical
- Derived from: OBS-005, OBS-006; the BL-006 adapter test "no events on an unchanged reconnect" passed with the fake store, and the behaviour failed on staging
- Applies when: unit tests use an in-memory document store, map or fake repository instead of PostgreSQL.
- Does not apply when: the code under test never reads back what it wrote.
- Recommended action: list the storage properties the code relies on, and either make the fake reproduce PostgreSQL's behaviour or cover the path with one real-database or staging check.
- Confidence: high
- Tags: [testing, test-doubles, staging-e2e]
- Supersedes: none

### LEARN-003 – Correlation IDs identify causes, not messages

- Statement: Idempotency keyed on correlationId drops fan-out events. One cause (a `bit.stopped`, an import request) produces many events sharing its correlationId, so the dedupe key must be per event (an `eventId` / `idempotencyKey` attribute).
- Kind: architecture
- Derived from: OBS-004; REQ-012, BL-021 (`resolveIdempotencyId`)
- Applies when: a service publishes several events for one cause on the same topic, and consumers use base-server's Redis idempotency.
- Does not apply when: exactly one event per correlationId per topic is guaranteed.
- Recommended action: set the `idempotencyKey` bus attribute to a per-event id for every batch publisher. Consumers dedupe on `payload.eventId`.
- Confidence: high
- Tags: [idempotency, events, nats, fan-out]
- Supersedes: none

### LEARN-004 – Ask whether an existing entry point can carry a new request type before adding a transport

- Statement: A new client-to-platform request type can usually enter through api-gateway and be routed by an event-router rule, with the reply returning through the routing slip's egress. This avoids a new publish path and its security surface.
- Kind: architecture
- Derived from: OBS-001, PART-001; REQ-004, REQ-005, REQ-006; BL-010 (cancelled), BL-019, BL-020
- Applies when: a CLI, dev tool or external client needs to trigger platform work and receive a result.
- Does not apply when: the request must bypass api-gateway (no gateway in the context), or needs streaming beyond a single correlated reply.
- Recommended action: route through api-gateway plus a seeded `routing_rules` row. Authorize in the consuming service on the gateway-stamped `ingress.principal` and a token permission, never on client-supplied identity.
- Confidence: high
- Tags: [api-gateway, event-router, security, design-review]
- Supersedes: none

### LEARN-005 – Never trust client-supplied identity for permissions

- Statement: Permissions must come only from the validated credential, and the gateway must stamp a principal field that clients cannot set. Query-string identities and prefix-based grants let unauthenticated clients escalate.
- Kind: architecture
- Derived from: OBS-002; REQ-004, BL-019 (D15), S5, S6
- Applies when: any service authorizes on `identity.*`, a connection user id, or a header a client can set.
- Does not apply when: the identity is set by the platform after authentication (for example `ingress.principal`).
- Recommended action: authorize on `ingress.principal` plus the token's own `api_tokens.permissions`. Keep dev auto-grants local-only and never grant administrative permissions such as `mcp:import`.
- Confidence: high
- Tags: [security, api-gateway, authorization]
- Supersedes: none

### LEARN-006 – Don't change the deploy transport without a stall alarm

- Statement: A state-changing staging deploy must not run over an untested connection-sharing change (such as SSH ControlMaster), and long deploys need an alarm on output stalls, not just a timeout.
- Kind: process
- Derived from: OBS-007, PART-003; REQ-027 (~38-minute outage), REQ-029 (watchdog run)
- Applies when: running `brat bit deploy` (especially `--all`) against a remote context, or wrapping `ssh`/`scp` for deploys.
- Does not apply when: deploying locally.
- Recommended action: use non-multiplexed SSH with `ConnectionAttempts` and `ServerAlive*`; test any wrapper on a read-only command first; run the deploy in the background with a monitor that alerts after 120 s without output, and check the containers as soon as it alerts.
- Confidence: high
- Tags: [staging, deploy, ssh, outage]
- Supersedes: none

### LEARN-007 – Run staging E2E clients inside the staging network

- Statement: When the workstation cannot reach staging services directly, run the real compiled client code in a throwaway container on the staging Docker network instead of re-implementing the client or opening tunnels.
- Kind: tooling
- Derived from: OBS-008, FOLLOW-006; REQ-028
- Applies when: E2E checks need WebSocket or HTTP access to staging services and the workstation's `node` is blocked or the sshd forbids forwarding.
- Does not apply when: the check is about the workstation-side path itself (for example ContextResolver discovery), which must still run on the workstation.
- Recommended action: run the service image's `node` against the read-only mounted `dist` plus a driver script; pass tokens in a 0600 env file deleted at cleanup; label the containers and use `--rm`.
- Confidence: medium
- Tags: [staging-e2e, tooling, networking]
- Supersedes: none

### LEARN-008 – Wait out api-gateway's token cache when testing permission changes

- Statement: api-gateway caches a validated token's owner and permissions for 5 minutes from first use, so a permission change is invisible to requests inside that window.
- Kind: process
- Derived from: OBS-010; REQ-029 (S5)
- Applies when: tests or operations grant or revoke `api_tokens.permissions` and expect an immediate effect.
- Does not apply when: a fresh token (never used since the gateway started) is used.
- Recommended action: schedule permission tests at least 5 minutes after the token's first use (fill the gap with token-free checks), or use a separate token per permission set.
- Confidence: high
- Tags: [api-gateway, tokens, testing]
- Supersedes: none

### LEARN-009 – Read the error before calling a failure environmental

- Statement: A test failure may be excluded as environmental only when the actual error line supports it. Exclusions from a validation script hide real defects as well as noise.
- Kind: process
- Derived from: OBS-011; REQ-032 (`agent-dev-e2e`: `service "llm-bot" depends on undefined service "tool-gateway"`)
- Applies when: a suite fails in validation and the proposal is to skip, exclude or label it unrelated.
- Does not apply when: the failure is reproduced as caused by the environment (for example a missing daemon) and that evidence is recorded.
- Recommended action: quote the decisive error line in the report; if a suite is excluded, record the evidence and a follow-up to re-include it; prefer fixing cleanup over excluding.
- Confidence: high
- Tags: [testing, validation, process]
- Supersedes: none
