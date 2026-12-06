# Sprint 72 Verification Report

**Sprint**: sprint-72-5vrcoa (Extensibility: External MCP Server Import)
**Branch**: `feature/sprint-72-5vrcoa-sprint-72-extensibility-extern` (base `48028894`, Release 0.53.0)
**Status**: implementation and local validation complete; staging end-to-end (BL-017) passed (S1–S13, five defects found and fixed); closeout (BL-018) done (handoff push `b2187978`).
**Completion**: the human declared "Sprint complete" on 2026-12-05; status `complete`, `completionMode: normal`, completed 2026-12-05T17:33:26Z via the sprint MCP `complete-sprint` tool (REQ-031).

## Local validation (BL-016)

`planning/sprint-72-5vrcoa/validate_deliverable.sh` at head `d6619de5` + the uncommitted BL-016 script (2026-12-04 ~16:15Z):

| Step | Result |
|------|--------|
| Dependencies, artifacts (24 files) | PASS |
| Contracts: 7 topic constants, 6 guards, `Ingress.principal`, 7 topics in `architecture.yaml` and the catalog, v1 topics marked deprecated, 3 schemas compile, flag default false, no Sprint 72 env key in `architecture.yaml`, seeded routing rule, local dev grant, no uid/prefix permission lookup, `tool.import` stub gone, flag-gated subscription, remote-name/no-`_meta` execution, no-redirect transport, backlog validity | PASS |
| Docs: guide sections, REQ-008 deprecation timeline, link check (104 links, 0 broken; 10 pre-existing allowed) | PASS |
| `npm run build`, `brat config validate`, `brat tool import --help`, ESLint on the 73 changed TS files | PASS |
| Sprint 72 targeted suites (contracts, flags, gateway hardening, routing, import, probe, refresh, entry points, chain) | PASS |
| Full `npx jest` (without the agent-dev provisioning suites, see below) | PASS |
| Residue: `.brat/ephemeral-contexts.yaml`, `env/agent-dev-*` | PASS |
| **Total** | **77 passed, 0 failed, 1 warning** (uncommitted `backlog.yaml` at run time) |

The first run (REQ-025) failed only its residue check: `tools/brat/src/dev-mcp/tools/agent-dev.test.ts` ("provision returns JSON response") scaffolds a real agent-dev context into the repository. The residue was removed (no containers existed), the suite was added to the script's exclusions (with `agent-dev-e2e`, `agent-dev-context-manager`, `environment-validation`; they test no Sprint 72 code), and the re-run passed.

**Closeout re-run (BL-018)** at head `647825a4` (after BL-017 and its five fixes), 2026-12-04 ~17:55Z: **77 passed, 0 failed, 1 warning** (the uncommitted BL-018 start entry in `backlog.yaml`). Full jest and the targeted suites pass; the agent-dev provisioning suites stay excluded as above (`agent-dev-e2e` fails on `docker compose down`, environmental and unrelated).

**Correction after completion (REQ-032)**: the `agent-dev-e2e` failure was **not** environmental. `docker compose down` rejected the generated agent-dev compose project: `service "llm-bot" depends on undefined service "tool-gateway"`. `tools/brat/src/context/parse-dependencies.ts` hard-coded `llm` profile → `tool-gateway`, but tool-gateway has been inactive (no compose definition) since Sprint 66. The defect predates Sprint 72 (the code is from Sprint 26) but was wrongly classified and excluded here. Fix: LLM Bits depend on the active tool provider (tool-orchestrator, or tool-gateway only while it is active), and service dependencies on inactive or undefined services are dropped; three regression tests. Reproduced with the old code (1 failed), passes with the fix (13 passed, 3 skipped, no residue). Full `npx jest` including `agent-dev-e2e`: 512 suites passed, 0 failed (5681 tests). `validate_deliverable.sh` no longer excludes `agent-dev-e2e`; re-run with it included: 77 passed, 0 failed, 1 warning (the uncommitted fix).

## Backlog evidence (implementation)

| Item | Result | Evidence |
|------|--------|----------|
| BL-001 | Staging read-only baseline | request-log REQ-009 |
| BL-002, BL-003 | Contracts; flag and settings | REQ-011, `371b7f11` |
| BL-021 | Tool events v2; idempotency fix | REQ-012, `afc56f5d` |
| BL-004 | Import policy | REQ-013, `53a5c298` |
| BL-005 | Fixture server | REQ-014, `a92fa684` |
| BL-006 | Client and adapter support; execution fix | REQ-015, `720e47bb` |
| BL-019 | Gateway hardening; seeded-token fix | REQ-016, `0d939bef` |
| BL-020 | Routing rule | REQ-017, `a36b8ae4` |
| BL-007 | Import handler | REQ-018, `2a3ebd7c` |
| BL-008 | Re-import and removal | REQ-019, `fb701d0a` |
| BL-009 | Liveness probe | REQ-020, `b47585eb` |
| BL-011 | `brat tool import` | REQ-021, `27a7874f` |
| BL-012 | dev MCP `mcp.import`; context gateway URLs | REQ-022, `451c6992` |
| BL-013 | llm-bot tool refresh | REQ-023, `f46f4daf` |
| BL-014, BL-015 | Documentation; migration guide | REQ-024, `d6619de5` |
| BL-016 | Validation script | REQ-025, `5e015abb` |
| BL-017 | Staging end-to-end S1–S13 | REQ-026–REQ-029, `139b4ff6`, `647825a4`; section below |
| BL-018 | Closeout (this report, retro, key learnings, publication, main-checkout overlay, push) | REQ-030; handoff push `b2187978` (2026-12-04T17:57:12Z); completion push recorded in `publication.yaml` |
| BL-010 | Cancelled (human direction, REQ-005/REQ-006) | — |

Revisions after completion, all recorded in the item histories: BL-006 and BL-007 (S1 defects, REQ-028), BL-011 (`--gateway-url`, connect-error handling, REQ-028), BL-008 and BL-012 (S10 and S3 defects, REQ-029).

## Reconciliation

| Category | Items |
|----------|-------|
| Completed | BL-001–BL-009, BL-011–BL-021 (20 items), each with acceptance evidence in `backlog.yaml` |
| In progress | none |
| Partial | none |
| Deferred | none |
| Cancelled | BL-010 (direct NATS `BusClient`; human direction REQ-005/REQ-006) |
| Blocked | none |

## Deviations from the execution plan

| Deviation | Accepted / recorded |
|-----------|--------------------|
| BL-010 cancelled; entry through api-gateway and event-router; BL-019–BL-021 added | human direction, REQ-005/REQ-006 (plan rev. 2) |
| D10: unreachable external servers' tools become `degraded`, not `deprecated` (IP scenario 6) | human, REQ-008 |
| BL-011 and BL-012 promoted to P0; BL-013 moved from P2 to P1 | human, REQ-008 |
| BL-015 was set in progress while BL-014 was still open (WIP limit briefly exceeded; fact-gathering only) | recorded in BL-015's history |
| Staging E2E client ran in a container on the staging network, not on the workstation (`node` cannot reach LAN hosts; no SSH forwarding) | REQ-028; same compiled client code |
| S3: the dev MCP handler ran in that container with the gateway URL that `resolveGatewayUrl('staging')` (ContextResolver) returned on the workstation | REQ-029 |
| S7: "allowlisted host, dead port" tested as an unresponsive allowlisted host (paused fixture), because the allowlist entry is `host:port` | REQ-029 |
| S8: tool-orchestrator restarted by the approved `--all` redeploy of the S1 fixes rather than a lone restart | REQ-029 |
| S11: token use before/after the import measured with the same prompt with imported tools and after cleanup without them | REQ-029 |
| A second `--all` deploy (REQ-029) to put the S1 fixes live, after the single-service deploy failed on a pre-existing brat bug | REQ-029 (within REQ-026's deploy of this branch) |
| The S3 and S10 fixes (after `139b4ff6`) are unit-tested, not deployed to staging | REQ-029 |
| ~38-minute staging outage during deploy attempt 3 | disclosed, REQ-027 |

## Staging end-to-end (BL-017)

Plan confirmed by the human (REQ-026). Deploys: REQ-027 (four attempts, a ~38-minute outage) and REQ-029 (the S1 fixes, `139b4ff6`, deployed with the same approved `--all` command, 17:33–17:38Z, services stopped for about 1–4 minutes each; the single-service path failed before touching staging because of a pre-existing brat bug). Staging ran `139b4ff6` for S2–S12; the S3 and S10 fixes are covered by unit tests only. Client: the compiled branch code in a throwaway container on `bitbrat-staging-network` (`staging-e2e.js`, REQ-028), because the workstation's `node` cannot reach LAN hosts. Every database check was read-only, except the temporary permission change on the E2E token (S5).

| # | Scenario | Result | Evidence |
|---|----------|--------|----------|
| S1 | `brat tool import ext-fixture --filter echo,add,fail --secret-ref EXTERNAL_MCP_FIXTURE_TOKEN` | **PASS** (found 3 defects, fixed in `139b4ff6`) | completed: 3 registered, 1 skipped (`tool_1` filtered); rows `mcp:ext-fixture/{echo,add,fail}` active, namespaces `["external"]`; record kind `external`, env holds the `${EXTERNAL_MCP_FIXTURE_TOKEN}` reference only; `tool.registered.v2` +3, `mcp.import.{requested,completed}.v1` 1 each; v1 tool subjects unchanged; correlationId `76475829-…` |
| S2 | Execute `mcp:ext-fixture/echo` and `/add` through tool-orchestrator `POST /v1/tools/:tool` | **PASS** | 200 `sprint72-s2` (184 ms) and `42` (131 ms); fixture `tools_call` with argKeys `[text]` and `[a,b]` (remote names, no `_meta`); `tool_execution_metrics` rows origin `ext-fixture`, outcome success, toolStatus active |
| S3 | Dev MCP `mcp.import` handler, staging, `ext-fixture-2`, toolFilter `echo` | **PASS** | gateway URL from `resolveGatewayUrl('staging')` (ContextResolver) = `ws://staging.bitbrat.lan:3021/ws/v1` (= api-gateway's host port); 1 registered (`external.ext-fixture-2.echo`), 3 skipped `FILTERED`; requestedBy `dev-mcp-tool`, principal `sprint72-e2e`; correlationId `3c7c6993-…`. Found: the tool's stderr logger printed `[object Object]` (fixed) |
| S4 | Policy rejections (server-side; client validation bypassed) | **PASS** | stdio → `UNSUPPORTED_TRANSPORT`; `https://example.com/mcp` → `URL_NOT_ALLOWED` (not in the allowlist); `http://llm-bot:3000/mcp` → `URL_NOT_ALLOWED` (platform service); name `llm-bot` → `NAME_CONFLICT` (existing non-external record, checked before the name pattern); literal `env` → `INVALID_REQUEST`; no `ext-s*` record or row written |
| S5 | Authorization | **PASS** | anonymous import → `FORBIDDEN` (not authenticated, principal `anonymous`); token with permissions `[]` → `FORBIDDEN` (lacks `mcp:import`); the same token's `event.inject.v2` → rejected by api-gateway (needs `event:inject`); nothing written. The gateway's 5-minute token cache (documented) delayed the permission change: a first attempt inside the window still carried `mcp:import` and failed at the fixture's own auth (`CONNECTION_FAILED … Unauthorized`, no secretRef given) |
| S6 | Anonymous `?userId=brat-dev-mcp:x` → `event.inject.v2`; chat still works | **PASS** | correlated rejection `Permission denied: event.inject.v2 requires "event:inject"`; `@BitBrat` round trip: llm-bot reply in 5.6 s |
| S7 | Allowlisted host, unresponsive (fixture paused) | **PASS** | `TIMEOUT` after 30 s (`MCP_IMPORT_TIMEOUT_MS`); one connect attempt; no `ext-s7-dead` record; no reconnect loop |
| S8 | Restart tool-orchestrator (the REQ-029 `--all` deploy restarted every Bit) | **PASS** | ext-fixture reconnected at boot with the stored filter (listed 4, selected 3); 0 tool events and 0 restarts for ext-fixture (the S1 defects stay fixed); 262 tools, 0 attributed to tool-orchestrator, no new rows; v1 tool subjects unchanged although every Bit restarted |
| S9 | Fixture stopped, execute, started | **PASS** | stopped 17:45:07Z; probe failures 1/2/3 at 17:45:21, 17:46:21, 17:47:21Z (one reconnect per round, no loop); at the third all 4 fixture rows `degraded (external.unreachable)` with 4 `tool.updated.v2` (trigger `external.unreachable`); execution logged `tool_gateway.execute.degraded` and failed (`MCP client not found`) while the server was down; all 259 Bit tools stayed active; started 17:47:42Z → next round (17:48:21Z) `reachable_again` + `recovered`, rows active, markers cleared, 4 `tool.updated.v2` (trigger `external.recovered`), echo 200 again; llm-bot refreshed on each batch |
| S10 | Narrower re-import; remove `ext-fixture-2`; remove `llm-bot` | **PASS** (found 1 defect, fixed after the run) | re-import `--filter echo,add`: echo/add `UNCHANGED` (the S1 key-order fix on real JSONB), `fail` removed; `remove ext-fixture-2`: row deleted, record `inactive` with `removedAt`; `remove llm-bot` → `NOT_EXTERNAL`; `tool.removed.v2` 2 (trigger import); llm-bot refresh total 290, removed 2. Found: `fail` was listed twice (`removed` and `skipped FILTERED`), so `skipped` read 4 instead of 3; fixed in the handler (one entry per tool), test tightened (failed before the fix); not redeployed |
| S11 | Chat that needs the fixture's `echo` | **PASS** | llm-bot refreshed on the S3 import (`tool_refresh.completed` total 292, added 1, correlationId of the import); tools offered as `mcp_external_ext-fixture_{echo,add,fail}`; the model called `mcp_external_ext-fixture_echo` (74 ms), tool-orchestrator ran `mcp:ext-fixture/echo`, the fixture logged the call, the reply quoted `sprint72-chat-echo`; token use (`prompt_logs`, total tokens): the same plain-hello prompt cost 17,108 with the 4 imported tools (296 tools offered) and 17,117 after cleanup without them (292 offered), so the fixture's tools cost nothing measurable beyond response variance; the echo chat cost 17,220 (2 steps, 1 tool call) |
| S12 | Cleanup | **PASS** | `ext-fixture` removed through the product path (2 rows deleted); the two inactive tombstone records deleted (scoped to kind external, status inactive); test token revoked; fixture container and the host runner files (incl. the 0600 token env file) removed; local token files deleted. Staging = baseline: 259 tools (0 tool-orchestrator, 0 external, all active), 22 records, 4 tokens (none with permissions), 18 active Bits, 26 containers up; rules 12 = 11 + `mcp-import-request` (kept, REQ-026). Worktree overlay: `ENABLE_EXTERNAL_MCP_IMPORT: true`, `EXTERNAL_MCP_ALLOWED_HOSTS: ""`, fixture token removed. The running tool-orchestrator keeps the test allowlist until the next deploy (overlays are resolved at deploy time); nothing it allows exists any more |
| S13 | Flag off; `EXPIRED` | Covered by unit tests (`validate_deliverable.sh`); the flag stays on in staging (REQ-026) | |

### Defects found by the staging E2E

| # | Found in | Defect | Fix |
|---|----------|--------|-----|
| 1 | S1 (setup) | `brat tool import` crashed on an unhandled `ApiGatewayClient` `'error'` event when the gateway was unreachable | error listener; `rejected` with the gateway URL; `--gateway-url` flag (`139b4ff6`) |
| 2 | S1 | External row refresh compared schemas with order-sensitive JSON; PostgreSQL JSONB reorders keys, so every reconnect published spurious `tool.updated.v2` and overwrote the import provenance | key-order-insensitive comparison (`139b4ff6`); verified live in S8 and S10 |
| 3 | S1 | The import's live connect lacked the record's `status`, so the registry watcher restarted the new connection | `status: 'active'` on the live connect (`139b4ff6`); verified live in S10 (one restart for a changed filter, none from the watcher) |
| 4 | S3 | dev MCP `mcp.import` stderr logger printed `[object Object]` | JSON formatting of object arguments; test |
| 5 | S10 | Re-import outcome listed a removed tool twice (`removed` and `skipped FILTERED`) | one entry per tool; test tightened |

### Follow-ups (not Sprint 72 code)

- `brat bit deploy <service> --context staging` fails for remote contexts: the minimal compose file is written locally and its local path is handed to the remote compose (`docker-compose-strategy.ts:402-475`); the bulk path transfers the file and uses the remote path.
- Most services exit 137 on `docker stop` (no shutdown within the 10 s grace), so a full staging redeploy stops containers one by one for 4–5 minutes.
- tool-orchestrator reconnects `obs-mcp` and `tool-gateway` about every 15 s (15–16 connects in 4 minutes).
- `ToolRegistry` and the health updater call the logger pino-style (`logger.debug(obj, msg)`), so their entries are serialized as character maps (`{"0":"t","1":"o",…}`).
- Context discovery for staging falls back to port 3004 when SSH fails; `staging-e2e.js` retries, `brat` does not.
- The workstation's `node` cannot reach LAN hosts (`EHOSTUNREACH`; probably macOS Local Network privacy); `curl` and `ssh` can.
