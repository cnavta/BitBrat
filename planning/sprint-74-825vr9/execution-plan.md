# Execution Plan – sprint-74-825vr9

**Sprint**: Sprint 74: Follow-up Items from Sprints 71–73
**Backlog**: `planning/sprint-74-825vr9/backlog.yaml` (BL-001 … BL-019; BL-014 to BL-016 deferred in REQ-003)
**Branch**: `feature/sprint-74-825vr9-sprint-74-follow-up-items-from` (base `0e1694a4`; kept as is by the human's decision in REQ-003, see §2.1)
**Estimated effort**: about 41 h from the backlog estimates. P0: 5 h. P1: 15.5 h, including the staging E2E. P2: 17 h. P3 (stretch): 4 h. Without the stretch items: about 37 h.
**Status**: **Approved rev. 2** (REQ-003, 2026-12-08). Draft rev. 1 was REQ-002. Changes from rev. 1: D1 (the branch base stays as it is), D9 (P1 and P2 items only; the P3 stretch items are deferred), D2 declared. D3, D6 and D8 approved as written. D4, D5 and D7 are covered by the approval of their P1/P2 items (BL-004, BL-006, BL-009).

---

## 1. Objective

Remediate the top-priority follow-up items and bugs that Sprints 71, 72 and 73 found but did not fix, chosen from their retros, verification reports, key learnings and request logs (31 candidates, §3: 17 selected, 4 already resolved, 10 left open).

The sprint commits to three outcomes:

1. **The sprint works from a correct baseline.** The branch base and the Sprint 73 records are repaired (§2.1, §2.2).
2. **Staging iteration gets cheap and safe.** Bits stop within Docker's grace period, one service can be deployed to a remote context, `--dry-run` writes nothing, and the dev MCP server connects in a fresh worktree.
3. **Known test, log and hot-path defects are removed.** The fake document store behaves like JSONB, tool-orchestrator logs are searchable, llm-bot stops its per-request registry lookups, and the namespace execution path logs argument keys.

The sprint manifest title says "Sprints 72-73". REQ-002 extends the window to the last three sprints (71–73). The title and goal are aligned on approval (D9).

## 2. Findings That Gate the Sprint

### 2.1 The sprint branch is based on a regressive merge commit

| Fact | Evidence |
|------|----------|
| The branch has no commits of its own. Its base is `0e1694a4` "Merge branch 'main' into unjust/crankle-floodpants" (2026-12-08 13:08 -0500), which exists only locally. | `git log --graph`; `git branch -a --contains 0e1694a4` lists only this branch and `unjust/crankle-floodpants` |
| `0e1694a4` merges the stale local `main` (`543ade43`, Release 0.41.2) into `origin/main` (`5b6ed3e2`, Release 0.55.0) and resolves four files toward the old side. | `git diff --stat origin/main HEAD`: `architecture.yaml` (−171 lines net), `package.json`, `package-lock.json`, `CHANGELOG.md` (−273); no other file differs |
| `architecture.yaml` on this base has **no `tool-orchestrator` service**, has `tool-gateway` `active: true`, and lacks the Sprint 70–73 topics (`internal.bit.*`, `internal.tool.*.v2`, `internal.mcp.import.*`), `TOOL_ORCHESTRATOR_NAMESPACES`, the llm-bot `MCP_AUTH_TOKEN` secret and version 0.55.0. | `git diff origin/main HEAD -- architecture.yaml` |
| `package.json` is at 0.41.2, `openai` is `^6.46.0` (was `^7.47.0`), and the `brat tool` topic and three scripts are gone. | `git diff origin/main HEAD -- package.json` |
| The main checkout is on `unjust/crankle-floodpants` at the same commit. | `git worktree list` |

Consequences: `architecture.yaml` is the canonical source (AGENTS.md §0), so builds, `brat config validate`, generated compose files and deploys from this base describe a platform without tool-orchestrator. **A staging deploy from the main checkout in its current state would not deploy tool-orchestrator and would activate tool-gateway.** All `src/`, `tools/`, `documentation/` and `planning/` content equals `origin/main`, so the code survey in §3 is unaffected.

**Decision (REQ-003): keep as is.** The sprint branch stays on `0e1694a4`, and the main checkout and `unjust/crankle-floodpants` are not touched. Rev. 1 proposed re-pointing the branch to `origin/main`; the human declined. BL-001 records the build and test baseline on this base, so that failures caused by the base are told apart from sprint regressions. What follows from the base (for example for a staging deploy from this worktree, BL-018) is reported with evidence when it is reached, and no staging write happens without the human's confirmation.

### 2.2 Sprint 73 was merged but never closed

| Fact | Evidence |
|------|----------|
| Sprint 73's manifest on `origin/main` says `status: ready-for-handoff`. | `git show origin/main:planning/sprint-73-e6sq95/sprint-manifest.yaml` |
| Its `publication.yaml` says `pushStatus: pending`, `headCommit: null`, although the branch is on origin at `3c0d6aa4` and merged as Release 0.55.0. | `git ls-remote origin 'refs/heads/feature/sprint-73*'`; `git log origin/main` |
| The Sprint 73 request log ends at REQ-007. No "Sprint complete" turn is recorded. | `planning/sprint-73-e6sq95/request-log.md` |

Rule S3 allows one active sprint, and only the human can complete a sprint (S2). BL-002 records the human's declaration for Sprint 73 and corrects the two records. It needs one sentence from the human.

## 3. Follow-up Inventory and Current Code State (verified 2026-12-08)

Sources: `retro.md` FOLLOW records, `verification-report.md` follow-up sections and `key-learnings.md` of Sprints 71–73. "S71 F3" means Sprint 71 `retro.md` FOLLOW-003.

### 3.1 Selected for this sprint

| Source | Item | Current state (evidence) | Backlog |
|--------|------|--------------------------|---------|
| S71 F3 (medium), S72 F2 (medium), S72 verification | Bits never exit after `close()`; every `docker stop` ends in SIGKILL (exit 137) after 10 s; a full redeploy spends 4–5 minutes stopping containers | **Confirmed.** The SIGTERM/SIGINT handler awaits `close()` and returns (`src/common/base-server.ts:985-991`). `close()` (`:429-484`) never closes the HTTP server: the `app.listen()` return value is discarded (`:328`). Only `restart()` exits (`:1838-1846`). `Dockerfile.service:42` uses `exec node`, so node receives the signal. | BL-003 |
| S72 F1 (high), S72 OBS-009 | `brat bit deploy <service> --context staging` fails for remote contexts | **Confirmed.** `execute()` writes `.docker-compose.<service>.temp.yaml` under the local `repoRoot` and hands that local path to the orchestrator (`tools/brat/src/orchestration/deployment/docker-compose-strategy.ts:402, 465, 475`). The bulk path copies its merged file with `scp` and uses the remote path (`:1424-1444, 1490-1494`). `syncRemoteFiles` does not list the temp file (`tools/brat/src/orchestration/docker/orchestrator.ts:600-660`). Also reported, to re-verify in BL-004: no `bitbrat-base` image on this path and a wrong `../..` build context. | BL-004 |
| S71 F9 (medium), S71 OBS-008; S73 used the chat script; **failed again at the start of this session** | bitbrat-dev MCP server does not connect | **Probable cause found.** `.mcp.json` (git-ignored, per checkout) starts it with `npm run brat -- dev-mcp start --context staging`, which runs `node dist/tools/brat/src/oclif-entry.js` relative to the worktree. This worktree was created at 16:37:08 local; `dist/` appeared at 16:41:23. A session that starts before the build finds no entry file, node exits, and the client reports "Connection closed". Probed now (dist present, tokens passed, never printed): `initialize` ok, `tools/list` returns 18 tools. Second defect: stdout carries 7 non-protocol lines at startup (2 npm banner lines, 5 pino `level:30` lines; pino in `tools/brat/src/orchestration/logger.ts:20-25` writes to stdout) and 4 more at shutdown. | BL-005 |
| Staging notes (S70–S72), S72 REQ-029 | `brat bit deploy --dry-run` is not side-effect-free on remote contexts | **Confirmed by reading.** `execute()` and the bulk path rsync `.brat/hooks` and `scp` secure files before `dryRun` is consulted; `dryRun` is only passed on to the orchestrator (`docker-compose-strategy.ts:211-240, 419-436, 476, 1510`). | BL-006 |
| S72 F3 (medium), S72 LEARN-001/002 | The fake document store preserves key order; PostgreSQL JSONB does not | **Confirmed.** `FakeDocumentStore` clones with `JSON.parse(JSON.stringify())` on `seed`, `set`, `get` (`src/apps/tool-orchestrator-service/modules/lifecycle/__fixtures__/fake-document-store.ts:18, 51-67`). 17 files import it. | BL-007 |
| S72 F5 (low), S72 verification | Logger calls in pino style produce character-map log entries | **Confirmed and larger than reported.** The platform logger is `(msg: string, context?)` (`src/common/logging.ts:173-195`). 121 calls pass `(object, 'msg')` in five tool-orchestrator modules: `tool-registry.ts` 52, `model-registry.ts` 24, `loki-client.ts` 19, `tool-observer.ts` 18, `health-updater.ts` 8. | BL-008 |
| S71 F6 (low), S71 F2 (high, residual) | llm-bot's registry schema lookup never matches | **Code still present.** `prepareToolsForLlm` queries `platform_tool_registry` once per tool on every LLM request, "ALWAYS" preferring PostgreSQL, with a second query for slash ids (`src/common/profiles/llm-profile.ts:226-275`). Sprint 71 measured 0 of 293 matches. Staging now offers 38 tools, so the cost is 38+ wasted queries per chat. Whether any lookup matches today is measured first (BL-009). | BL-009 |
| S73 F4 (low), S71 F5 (medium), S71 LEARN-001, S72 F6 (low) | The namespace path gives weaker argument evidence; no maintained end-to-end argument check | **Confirmed.** Root path logs `toolArgsKeys` (`src/apps/tool-orchestrator-service.ts:1736`); the namespace path logs only `hasArgs` (`:1841, 2114`). The check scripts live in closed sprint folders (`planning/sprint-71-ygjyxw/staging-chat-check.js`, `planning/sprint-72-5vrcoa/staging-e2e.js`). | BL-010, BL-011 |
| S73 F2 (medium, human), S71 F2 (high) | No cap or alarm on tool counts; a broad namespace list can exceed what the LLM handles well | **Mitigated on staging, unguarded elsewhere.** Staging llm-bot sees 38 tools since Sprint 73 (REQ-007). Root `/mcp` caps at `MCP_MAX_TOOLS_LIST` (default 200, `tool-orchestrator-service.ts:1529`); namespace endpoints have no cap (`:1970`). Nothing warns when the total is large. | BL-012 |
| S70 F6, S72 verification (BL-016 first run), staging notes | agent-dev tests provision real contexts into the repository | **Confirmed.** `tools/brat/src/dev-mcp/tools/agent-dev.test.ts:168-177` calls the real provision handler. Three sprints carried residue checks or suite exclusions for it. | BL-013 |
| S73 F1 (low) | Unreachable explicit `POST /mcp` route in tool-orchestrator | **Confirmed.** The route is registered in `setupNamespaceMcpRoutes` with a comment that the base route answers first (`tool-orchestrator-service.ts:670-691`). | BL-014 (deferred, REQ-003) |
| S72 F9 (low) | Stale `tool-gateway` dependencies in `docker-compose.local.yaml` | **Confirmed.** `query-analyzer` (`:260`) and `llm-bot` (`:341`) depend on `tool-gateway`, which is still defined (`:539-570`) although inactive since Sprint 66. | BL-015 (deferred, REQ-003) |
| S71 F8 (low), S71/S72/S73 link checks | NATS declarations and docs disagree with the running system; six broken documentation links are allow-listed in three sprints | **Confirmed.** `architecture.yaml:201` names `nats:2.10-alpine`; both compose files use `nats:2-alpine`. `tools/init-nats-streams.ts` is still wired as `npm run init-streams`. | BL-016 (deferred, REQ-003) |

### 3.2 Already resolved (no work)

| Source | Item | Resolution |
|--------|------|------------|
| S71 F1 (high) | Copy the Sprint 71 flag overlay to the main checkout | Done 2026-12-03 (Sprint 71 REQ-031). |
| S72 F7 (low) | Deploy the Sprint 72 closeout head to staging | Superseded: Sprint 73 deployed `95de5458`, which contains Sprint 72 (Sprint 73 REQ-006). BL-001 confirms the running commit read-only. |
| S72 OBS-011 | `agent-dev-e2e` wrongly excluded | Fixed after completion (Sprint 72 REQ-032). |
| S71 F2 (high) | Reduce the LLM tool payload | Mechanism delivered in Sprint 73; staging 288 → 38 tools. The residual guard is BL-012. |

### 3.3 Not selected (stays open; needs human direction or is not due)

| Source | Item | Why not now |
|--------|------|-------------|
| S73 F3 (medium, human) | Align namespace assignment with the documented `platform/…`, `domain/…` hierarchy | A design decision about what namespaces mean; a re-assignment rewrites staging registry rows. Needs its own framing. |
| S72 F4 (low) | 15-second reconnect loop to `obs-mcp` and `tool-gateway` | Half of it is staging data (the stale active `service_registry/tool-gateway` record, which needs approval to change). Candidate for the next sprint with BL-014. |
| S71 F4 (medium) | Copy `.secure.<context>` into sprint worktrees at sprint start | The sprint tooling is a separate repository (`sprint-mcp`), outside this repository's scope. The staging notes cover the manual step. |
| S71 F7 (low, human) | `router.dlq.v1` volume | Bounded by the 7-day retention since Sprint 71. Human decision. |
| S71 F10 (low) | Compositions rewrite `importedAt` on every start | Low impact; documented in S71 LEARN-008. |
| S72 F8 (low, human) | Phase 3 of the `internal.mcp.registration.v1` deprecation | Not due: removal is no earlier than 90 days after the Sprint 72 merge. |
| S72 verification | Context discovery falls back to port 3004 when SSH fails; `brat` does not retry | Low; workstation-specific. |
| S72 OBS-008 | Workstation `node` cannot reach the LAN | Workstation setting, not code. It worked again on 2026-12-08 (Sprint 73). |
| Sprint 70 (outside the window) | Stale `service_registry/tool-gateway` record; drop `platform_tool_registry_backup_s70_bl014` | Both need explicit human approval; neither blocks this sprint. |

## 4. Design Decisions Requiring Approval

| ID | Decision | Why |
|----|----------|-----|
| D1 | **Decided (REQ-003): the branch base stays `0e1694a4`.** Rev. 1 proposed re-pointing to `origin/main` (`5b6ed3e2`). The main checkout and `unjust/crankle-floodpants` are not touched. | Human decision. BL-001 records the baseline on this base. |
| D2 | **Declared (REQ-003: "Sprint complete")**. Sprint 73 closure: the human states "Sprint complete" for Sprint 73 (or directs otherwise). The LLM then runs the sprint MCP `complete-sprint` for `sprint-73-e6sq95` and corrects `publication.yaml` (`pushStatus: succeeded`, `headCommit: 3c0d6aa4`) in a commit on this branch, because the Sprint 73 branch is already merged. | Only the human can complete a sprint; the records are factually stale. |
| D3 | **Shutdown behaviour (all Bits, unflagged)**: on SIGTERM or SIGINT a Bit runs `close()`, then exits with code 0. `close()` also stops the HTTP server (stop accepting, close idle connections). A deadline timer, `BIT_SHUTDOWN_TIMEOUT_MS` (default 8000, below Docker's 10 s grace), forces exit code 1 with an `error` log if `close()` has not finished. The exit happens only in the signal handler, never inside `close()`, and not under Jest. | `bit.restart` already does close-then-exit in production. A flag would leave the SIGKILL path in place wherever it is off. Exit 1 on the deadline keeps a hung shutdown visible instead of looking like a clean stop. |
| D4 | **Single-service remote deploy mirrors the bulk path**: copy the minimal compose file to `<remoteDir>/.docker-compose.<service>.temp.yaml`, give the orchestrator the remote path, and make the base image and build context resolve on the remote host. Local single-service deploys do not change. | One proven transfer mechanism instead of a second design. |
| D5 | **`--dry-run` makes no remote change**: no rsync, no `scp`, no remote hook, no remote cleanup. It prints what would be transferred and run. | A preview that writes to shared staging is not a preview. |
| D6 | **Dev MCP startup**: (a) under `dev-mcp start`, every log goes to stderr, so stdout carries only protocol messages; (b) a tracked plain-JavaScript launcher (no build needed) starts the server with `node` directly, without the npm banner. When the worktree has no `dist/`, the launcher **uses the main checkout's build and says so on stderr**; if neither exists it exits with one actionable stderr line. (c) The human's git-ignored `.mcp.json` is changed to use the launcher only by the human, or by the LLM after explicit approval. | A session in a fresh worktree gets a working server instead of "Connection closed". The dev MCP is a workstation tool that talks to staging, so a build from the main checkout is acceptable for the minutes until the worktree is built. Alternatives: fail fast with a diagnostic only; or build automatically (slower than the client's connect timeout). |
| D7 | **Remove llm-bot's per-request registry schema lookup** if the BL-009 baseline confirms it matches nothing; tools keep the schema that arrives over MCP (Sprint 71 BL-021). If it does match for some tools, stop and ask. | It costs one or two queries per tool per chat and has had no effect since Sprint 68. |
| D8 | **Tool-count warning, no cap**: llm-bot logs a `warn` when the tools offered to the model exceed `LLM_TOOL_COUNT_WARN` (default 100), and tool-orchestrator logs a `warn` when one namespace endpoint serves more than `MCP_NAMESPACE_TOOL_COUNT_WARN` (default 100). Nothing is truncated. | A cap changes which tools the model can call and needs a selection rule; a warning makes the condition visible first. The thresholds are the human's to set. |
| D9 | **Decided (REQ-003): "Let's do P1 and P2 items."** The P3 items (BL-014 to BL-016) are deferred. The P0 items stay, because they are the protocol's own gates (baseline, Sprint 73 records, validation script, closeout). The manifest title and goal name Sprints 71–73. | Human decision. |

**Not changed**: topics and event contracts, routing rules, tool naming, namespace assignment, RBAC, feature-flag defaults, NATS retention, and the Sprint 72 import policy.

## 5. Scope

### In scope

- Baseline and record repair (BL-001, BL-002).
- `Bit` shutdown: HTTP server close, exit after `close()`, deadline (BL-003).
- brat deploy: single-service remote deploy and a side-effect-free `--dry-run` (BL-004, BL-006).
- Dev MCP server: stderr logging, launcher, documentation (BL-005).
- Test infrastructure: JSONB-faithful `FakeDocumentStore`; agent-dev tests that write only to temporary directories (BL-007, BL-013).
- tool-orchestrator: logger call style with a guard; `toolArgsKeys` on the namespace path; namespace tool-count warning (BL-008, BL-010, BL-012).
- llm-bot: removal of the registry schema lookup; tool-count warning (BL-009, BL-012).
- A maintained staging tool-argument check under `tools/` (BL-011).
- Documentation for every changed behaviour, `validate_deliverable.sh`, staging E2E, closeout (BL-017 to BL-019).

### Out of scope

- Everything in §3.3.
- The deferred P3 items (REQ-003): dead route removal, local compose cleanup, NATS and link reconciliation (BL-014 to BL-016).
- Changes to the main checkout, to `unjust/crankle-floodpants`, or to the `sprint-mcp` repository.
- A tool cap or tool selection for the LLM.
- Changes to `architecture.yaml` other than declaring new optional variables, where the service's existing convention lists them (checked per item; `brat config validate` must pass).
- Any release, version bump or tag.

## 6. Deliverables

| # | Deliverable | Backlog |
|---|-------------|---------|
| 1 | Build and test baseline on the kept base, read-only staging baseline | BL-001 |
| 2 | Sprint 73 completion records | BL-002 |
| 3 | `Bit` graceful shutdown with tests | BL-003 |
| 4 | Single-service remote deploy with tests | BL-004 |
| 5 | Dev MCP stderr logging, launcher, guide update | BL-005 |
| 6 | Side-effect-free remote `--dry-run` with tests | BL-006 |
| 7 | JSONB-faithful `FakeDocumentStore` | BL-007 |
| 8 | Corrected logger calls and a guard test in tool-orchestrator | BL-008 |
| 9 | llm-bot without the registry schema lookup | BL-009 |
| 10 | `toolArgsKeys` on the namespace execution path | BL-010 |
| 11 | `tools/staging-check/` tool-argument check | BL-011 |
| 12 | Tool-count warnings | BL-012 |
| 13 | agent-dev tests without repository residue | BL-013 |
| 14 | (deferred, REQ-003) Stretch cleanups | BL-014, BL-015, BL-016 |
| 15 | `validate_deliverable.sh` | BL-017 |
| 16 | Staging E2E evidence | BL-018 |
| 17 | `verification-report.md`, `retro.md`, `key-learnings.md`, `publication.yaml`, handoff push | BL-019 |

## 7. Acceptance Criteria

1. The build and test baseline on the kept base `0e1694a4` is recorded: `npm run build`, `brat config validate` and the full `npx jest`, with every failure listed and attributed (base or pre-existing), so sprint regressions can be told apart. (Rev. 1 required the branch to sit on `origin/main`; changed by D1 in REQ-003.)
2. Sprint 73's manifest is `complete` with the human's declaration recorded, and its `publication.yaml` names the pushed head.
3. A Bit that receives SIGTERM publishes `bit.stopped`, closes its HTTP server and exits with code 0 inside the deadline. A Bit whose `close()` hangs exits with code 1 at the deadline. Under Jest no process exit happens.
4. On staging, `docker stop` of a Bit returns in under 10 s with exit code 0 (not 137), for at least three different Bits, and tool-orchestrator records the matching `bit.stopped`.
5. `brat bit deploy <service> --context staging` rebuilds and recreates only that service's container on staging; every other container keeps its start time.
6. `brat bit deploy … --context staging --dry-run` performs no `rsync`, `scp`, remote hook or `ssh` write (unit-tested with a recording command runner), and the remote directory's file times are unchanged on staging.
7. With `dev-mcp start`, stdout contains only JSON-RPC messages from start to shutdown (probe: 0 non-protocol lines; today 7 at startup and 4 at shutdown). Started through the launcher from a directory without `dist/`, the server answers `initialize` and `tools/list` using the main checkout's build and reports that on stderr.
8. `FakeDocumentStore` returns object keys in JSONB order (shorter keys first, then bytewise) at every nesting level; a test that compares stored and fresh JSON with `JSON.stringify` fails against it. The full suite passes, or each new failure is fixed as a real order-dependence defect or recorded for a human decision.
9. No logger call in `src/apps/tool-orchestrator-service/` passes an object as its first argument; a guard test fails if one is added. On staging, `tool_registry.*` entries have a string `msg` and named context fields.
10. llm-bot issues no `platform_tool_registry` query while preparing tools for an LLM request, and an `@BitBrat` chat on staging still sends tool arguments (`toolArgsKeys` non-empty).
11. A tool call through `/mcp/<namespace>` logs `toolArgsKeys` at tool-orchestrator, as the root path does.
12. `node tools/staging-check/tool-args-check.js --context staging` sends an `@BitBrat` chat that needs an argument and exits 0 only when a reply arrives; it prints the correlationId and the exact log query that proves the arguments arrived. No token is printed.
13. llm-bot and tool-orchestrator each log one `warn` when the configured tool-count threshold is exceeded, and none below it. No tool is dropped.
14. A full `npx jest` leaves `git status` clean: no `.brat/ephemeral-contexts.yaml` change and no `env/agent-dev-*` directory, with no suite excluded for that reason.
15. `validate_deliverable.sh` passes; full Jest has no failure that is not on the BL-001 baseline; documentation links in touched files resolve.

## 8. Testing and Validation Strategy

- **Unit (Jest)**: each item ships tests that fail on the base code. Shutdown tests use an injected exit function and a real HTTP listener on an ephemeral port. Deploy tests use a recording command runner (the existing `docker-compose-strategy.test.ts` pattern). New timer-based tests assert outcomes, not momentary states, and run twice in the full suite before handoff (S73 LEARN-003).
- **Real process**: BL-003 includes one test that starts a minimal Bit as a child process, sends SIGTERM and asserts the exit code and time. BL-005 includes a probe test that speaks MCP over real stdio and counts non-protocol lines.
- **Real SDK**: BL-010 extends `mcp-namespace-endpoints.test.ts` (real SDK client) for the log field.
- **Storage fidelity**: BL-007's key order rule is checked once against a real PostgreSQL (the staging database, read-only `SELECT '{"bb":1,"a":2,"ccc":3}'::jsonb`), so the fake follows the real store and not an assumption (S72 LEARN-002).
- **Build and suite**: `validate_deliverable.sh` runs `npm ci`, `npm run build`, `brat config validate`, ESLint on touched files, targeted suites, full `npx jest`, the residue check and the link check. A failure is excluded only with the decisive error line quoted (S72 LEARN-009).
- **Staging E2E (BL-018)**: target is staging (standing direction; agent-dev is not used). Every staging write is confirmed with the human first, with each permanent or disruptive effect named (S71 LEARN-006). Planned scenarios:

  | # | Scenario | Checks |
  |---|----------|--------|
  | S1 | One `--all` deploy of the sprint head | 19/19; stop phase duration against the 4–5 min baseline |
  | S2 | `docker stop` + `docker start` of three Bits | exit code 0, under 10 s, `bit.stopped` recorded, tools reactivated |
  | S3 | Single-service deploy of one Bit | only that container recreated |
  | S4 | `--dry-run` against staging | no remote file time changes |
  | S5 | Tool-argument check (BL-011) | reply; `toolArgsKeys` on the namespace path |
  | S6 | Log search | `tool_registry.*` entries searchable by `msg` |
  | S7 | llm-bot request | no registry lookups; reply unchanged |
  | S8 | Dev MCP from a worktree without `dist/` | connects; `message_send` round trip |

- Safeguards for the deploy: `.secure.staging` files copied from the main checkout and compared with `cmp`, non-multiplexed SSH with retries, background run with a 120 s stall alarm (S72 LEARN-006). The branch base lacks `tool-orchestrator` in `architecture.yaml` (§2.1); what a deploy from this worktree would do to staging is established read-only and put to the human before S1 is confirmed.

## 9. Deployment Approach

No new service, topic or migration. The changes ship in the service images and in `brat` through the normal `architecture.yaml`-driven build. New variables (`BIT_SHUTDOWN_TIMEOUT_MS`, `LLM_TOOL_COUNT_WARN`, `MCP_NAMESPACE_TOOL_COUNT_WARN`) are optional with code defaults and documented in `documentation/reference/environment-variables.md`. They are declared in `architecture.yaml` only where the service's existing convention lists optional variables, so no deploy fails for a missing value. The shutdown change (D3) reaches every Bit on the next deploy of each environment.

## 10. Completion Handoff and PR Policy

- Push behavior: commit locally per backlog item; push the verified branch **once** at completion handoff (AGENTS.md §2.8). No intermediate pushes.
- PR desired: yes. **The human creates the PR** (standing decision). The LLM does not create or modify PRs.
- Timing: after verification, at completion handoff.

## 11. Release Decision

- Release guidance defined: no. Any release (`npm run release -- <bump>`) is a separate human decision and not part of sprint completion.

## 12. Dependencies

- Human decisions D1 and D2 before any code work (given in REQ-003).
- A reachable staging host, gcloud auth for the pre-deploy hook, and `.secure.staging` copied into the worktree (BL-018).
- Human confirmation before every staging write (BL-018), and before any edit of the human's `.mcp.json` (BL-005).
- A build of the main checkout for the launcher fallback (D6); the main checkout must be on a correct base for that build to be current.

## 13. Risks

| Risk | Mitigation |
|------|------------|
| The shutdown change touches every Bit; a wrong exit could drop in-flight work. | The exit follows `close()`, which already unsubscribes and tears down resources; delivery is at-least-once. Child-process test, then staging S2 on three Bits before handoff. |
| A deadline shorter than a slow `close()` turns clean stops into exit 1. | The deadline is configurable; BL-018 measures real `close()` durations on staging and the default is adjusted before handoff if needed. |
| The JSONB-faithful fake exposes order-dependent code in 17 test files. | That is the purpose. Each failure is triaged; fixes outside tool-orchestrator's lifecycle and import modules are raised with the human before they grow the scope. |
| Single-service deploy has more defects than the one confirmed (base image, build context). | BL-004 starts with a failing reproduction per defect; staging S3 uses a low-risk Bit chosen with the human. |
| The dev MCP root cause is inferred from file times, not from the client's own error log. | BL-005 reproduces the failure (start without `dist/`) before fixing, and S8 checks the fix in a real session. |
| A staging `--all` deploy recreates the whole stack. | One deploy, confirmed first, with the documented safeguards; after BL-004 later fixes use the single-service path. |
| The branch base and the main checkout carry the regressive merge (kept, REQ-003): `architecture.yaml` has no `tool-orchestrator` and has `tool-gateway` active. A deploy from either could change which services run on staging; the sprint's PR carries the base's four-file difference to `origin/main`. | Flagged in REQ-002 and decided in REQ-003. BL-001 records what fails on this base. Before BL-018 the deploy's service list is compared read-only with what runs on staging and shown to the human. |

## 14. Definition of Done

The project-wide DoD (AGENTS.md §3) applies without overrides: code quality, tests for all new behaviour, documentation, and traceability from every backlog item to commits, evidence and request-log turns.
