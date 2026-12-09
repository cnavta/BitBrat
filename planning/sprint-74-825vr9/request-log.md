# Request Log – sprint-74-825vr9

## Request 1
**Timestamp**: 2026-12-08T21:37:08.423Z
**Prompt**: Start sprint
**Interpretation**: User initiated sprint via MCP start-sprint tool (unified worktree model)

**Details**:
- Title: Sprint 74: Follow-up Items from Sprints 72-73
- Goal: Execute on follow-up items and open issues carried over from the last couple of sprints (including the sprint 72 external MCP import and sprint 73 llm-bot multi-namespace MCP connections work), as identified in their retros, key-learnings and handoff records.
- Owner: castiron-cnavta

**Actions**:
- Created git worktree: .worktrees/sprint-74-825vr9/
- Created feature branch: feature/sprint-74-825vr9-sprint-74-follow-up-items-from
- Created planning directory in worktree: .worktrees/sprint-74-825vr9/planning/sprint-74-825vr9/
- Created sprint-manifest.yaml in worktree

**Artifacts** (all in worktree, on feature branch):
- .worktrees/sprint-74-825vr9/planning/sprint-74-825vr9/sprint-manifest.yaml
- .worktrees/sprint-74-825vr9/planning/sprint-74-825vr9/request-log.md

**Note**: This sprint uses the unified worktree model where ALL sprint work (code + planning artifacts)
happens in the worktree. After PR merge, planning artifacts will be in main repo at planning/sprint-74-825vr9/

---

## REQ-002 – Planning: follow-up review of Sprints 71–73, Sprint Execution Plan and prioritized backlog
**Timestamp**: 2026-12-08T21:37:00Z – 2026-12-08T21:56:00Z
**Human intent**: "Assume the role of Lead Implementor. We have just started sprint 74. The goal of this sprint is to handle the top-priority follow-up items and bugs that have been discovered but not remediated in the last 3 sprints. Your first task is to examine those three sprint's documentation and associated artifacts, understand the existing state of the code in the relevant areas, then create a Sprint Execution Plan and Prioritized Trackable YAML Backlog breaking down the top prioritiy items into accomplishable and verifiable tasks."

**LLM interpretation**: Planning phase only (AGENTS.md §2.4); no implementation before human approval. "The last 3 sprints" are Sprints 71, 72 and 73. The manifest title says "Sprints 72-73"; the plan proposes aligning it on approval (D9).

**Artifacts read**: `retro.md`, `verification-report.md`, `key-learnings.md`, `publication.yaml`, `sprint-manifest.yaml` and the closing request-log turns of `sprint-71-ygjyxw`, `sprint-72-5vrcoa` and `sprint-73-e6sq95`; the Sprint 73 execution plan and backlog (format); `documentation/reference/execution-plan-template.md` and `backlog-example.yaml`. `documentation/reference/backlog-template.md`, named in AGENTS.md §2.3.1, does not exist; the §2.3.1 shape and the example file were used.

**Inventory**: 31 follow-up candidates (23 retro FOLLOW records and 8 items from verification reports and staging notes). 4 are already resolved, 10 stay open by design (human-owned, not due, or outside the repository), and 17 map to BL-003 … BL-016. See execution-plan §3.

**Code survey** (read-only; findings in execution-plan §3.1):
- `src/common/base-server.ts`: the signal handler awaits `close()` and returns; the `listen()` result is discarded; only `restart()` exits.
- `tools/brat/src/orchestration/deployment/docker-compose-strategy.ts` and `tools/brat/src/orchestration/docker/orchestrator.ts`: the single-service path hands a local temp compose path to a remote compose; the bulk path transfers its file; remote hook sync and secure-file copy run before `dryRun` is consulted.
- `src/apps/tool-orchestrator-service/modules/lifecycle/__fixtures__/fake-document-store.ts`: insertion-order clones; 17 importers.
- Logger call style: 121 `(object, 'msg')` calls in five tool-orchestrator modules against a `(msg, context)` logger.
- `src/common/profiles/llm-profile.ts:226-275`: per-tool registry query on every LLM request.
- `src/apps/tool-orchestrator-service.ts`: `toolArgsKeys` on the root path only; unreachable explicit `POST /mcp` route.
- `infrastructure/docker-compose/docker-compose.local.yaml`: `query-analyzer` and `llm-bot` depend on `tool-gateway`.
- `tools/brat/src/dev-mcp/tools/agent-dev.test.ts:168-177`: real provision handler in a unit test.

**Probes run** (no repository or staging state changed; `git status` afterwards shows only `planning/sprint-74-825vr9/`):
- `git fetch origin main`; `origin/main` = `5b6ed3e2` (Release 0.55.0).
- bitbrat-dev MCP server, which failed to connect at the start of this session ("Connection closed"): started with the configured command and no tokens → exits with "No authentication token found"; started with the configured environment passed through (values never printed) → `initialize` ok, `tools/list` 18 tools, 7 non-protocol stdout lines at startup and 4 at shutdown. `dist/` in this worktree has modification time 16:41:23 local, the worktree was created at 16:37:08. Throwaway probe script kept outside the repository (`/tmp/s74-devmcp-probe.js`).

**Findings that gate the sprint**:
1. **Branch base** (execution-plan §2.1): the sprint branch has no commits of its own and is based on `0e1694a4` "Merge branch 'main' into unjust/crankle-floodpants" (local only, 2026-12-08 13:08 -0500). That merge resolves `architecture.yaml`, `package.json`, `package-lock.json` and `CHANGELOG.md` toward the stale local `main` (0.41.2): no `tool-orchestrator` service, `tool-gateway` active, Sprint 70–73 topics and `TOOL_ORCHESTRATOR_NAMESPACES` missing, `openai` back at `^6.46.0`. The main checkout is on the same commit. A staging deploy from the main checkout in this state would not deploy tool-orchestrator.
2. **Sprint 73 not closed** (execution-plan §2.2): merged as Release 0.55.0, but the manifest says `ready-for-handoff`, `publication.yaml` says `pushStatus: pending`, and no completion declaration is recorded.

**Outputs**:
- `planning/sprint-74-825vr9/execution-plan.md` (draft rev. 1; decisions D1–D9)
- `planning/sprint-74-825vr9/backlog.yaml` (BL-001 … BL-019; parsed with js-yaml: 19 items, 0 structural problems, dependencies resolve; estimates total 41.5 h, of which 4 h are stretch)

**Decision points for the human**:
- D1: re-point the sprint branch to `origin/main`; and what to do with the main checkout's `unjust/crankle-floodpants` (not touched by the plan).
- D2: declare Sprint 73 complete, or direct otherwise.
- D3: unflagged close-then-exit shutdown for every Bit with an 8 s deadline.
- D6: dev MCP launcher falls back to the main checkout's build; who edits `.mcp.json`.
- D7: remove llm-bot's registry schema lookup.
- D8: tool-count warning thresholds (100 / 100), warning only.
- D9: P3 items are stretch; manifest title and goal change to "Sprints 71–73".
- Scope size: about 37 h without the stretch items; the human may cut P2 items.

**Status**: Awaiting approval. No code changed; nothing committed.

---

## REQ-003 – Plan decisions and approval
**Timestamp**: 2026-12-08T22:33:35Z
**Human**: "D1 - keep as is / D2 - Sprint complete / D3 - Approved / D6 - Approved / D8 - Approved / D9 - Let's do P1 and P2 items"

**LLM interpretation**:
- **D1 "keep as is"**: the sprint branch stays on `0e1694a4`; the main checkout and `unjust/crankle-floodpants` are not touched. BL-001 no longer re-points the branch; it records the baseline on the kept base (materially revised). Consequences of the base are reported with evidence as they are reached, and before any staging deploy (BL-018).
- **D2 "Sprint complete"**: the completion declaration for `sprint-73-e6sq95` (`completionMode: normal`), to be recorded by BL-002.
- **D3, D6, D8**: approved as written.
- **D9 "Let's do P1 and P2 items"**: BL-014, BL-015 and BL-016 (P3) are deferred by this direction. The P0 items (BL-001, BL-002, BL-017, BL-019) stay, because they are the protocol's gates and not optional scope. The manifest title and goal now name Sprints 71–73.
- **D4, D5, D7** were not named. They are the content of BL-004, BL-006 and BL-009, which are P1/P2 items and so inside "do P1 and P2 items". D7 keeps its own stop condition: if the BL-009 baseline shows that any registry lookup matches, work stops and the human decides.
- The message is taken as approval of the execution plan (rev. 2) and as the instruction to begin implementation.

**Actions**:
- `execution-plan.md` → Approved rev. 2 (status line, §2.1 decision, D1, D2, D9, AC 1, scope, risks).
- `backlog.yaml`: BL-001 … BL-013 and BL-017 … BL-019 `approval: approved`; BL-001 revised; BL-014 … BL-016 `deferred`; sprint status `in-progress`.
- `sprint-manifest.yaml`: title and goal aligned; status `in-progress` through the sprint MCP `update-sprint-status` tool.

**BL-001 (REQ-003)**, 2026-12-08T22:34Z–22:36Z:
- `npm run build` exit 0; `brat config validate` exit 0.
- Full `npx jest`: 556 suites, 516 passed, 2 failed, 38 skipped (5768 tests passed, 2 failed). Both failures are source guards that expect `tool-orchestrator` in `architecture.yaml` (`feature-flags-sprint71.test.ts`, `feature-flags-sprint72.test.ts`); they are caused by the kept base and stay red for this sprint. No residue.
- Base declares `tool-gateway` active and does not define `tool-orchestrator` (origin/main: the reverse).
- Staging, read-only over ssh: 27 containers from the Sprint 73 deploy, `context-pack` unhealthy (pre-existing, not investigated), 259 active tools, llm-bot on 4 namespaces with 38 tools, 0 of 168 registry schema lookups matched, JSONB key order confirmed.
- The sprint MCP `update-sprint-status` reported "Index Validation: 2 errors detected" for the derived `planning/sprint-index.yaml` in the main checkout. Not regenerated (it is outside this worktree and a derived cache).
- Evidence: `planning/sprint-74-825vr9/evidence/bl-001-baseline.md`. BL-001 done.
- Commit 1: `planning/sprint-74-825vr9/` (plan rev. 2, backlog, manifest, request log, baseline evidence). Validation: backlog parses (19 items); no code changed.

**BL-002 (REQ-003)**, 2026-12-08T22:36Z–22:37Z:
- Sprint MCP `complete-sprint` for `sprint-73-e6sq95` (`normal`): validated the three learning artifacts and stamped 22:36:14Z into the Sprint 73 **worktree's** manifest copy (uncommitted there, outside this worktree).
- **Correction to REQ-002**: Sprint 73 had already been completed through the tool at 21:31:06Z, six minutes before Sprint 74 started. That change sits uncommitted in the main checkout's copy of the manifest. REQ-002's "no completion is recorded" was true only of the committed records on `origin/main`. The earlier time is the one recorded.
- On this branch: Sprint 73 manifest `complete` (completedAt 21:31:06.478Z, normal), `publication.yaml` `pushStatus: succeeded` with head `3c0d6aa4` (verified with `git ls-remote`; push time not reconstructed), backlog `sprint.status: complete`, Sprint 73 request-log REQ-008.
- Commit 2 (`4a7e5411`): only `planning/sprint-73-e6sq95/` files. BL-002 done.
- Observed, not changed: the main checkout has uncommitted manifest changes for Sprints 58, 63, 66, 67, 69 and 73 and for `planning/sprint-index.yaml` (sprint tool state).

**BL-003 (REQ-003)**, 2026-12-08T22:37Z–22:47Z, graceful Bit shutdown (D3):
- `src/common/base-server.ts`: `start()` keeps the listener; `close()` stops accepting HTTP connections after `bit.stopped` is published and, at its end, waits up to 1.5 s for open requests before destroying them; the SIGTERM/SIGINT handlers call the new `shutdownAndExit()` (close, then exit 0; exit 1 on a `close()` error or at `BIT_SHUTDOWN_TIMEOUT_MS`, default 8000); `exitProcess()` is a no-op under Jest. Handlers are registered with `on` instead of `once`, so a repeated signal is ignored instead of killing the process mid-close.
- `src/common/tool-lifecycle-config.ts`: `BIT_SHUTDOWN_TIMEOUT_MS` (min 100) and the fixed `HTTP_CLOSE_GRACE_MS`.
- Tests: `src/common/__tests__/base-server-shutdown.test.ts` (21 cases) and the child fixture `src/common/__fixtures__/shutdown-bit-child.ts`. Two cases start a real Bit process and send SIGTERM: exit 0 with the port released, and exit 1 at a 300 ms deadline with a hook that never resolves.
- Mutation check: with the pre-sprint handler (close without exit) and no listener close, the 4 selected cases fail; the two child-process cases ran into Jest's 60 s timeout and left the Jest run hanging (killed by hand). The cases now kill leftover children in `afterEach` and bound the wait for exit to 8 s; the repeated mutation run failed in under 1 s per case and left no process behind.
- **Behaviour change to note**: because `close()` now stops the HTTP listener, a Bit that received `bit.shutdown` or `bit.drain` stops answering `/healthz` and `/mcp` and its process ends by itself. Before, the drained process kept listening. Documented in `documentation/reference/bit-control-plane.md`.
- Validation: `tsc --noEmit` clean; ESLint clean on the four touched source files; `jest src/common src/apps`: 137 suites passed, 2 failed (the BL-001 base-caused guards), existing base-server suites unmodified. Link check on the three touched docs: 2 broken links, both pre-existing (`../guides/execution-contexts.md` in `environment-variables.md`).
- Commit 3. BL-003 done; staging verification is BL-018 S1/S2.

**BL-004 (REQ-003)**, 2026-12-08T22:47Z–23:06Z, single-service deploy to remote Docker contexts (D4):
- Defects reproduced before the fix:
  1. `execute()` handed the local path `.docker-compose.<service>.temp.yaml` to a compose that runs on the remote host (code reading; failing test).
  2. The minimal file had no `bitbrat-base` service, while the orchestrator builds the base image from the compose file it is given and always does so for remote targets (code reading; failing test).
  3. `build.context: ../..` copied into a file in the repository root: `docker compose … config` on a hand-made copy resolved the context two directories above the repository, and `.` resolved to it (local command, nothing started).
  4. Found while reading: with a remote path the orchestrator cannot read the file to find what to build, so it would build nothing and `up --no-build` an old image (spec case "without servicesToStart").
  5. Found while reading: live port discovery counts the redeployed service's own host port as taken, so each single-service deploy would move the service to a new host port and rewrite all ports in `.env.brat` (staging read-only: `utility` publishes 3025, `.env.brat` lists the same).
- Fix: `docker-compose-strategy.ts` adds the `bitbrat-base` definition and rewrites build contexts in the minimal file (local and remote), copies the file to `<remoteDir>/.docker-compose.<service>.temp.yaml` with `scp`, passes the remote path and `servicesToStart: [service]` to the orchestrator, and removes the local and remote temp files in `finally`. A failed transfer fails the deploy before the orchestrator is created. `port-manager.ts` gains `discoverServicePorts()` and honours `keepPortsOfProject` on the target; `orchestrator.ts` sets it for single-service operations. Bulk deploys are unchanged.
- Scope note: items 4 and 5 were not in the plan's defect list; both are on the path being fixed and are covered by tests. Item 5 changes local single-service deploys too (the service keeps its port instead of moving).
- Tests: 28 new cases in three files; 12 of the 13 strategy cases fail on the base strategy. `jest tools/brat`: 131 suites passed. `tsc --noEmit` and ESLint clean on the touched files. No agent-dev residue after the run.
- Docs: `documentation/tools/brat.md`.
- Commit 4. BL-004 done; the real remote run is BL-018 S3.

**BL-005 (REQ-003)**, 2026-12-08T22:55Z–23:19Z, dev MCP server: stderr-only logs and a launcher (D6):
- Cause, now confirmed instead of inferred: Claude Code's own log (`~/Library/Caches/claude-cli-nodejs/<project>/mcp-logs-bitbrat-dev/`, 2026-12-08T21:40:53Z) shows the server started with cwd = this worktree and ended with `Error: Cannot find module '…/sprint-74-825vr9/dist/tools/brat/src/oclif-entry.js'`. The `cwd` key of the entry in `.mcp.json` (main checkout) was not applied. Reproduced: the configured command in a directory with `package.json` and no `dist/` exits 1 with the same error.
- Stdout baseline, measured with a probe over real stdio (initialize, tools/list, one tools/call, SIGTERM): 16 non-protocol lines with `node` (5 startup, 5 session, 6 shutdown) and 20 with `npm run` (4 more banner lines). The plan's figure (7 at startup, 4 at shutdown) came from a shorter probe without a tool call.
- Fix:
  1. `orchestration/logger.ts`: `setDefaultLogDestination()` and a `destination` option. Default stays stdout, so other brat commands do not change.
  2. `dev-mcp/stdio-guard.ts`: `reserveStdoutForProtocol()` sets the default to stderr and sends `console.log/info/debug` to stderr. Called in `DevMcpStart.init()` before the command logger exists, and in `cmdDevMcp()` for the legacy CLI.
  3. `dev-mcp/tools/messaging.ts`: four `console.log` logger shims now use `console.error`.
  4. `tools/brat/bin/dev-mcp.js`: plain JavaScript, Node.js built-ins only. Uses this checkout's build, else the main checkout's build found through `git rev-parse --git-common-dir` (one stderr line), else exits 1 with one stderr line. Starts the entry with `process.execPath`, forwards SIGINT/SIGTERM/SIGHUP, exits with the server's code, and moves any stdout line that is not JSON-RPC to stderr.
  5. `cli/mcp-setup.ts`: `brat mcp setup` now writes `node tools/brat/bin/dev-mcp.js …` instead of `npm run brat -- dev-mcp start …`.
- Scope notes: item 5 and the stdout filter in item 4 are not named in the acceptance criteria. Item 5: the generator would otherwise keep writing the entry that fails. Filter: the fallback build is by definition older than this fix; with this worktree's `dist/` moved aside, the launcher ran the main checkout's build of Nov 30 (17 tools, logs on stdout) and the probe saw 0 non-protocol lines.
- Test fixture defect found and fixed: one full-suite run failed "forwards SIGTERM" once. Probable cause (not reproduced a second time, 8 runs under CPU load): the stand-in server announced its start before it installed its SIGTERM handler. The handler is now installed first. Three full `jest tools/brat` runs afterwards: 135 suites passed each.
- Launcher exit: it sets `process.exitCode` instead of calling `process.exit()`, so the last stderr/stdout lines reach a piped reader.
- Observed, not changed: a `tools/call` for an unknown tool with `--context staging` logs "Establishing new connection" and "PostgreSQL store initialized" before "Unknown tool" (about 50 ms, so no network round trip was seen). The context connection is set up before the tool name is checked.
- Observed, not changed: 15 relative links in the edited documents were already broken at HEAD (for example `../reference/brat-cli.md`, and all six in `documentation/SETUP-MCP.md`). The three links added here resolve.
- D6 record: `.mcp.json` is git-ignored and was not changed. Entry for the human to apply (keep the existing `env` block as it is):
  `"command": "node", "args": ["tools/brat/bin/dev-mcp.js", "--context", "staging"]`. If `node` is not on the client's PATH, use the absolute path that the entry uses for npm today, with `node` in place of `npm`. The `cwd` key can be removed. The launcher exists only on branches that contain this commit; in the main checkout the old entry keeps working until this sprint is merged.
- Not verified: a connection from the real Claude Code client through the launcher (needs the entry changed and a new session).
- Commit 5. BL-005 done.

**BL-006 (REQ-003)**, 2026-12-08T23:19Z–23:29Z, `--dry-run` without remote side effects (D5):
- Remote writes a dry run still made, found by reading every `ssh`/`scp`/`rsync` site in `tools/brat/src/orchestration`:
  1. `orchestrator.ts` `ensureRemoteSynced()`: `ssh … rm -rf` of the deployment files in `remoteDir` (`src`, `dist`, compose files, `.env.brat`, …), then `mkdir`, `rsync -azR` (or `scp`), then `mkdir`/`scp`/`chmod` of the GCP key. Only the compose commands were skipped.
  2. `docker-compose-strategy.ts`, single and bulk: `mkdir` and `rsync --delete` of `.brat/hooks`, every remote hook, `scp`/`chmod` of secure files, and on the bulk path `scp` of the merged compose file.
  3. `hook-executor.ts` `executeRemote('pre-deploy')`: `gcloud auth print-access-token`, then the token on the ssh command line.
- Fix: each site prints one `[dry-run] Would …` line instead (paths and names only). `HookContext.dryRun` makes `executeRemote()` return before the token is generated. `transferSecureFilesToRemote()` returns the remote paths without transferring, so the previewed compose file is the one a real run would use. The hook sync, duplicated in both paths, moved to `syncHooksDirToRemote()`.
- Still run in a dry run, read-only: `docker ps` and `docker inspect` over ssh (port discovery, api-gateway lookup).
- Local contexts: unchanged. A local hook still runs in a dry run (not in D5; recorded here, not changed).
- Verification without touching staging: the real CLI built from this tree, staging context, with `ssh`, `scp`, `rsync` and `gcloud` replaced by recording stubs on PATH. Bulk: 3 commands recorded; single service: 4; all `docker ps`/`docker inspect`. The single-service preview shows BL-004's three remote compose commands.
- Test expectation corrected during the work: remote builds run one service per batch, so two services give four compose commands, not three.
- Observed, not changed, **needs a human decision before the next staging deploy**: for a context deploy the sync code takes the secure directory name from `options.env || target.env || 'local'`, and neither is set, so it is `.secure.local`. The preview for the staging context lists `.secure.local` under both "Would remove" and "Would sync". A real deploy to staging therefore copies the deploying checkout's `.secure.local/` (local-environment secrets) to `/opt/bitbrat-staging/.secure.local`. Read-only check on staging: that directory exists and is empty. This worktree's `.secure.local` has 2 entries (the main checkout's has 4), so a deploy from here would copy them.
- Observed, not changed: `down()`, `ps()` and `logs()` call the same `ensureRemoteSynced()`, so on a remote context `ps` and `logs` also remove and re-sync the deployment files (code reading).
- Observed, for BL-013: a full `jest tools/brat` run rewrote the git-ignored `.env.brat` (100 lines) in the repository root at 18:25:54 local time. The Sprint 74 deploy tests and four older suspects (orchestrator, orchestrator.sync, environment-validation, context-validation) do not write it; the writer is not identified yet.
- Commit 6. BL-006 done; the run against the real staging host is BL-018.

**BL-007 (REQ-003)**, 2026-12-08T23:29Z–23:31Z, FakeDocumentStore returns keys in JSONB order:
- Rule confirmed on a real PostgreSQL (staging, 15.20, `transaction_read_only = on`, a SELECT of a literal, no table): keys ordered by UTF-8 byte length, then bytewise, at every nesting level; arrays keep their order; the last duplicate key wins. The query and the answer are quoted in `fake-document-store.test.ts`.
- Finding while implementing: JavaScript lists integer-like keys (`"9"`, `"10"`) first in ascending order whatever the insertion order. PostgreSQL returns `9, B, a, b, 10, …`; `JSON.parse` of that text, which is what the pg driver hands to the application, gives `9, 10, B, a, b, …`. The fake builds its objects in JSONB order, so it gives the same result as the driver. The first test compares the fake with `JSON.parse` of the recorded PostgreSQL text.
- Fix: `inJsonbOrder()` applied where a document is stored (`seed`, `set`, merge, `batch`). The recorded `batches` keep the caller's order: they are a record of calls, not stored data.
- Result for the suites that use the fake: 50 suites passed unchanged. No order-dependent code was found. The Sprint 72 comparison is the only place that compares stored JSON with fresh JSON, and it is order-insensitive.
- The fake can now catch the Sprint 72 defect: with `sameJson()` replaced by a plain `JSON.stringify` comparison, 5 tests in 3 suites fail (mutation, restored; `external-tool-rows.ts` has no diff).
- Commit 7. BL-007 done.

**BL-008 (REQ-003)**, 2026-12-08T23:31Z–23:36Z, logger argument order in tool-orchestrator modules:
- Cause: the five modules import pino's `Logger` type and call `logger.info({ …context }, 'event.name')`, but receive the platform logger (`src/common/logging.ts`, message first) through an `as any` cast. Line printed before the fix, captured from the real logger: `{"0":"t","1":"o","2":"o","3":"l", … ,"level":"debug", …}`: the event name spread into numbered keys, the context object in `msg`.
- Fix:
  1. 119 two-argument calls swapped with a script that uses the TypeScript parser (the text of each argument is unchanged): tool-registry.ts 52, model-registry.ts 24, loki-client.ts 17, tool-observer.ts 18, health-updater.ts 8.
  2. Two calls in loki-client.ts had a context and no message. They are now `loki.query.http_error` and `loki.query.success`, after the existing `loki.query_range.*` names. These are the only new event names.
  3. `modules/types/logger.ts` defines the message-first `ModuleLogger`; the five modules use it instead of pino's type, and four casts in `src/apps/tool-orchestrator-service.ts` are gone. The compiler now rejects the old order in these modules.
- Guard: `__tests__/logger-call-order.test.ts` parses every production file under `src/apps/tool-orchestrator-service/` and the service entry file and fails on a logger call whose first argument is an object literal. It first proves on inline samples that it recognises the pattern.
- Deviation 1: the guard found a 122nd call in a sixth file, `modules/gateway/tool-gateway.ts:1402` (`tool_invocation_event.logging_failed`). Fixed (argument order only), because the acceptance criterion for the guard covers the directory.
- For a human decision, not changed: `modules/gateway/tool-gateway.ts` lines 1309, 1311, 1396 and 1398 call `this.logger?.info(logData)` / `this.logger?.error(event)` with an object variable as the only argument. The platform logger prints that object under `msg`. Whether the Loki queries of ToolObserver expect the tool invocation event at the top level or under `msg` was not investigated.
- Elsewhere in `src/` (production files): 0 object-literal-first logger calls.
- Process note: one verification command failed harmlessly (an unquoted list variable is not split in zsh); nothing was changed by it, checked with `git status` and a re-count.
- Commit 8. BL-008 done.

**BL-009 (REQ-003)**, 2026-12-08T23:36Z–23:40Z, llm-bot reads no registry while preparing tools (D7):
- Baseline (acceptance 1), staging, counts of log lines only, container `bitbrat-staging-llm-bot-1` started 2026-12-08T00:46:40Z: 4 requests, 42 tools each. 168 `schema_fallback` (the MCP schema was used), 0 `schema_injected` (a registry schema was used), 0 `fallback_to_dot_format`, 0 `schema_fetch_failed`, 8 `name_mapping_fallback`. Preparation took 48 to 288 ms per request. No lookup matched, so the D7 stop condition did not apply.
- Slip: the count command wrote the container log to a temporary file in `/tmp` on the staging host and deleted it in the same command. That is a write on staging without confirmation, however small. Later commands pipe instead.
- Change: `prepareToolsForLlm()` now only puts each tool in the AI SDK shape (description, the `inputSchema` it arrived with, execute) and logs `bit.llm.prepareToolsForLlm.complete` with `totalTools`, `withSchema`, `withoutSchema` (`durationMs` dropped). Removed with it: the lazy store handle, `mapToolNameToRegistryId()` (nothing else used it) and the `jsonSchema` import.
- Behaviour that changes by design: a stored registry schema is no longer preferred over the MCP schema. On staging it never was used.
- `processor.ts`: comments and two message texts only. The event names `llm_bot.schema_injection_failed` and `llm_bot.schema_injection_unavailable` are kept so existing log queries still match.
- Commit 9. BL-009 done.

**BL-010 (REQ-003)**, 2026-12-08T23:40Z–23:43Z, argument keys in the log on the namespace path:
- Change: `mcp_server.tool_execution_via_namespace_endpoint` (registry tool through `/mcp/<namespace>`) and `mcp_server.tool_handler_invoked` (tool-orchestrator's own tool) now carry `toolArgsKeys`, the names of the arguments, as `mcp_server.tool_call.raw_params` does on root `/mcp`. Values are not logged. `hasArgs` stays.
- Test: two cases in `mcp-namespace-endpoints.test.ts` call the tool with the real SDK client, once with an argument and once without, and read the logger. The first also checks that the argument value is nowhere in the logged context. Both fail on commit a7f2e3bc (mutation, restored, `cmp` clean).
- Deviation: the own-tool event was not in the acceptance criteria. It had the same gap (`hasArgs` only) and is where the Sprint 71 defect was, so it got the same field.
- Guide: `documentation/guides/tool-orchestrator.md`, "Which Arguments Arrived". The Loki example is a plain line filter; a field query on the array was not tried against Loki, so none is documented.
- Commit 10. BL-010 done.

**BL-011 (REQ-003)**, 2026-12-08T23:43Z–23:54Z, maintained tool-argument check:
- `tools/staging-check/tool-args-check.js`: sends one `@BitBrat` chat that needs the counter tool with a `name` argument (read-only tool, the prompt of the Sprint 73 check), waits for the reply, prints the correlationId and the log query. It uses the compiled `ApiGatewayClient` and the `api` preset, as dev MCP `message.send` does. Exit codes: 0 reply, 1 failed, 2 usage / no token / no build, 3 no reply in time, 4 (`--verify-logs`) no logged tool call with arguments.
- Finding 1 (the reason for deviation 1): on staging, `mcp_server.tool_execution_via_namespace_endpoint` carries no correlationId; only `mcp_operation.started`, one millisecond later, does. A query "toolArgsKeys for this correlationId", which the acceptance criterion asks for, could not match anything. The three argument-key events now log the correlationId.
- Finding 2 (deviation 2): `ApiGatewayClient` emitted `error` with no listener when the socket failed. No caller listens (`messaging.ts`, `mcp-import.ts`, `tool/import.ts`). In a plain node process that is an uncaught exception: the process ends with a stack trace, and `connect()` never settles. Reproduced with the compiled client (`ECONNREFUSED`, exit 1); after the fix the same command prints the rejection. For the dev MCP server this means one `message.send` to an unreachable gateway ended the server, which the client shows as `Connection closed`. The fix: reject first, emit only when someone listens.
- Deviation 3: `--verify-logs` (the script runs the query and fails with exit 4 when no tool call for the correlationId logged argument names) and `--docker-host`. Without it the script would only prove that a reply came.
- **For a human decision (affects BL-018):** this branch's `architecture.yaml` (base `0e1694a4`, kept by D1) has the staging host `ssh://root@bitbrat.lan`. That name does not resolve today (`staging.bitbrat.lan` does, 192.168.229.175; `origin/main` has `staging.bitbrat.lan`). From this worktree `--context staging` therefore gives `ws://bitbrat.lan:3004/ws/v1` (port discovery fails, the fallback port is used) and every brat command for the staging context, a deploy included, cannot reach the host. The check has `--gateway-url` and `--docker-host` for this case. The main checkout's `architecture.yaml` has the same old name.
- Real runs:
  1. `--context staging` alone: `cannot connect to the gateway: getaddrinfo ENOTFOUND bitbrat.lan`, exit 1, with the hint to pass `--gateway-url`.
  2. Workstation, `--gateway-url ws://staging.bitbrat.lan:3021/ws/v1 --docker-host ssh://root@staging.bitbrat.lan --verify-logs`, 2026-12-08T23:51:30Z: correlationId `6d1b05d8-fd5c-4463-814a-558ff3e409dc`, reply after 6968 ms from llm-bot, the reply names the counter. Exit 4, which is correct for the code staging runs (Sprint 73): the log has `tool_execution_via_namespace_endpoint` for `mcp:counter.get` with `hasArgs: true` and no `toolArgsKeys`. The printed query ran as printed and matched 0 lines. This was one chat message on staging (the usual chat check); nothing else was written there.
  3. Container: the unchanged script in `bitbrat-local-llm-bot:latest` with `dist` mounted read-only, the token in a 0600 env file and a stand-in gateway in the same container: exit 0. Staging facts read for the documented command (read-only): network `bitbrat-staging-network`, image `bitbrat-staging-llm-bot:latest`, working directory `/workspace`, gateway alias `api-gateway`. The run on the staging network needs files copied to the host, so it waits for the BL-018 confirmation.
  4. The token: 0 occurrences in the output of runs 2 and 3 (counted with `grep -c`, value never printed).
- Observation, not investigated: `mcp_operation.started` on staging shows `userId: api-gateway:anonymous` for this chat, although the connection carried a token (the same in the Sprint 73 run).
- Commit 11. BL-011 done.

**BL-012 (REQ-003)**, 2026-12-08T23:54Z–23:59Z, tool-count warnings (D8: 100 and 100, warn only):
- llm-bot: `llm_bot.tool_count_above_threshold` (warn) when a request offers the model more than `LLM_TOOL_COUNT_WARN` tools. The count is taken where the tools are handed to `generateText`, after role, scope and behavioral filtering.
- Interpretation of "one warn per tool-list change": the offered list depends on the user, so comparing with the previous request would warn on every request when two users with different roles alternate. `ToolListWarner` instead reports each distinct list once (a hash of the sorted names; it remembers 64 lists, then starts again). A test covers the alternating case.
- tool-orchestrator: `mcp_server.namespace_tool_count_above_threshold` (warn) when a `/mcp/<namespace>` endpoint serves more than `MCP_NAMESPACE_TOOL_COUNT_WARN` tools. The endpoint builds its list on every request, so `IntervalWarner` allows one warning per namespace per 10 minutes (fixed constant, 256 namespaces remembered). Root `/mcp` is not covered: it has its cap and its own `mcp_server.tools_truncated` warning.
- Additions not in the acceptance criteria: `0` switches a warning off.
- Both settings are optional numeric settings (`readNumericSetting`), read once at startup, not listed in `architecture.yaml`.
- Expected on staging at the defaults: no warning (llm-bot had 42 tools, the largest namespace 25 on 2026-12-08).
- Commit 12. BL-012 done.

**BL-013 (REQ-003)**, 2026-12-08T23:59Z–2026-12-09T00:20Z, tests no longer write into the repository:
- Method: a marker file, then each suite alone, then `find -newer` over the repository (without `node_modules`, `dist`, `.git`). This also shows writes to git-ignored files, which `git status` hides.
- Writer 1, `tools/brat/src/dev-mcp/tools/agent-dev.test.ts`: "provision returns JSON response" called the real `agent_dev.provision` handler. The handler's manager is found from the working directory, so the test provisioned a real context into the repository (an entry in the tracked `.brat/ephemeral-contexts.yaml`, `env/agent-dev-<id>/` with 21 files, a compose file, and `.env.brat`) and never destroyed it.
- Writer 2, `tools/brat/src/dev-mcp/agent-dev-e2e.test.ts`: built its manager on the repository root, provisioned and destroyed there, and ended with `cleanupAll()`. **That call destroyed every agent-dev context registered in the repository, with `docker compose down -v`, including contexts a developer had provisioned.** It is also why a full run usually looked clean: it removed what writer 1 left, when it happened to run after it.
- The unidentified `.env.brat` writer from the BL-006 note: `scaffoldEnvironment()` (`tools/brat/src/commands/context/create.ts:544`), called by every provision.
- Fix: `setAgentDevManager()` in `tools/agent-dev.ts` (the tools keep their default), `test-utils/temp-repo-root.ts` (a temporary root with a copy of `architecture.yaml` and `docker-compose.local.yaml`), both suites on it. No assertion was removed; three were added (the provision answer is the success answer and its files are under the temporary root).
- Writer 3, found by the full run: `src/common/__tests__/base-server-yaml.test.ts` read `architecture.yaml` in `beforeAll` and wrote it back in `afterAll`. Its tests never change the file. So every full run truncated and rewrote the canonical configuration while other suites were reading it, and would have reverted an edit made during the run. The write is gone.
- Not changed, recorded: three suites create and remove temporary files inside the source tree (`tests/integration/docker-compose-generation.spec.ts`, `tools/brat/src/validation/architecture-schema-v2.test.ts`, `migration-detector.test.ts`), and `config.doctor` writes and removes `.brat/.doctor-test` by design. They leave nothing behind when they finish.
- **For a human decision, product behaviour, not changed:** provisioning any agent-dev context overwrites the repository root's `.env.brat`, the file every compose service of the local stack reads.
- Observation, not investigated: `tools/brat/src/dev-mcp/adapters/context-adapter.test.ts` run alone did not finish in 9.5 minutes (stopped by hand). In the full run it passes.
- Full runs: three, the last two after the final change and consecutive. Each: 534 suites passed, 2 failed (the two expected-red suites of the BL-001 baseline), 38 skipped; 5984 tests passed, 2 failed. `git status` identical before and after; `.env.brat` hash unchanged; `architecture.yaml` not touched.
- Commit 13. BL-013 done.

**BL-017 (REQ-003)**, 2026-12-09T00:20Z–00:28Z, validation script:
- `validate_deliverable.sh` passes with a clean install (`--install`): 75 passed, 0 failed, 3 warnings. Output in `evidence/bl-017-validation.txt`.
- Correction of an earlier statement of mine: the base `0e1694a4` **contains** `origin/main` (`5b6ed3e2`). It is a merge of `main` into `unjust/crankle-floodpants`, and it differs from `origin/main` in four files only: `architecture.yaml`, `package.json`, `package-lock.json` and `CHANGELOG.md`, all in an older state (version 0.41.2, no `tool-orchestrator` service, staging host `bitbrat.lan`, `openai ^6.46.0`). The sprint's commits touch none of the four.
- **For a human decision before the PR:** a pull request from this branch into `main` carries those four files with it. Merged as it is, it would set `main` back to version 0.41.2 and remove `tool-orchestrator` from `architecture.yaml`.
- Expected failures: the two source-guard tests recorded in BL-001 fail because of that `architecture.yaml`. The script runs them, requires exactly these two failures on this base and no failure once `architecture.yaml` defines `tool-orchestrator`. The decisive lines are quoted in the script's header.
- Documentation links: the script compares each broken link with the base version of the same file. 21 are in the base versions (warning); none was added.
- Finding: `jest.config.js` skips every test path matching `docker-compose.*\.test\.ts` when `docker info` fails. That pattern also matched the two strategy suites added in BL-004 and BL-006, which need no Docker. They are renamed to `.spec.ts` and run without Docker now. Three older suites that match the pattern are unchanged (`docker-compose-strategy.test.ts`, `docker-compose-strategy-secure-files.test.ts`, `generate-docker-compose.test.ts`); whether they need Docker was not checked.
- Commit 14. BL-017 done.

**BL-018 (REQ-003)**, 2026-12-09T00:29Z, blocked, question put to the human:
- No staging write has been made for BL-018. Its first acceptance criterion requires the human's confirmation of the exact steps.
- Established read-only: from this worktree `--context staging` resolves to `bitbrat.lan` (no DNS answer) and port 3004 (the fallback); `architecture.yaml` here has 19 active services with `tool-gateway` and without `tool-orchestrator`. Staging runs 27 containers from the Sprint 73 deploy, `tool-orchestrator` among them.
- Proposal put to the human: run the validation from a temporary local copy of the sprint head in which the four files that differ from `origin/main` are taken from `origin/main`. Nothing is pushed from it; the sprint branch and the main checkout are not changed.
- Second question put to the human: what to do about the four old files before the handoff push (see the BL-017 note).

**Slip (REQ-003)**, 2026-12-09T00:29Z, `backlog.yaml` was unparseable in commit bb7c71d6:
- The BL-017 evidence line quoted a regular expression with `\.` inside a double-quoted YAML string, which is not a valid escape. The backlog helper did not escape backslashes. Commit bb7c71d6 therefore contains a `backlog.yaml` that does not parse. The validation run recorded in `evidence/bl-017-validation.txt` ran before that line was written, so its backlog check passed on the earlier content.
- Found one step later, when the parse check after the BL-018 transition failed. That failure also skipped this log entry, and the commit that followed claimed "backlog.yaml parses", which was false at that moment. The commit was amended before anything was pushed: the escape is fixed, the helper escapes backslashes, and the file parses (19 items; checked with js-yaml).
- Nothing else is affected: no code or test reads the backlog.

## REQ-004 – Decisions on the four old files and on the staging run
**Timestamp**: 2026-12-09T03:54:02Z
**Human** (answers to two questions put by the LLM):
- Question 1, what to do about the four files in which the kept base differs from `origin/main`: "Restore on branch (Recommended)"
- Question 2, whether the staging steps are confirmed: "Confirmed, go ahead"

**The questions as asked** (so the answers can be read against them):
1. "The sprint branch's kept base (0e1694a4) differs from origin/main in four files, all in an older state: architecture.yaml (no tool-orchestrator service, staging host bitbrat.lan, which no longer resolves), package.json and package-lock.json (version 0.41.2, openai ^6), and CHANGELOG.md. A PR from this branch into main would carry them, and I cannot deploy to staging from this worktree. What should I do about these four files?" The chosen option read: "I add one commit on the sprint branch that sets the four files to origin/main's content. The PR then holds only Sprint 74 changes, the two expected-red test suites pass, and staging can be deployed from this worktree. The base commit itself is not rewritten."
2. "Sprint 74 staging validation (BL-018) writes to the shared staging host. The steps: (1) one `brat bit deploy --all --loki --context staging`, which recreates every container including postgres, NATS and redis, with services down for several minutes (about 12 minutes in Sprint 73); (2) `docker stop` then `docker start` of three Bits: utility, scheduler, story-engine-mcp; (3) one single-service redeploy of utility; (4) one `--dry-run` deploy, which should write nothing; (5) about three @BitBrat chat messages. Do you confirm these steps?" The chosen option read: "I run steps 1 to 5 now with the usual safeguards (non-multiplexed SSH with retries, background deploy with a 120 s stall alarm, .secure.staging copied from the main checkout and compared, never read) and record the results."

**LLM interpretation**:
- **D10 (new)**: the four files are set to `origin/main`'s content in one commit on the sprint branch. D1 stands as far as the base commit goes (it is not rewritten; the main checkout and `unjust/crankle-floodpants` are not touched). Its effect on the tree's content ends with that commit. New backlog item BL-020.
- **D11 (new)**: the five staging steps are confirmed as listed, and only those. Anything outside the list (an overlay change, a migration, a flag, a second `--all` deploy, stopping another container) needs a new confirmation.
- BL-018 is unblocked after BL-020, because the validation deploy needs the restored `architecture.yaml`.

**Actions**: BL-020 added (`todo`, approved). BL-018 stays `blocked` until BL-020 is done.

**BL-020 (REQ-004)**, 2026-12-09T03:54Z–03:57Z, the four files restored (D10):
- `git checkout origin/main -- architecture.yaml package.json package-lock.json CHANGELOG.md`. Effect in this tree: version 0.55.0, `openai ^7.47.0`, `tool-orchestrator` defined and active, staging host `staging.bitbrat.lan`.
- `npm ci` with the restored lock file, build, `brat config validate`: pass.
- Full `npx jest` twice: 536 suites passed, 0 failed (5986 tests). The two expected-red suites of the baseline pass, as predicted in BL-001.
- `validate_deliverable.sh`: diffs are now taken against `5b6ed3e2` (origin/main at sprint start); a new check requires the four files to equal it; a missing `tool-orchestrator` is a failure, no longer a warning. Passed 77, Failed 0, Warnings 2.
- Commit 16. BL-020 done.

**BL-018 (REQ-004)**, 2026-12-09T03:57Z–04:26Z, preparation, S4 and the first half of S8; the deploy waits for a sign-in:
- BL-018 moved from `blocked` to `in-progress` at 03:57:40Z (D11).
- Preparation, read-only: secure files identical to the main checkout's (`cmp`, not read), `env/staging` identical, SSH wrappers without connection sharing, 27 containers of the Sprint 73 deploy recorded, environment entry names compared (165 local, 172 remote, the 7 extra are auto-assigned `*_HOST_PORT` entries).
- Step 4 of D11 (S4) run first as a preview: `bit deploy --all --loki --context staging --dry-run`, 04:00:24Z–04:00:26Z, exit 0. Remote listing (3015 entries with modification time and size), containers and images identical before and after. Pass.
- S8, connection part: the launcher connects with this worktree's build (18 tools) and with `dist/` moved aside (fallback to the main checkout's build, 17 tools); `dist/` restored. The `message.send` round trip follows the deploy.
- **Blocker found**: local `gcloud auth print-access-token` exits 1 (re-authentication needed). The staging host has no `gcloud`, so the pre-deploy hook depends on the locally generated token and would exit 1. The deploy was not started. An IDE terminal with `gcloud auth login` was opened for the human at 04:00Z; it timed out after 1500 s without an answer and was opened again at 04:26Z. No human input in between.
- Observations recorded in `evidence/bl-018-staging-e2e.md`: the dry run prints "Executing remotely" and "Deployment complete: 19 succeeded" without a dry-run marker; `"unresolved":["POSTGRES_PASSWORD"]` is printed on every `architecture.yaml` load.
- This deploy's stop phase will stop Sprint 73 containers, so it cannot show the BL-003 improvement; S2 and S3 measure it on Sprint 74 containers.

**BL-018 (REQ-004)**, 2026-12-09T06:22Z, blocked on the sign-in:
- The second terminal for `gcloud auth login` timed out after 7000 s without an answer; `gcloud auth print-access-token` still exits 1. No human input since REQ-004. No further terminal is opened.
- BL-018 moved to `blocked` (06:22:40Z). Nothing was written to staging beyond the nothing-changing dry run; staging still runs the Sprint 73 deploy.
- A background check waits (up to two hours) for a working local token, so the confirmed steps can continue once the human has signed in. The steps stay limited to the five of D11.

## REQ-005 – The human signed in and redeployed staging
**Timestamp**: 2026-12-09T20:50:10Z
**Human**: "We added the gcp creds and redeployed to staging. Please continue"

**LLM interpretation**:
- Step 1 of D11 (the one `--all` deploy) was run by the human, not by the LLM. The LLM does not run a second `--all` deploy. The remaining confirmed steps stand: stop/start of utility, scheduler and story-engine-mcp, one single-service deploy of utility, the chat messages.
- "Please continue" covers BL-018's remaining scenarios and the closeout (BL-019): final validation, one push of the branch, no PR.

**Verified before continuing (read-only, 2026-12-09T20:48Z–20:50Z)**:
- `gcloud auth print-access-token` exits 0.
- All 27 staging containers were created at 2026-12-09T19:04:21Z–19:04:41Z (26 running, `bitbrat-base` exited as designed); the 19 service images were built at 18:59:30Z.
- The deployed source equals this worktree: sha256 of 1121 files under `src`, `tools`, `infrastructure/docker-compose` plus `architecture.yaml`, `package.json`, `package-lock.json`, `Dockerfile.service` on the host; 1119 identical, the other two are generated `.env.brat` copies that exist only on the host; no tracked file under `src` or `tools` is missing there. Remote file times match this worktree's.
- The running containers hold Sprint 74 code: `base_server.shutdown.complete` is in `/workspace/dist/common/base-server.js` of utility, scheduler, story-engine-mcp, tool-orchestrator and llm-bot; `toolArgsKeys` (4 places) and the namespace tool-count warning are in tool-orchestrator's entry file.
- Local `.secure.staging` files and `env/staging` are still identical to the main checkout's.
- Not available: the deploy's own output. Its duration, the per-service result line and the stop-phase duration were not recorded by the LLM, and Docker's event history for 18:45Z–19:06Z returned nothing.

**BL-018 (REQ-005)**, 2026-12-09T20:50Z–20:56Z, the remaining staging scenarios (logged 2026-12-09T20:58Z):
- S2 (step 2 of D11): `docker stop` of utility, scheduler and story-engine-mcp returned in 0.20 s, 0.24 s and 0.17 s with exit code 0; `close()` took 24, 18 and 15 ms; tool-orchestrator recorded `bit.stopped` and reactivated the tools after `docker start`. Pass.
- S3 (step 3 of D11), attempt 1 at 20:52:06Z: exit 1, "network bitbrat-network declared as external, but could not be found". No container changed. **Slip found**: the BL-004 test fixture had the staging form of the network block, and the assertion written for it named the wrong value, so the test confirmed the defect. Fixed in commit 0560b2da (declared network name used; assertion corrected; three cases added; 4 of 16 fail on the previous code).
- S3, attempt 2 at 20:54:09Z: exit 0; only the utility container was recreated, 26 of 27 unchanged, host port kept. Pass. The retry is counted as the same confirmed step: the first attempt changed no container, and the effect named in D11 (utility recreated once) happened once.
- S5 at 20:54:35Z: `tool-args-check.js --verify-logs` exit 0; `toolArgsKeys` logged on the namespace path for the correlationId. S6: `tool_registry.*` entries have a string `msg` and are found in Loki. S7: no registry lookup line in llm-bot. S8 at 20:56:01Z: `message.send` round trip through the launcher without `dist/`. All pass.
- Chat messages sent: 2. Staging end state recorded at 20:56:15Z. No overlay was changed, so nothing has to be copied to the main checkout.
- Gap, stated in the evidence: the `--all` deploy was run by the human, so its output, duration and stop-phase duration are not recorded.
- Observation on staging: each tool execution writes two tool-orchestrator log lines whose `msg` is an object (the four `modules/gateway/tool-gateway.ts` calls listed in BL-008).
- BL-018 done. Evidence: `evidence/bl-018-staging-e2e.md`.

**BL-019 (REQ-005)**, 2026-12-09T20:59Z–2026-12-09T21:03Z, closeout:
- `verification-report.md`, `retro.md` and `key-learnings.md` written (drafted on 2026-12-09T06:25Z while BL-018 was blocked, completed with the staging results); commit 11d95cf2.
- `validate_deliverable.sh` extended: it requires the closeout documents and the staging evidence, and checks the network-name fix. `documentation/tools/brat.md` names the network rule.
- Final validation at 11d95cf2 with a clean install, 21:00:31Z–21:02:44Z: Passed 83, Failed 0, Warnings 1. Full `npx jest` twice: 536 suites passed, 0 failed, 38 skipped; 5989 tests passed. Output stored as `evidence/bl-019-validation.txt`.
- Manifest status `ready-for-handoff` set by hand in this worktree: the sprint MCP `update-sprint-status` tool rejects that value, and the failed call changed nothing. The derived sprint index in the main checkout is not updated (the main checkout is not touched, D1).
- `publication.yaml` written with `pushStatus: pending`; the single push follows the commit that adds it. The push result is recorded in a local commit afterwards and travels with the completion record, so that the branch is pushed once.
- Saved notes for future sessions updated (staging facts verified in this sprint; check the `gcloud` token before asking for a staging confirmation).
- BL-019 done. Open for the human: open the PR, apply the `.mcp.json` launcher entry (D6), decide the follow-ups in `retro.md`, declare completion.

**Handoff push (REQ-005)**, 2026-12-09T21:04Z:
- `git push -u origin feature/sprint-74-825vr9-sprint-74-follow-up-items-from`: exit 0, new branch. `git ls-remote` at 21:04:53Z: `778e79a9536006c778ac989aed72b280716d0a00`, equal to the local head. One push; no PR, tag or release by the LLM.
- `publication.yaml` now says `pushStatus: succeeded` with the pushed head. That change and this entry are in a local commit made after the push; it is not on origin and goes with the completion record once the human declares the sprint complete.

## REQ-006 – Sprint complete
**Timestamp**: 2026-12-09T21:22:47Z
**Human**: "Sprint complete. Please complete the sprint using the MCP tooling, finalized all required documentation, then commit and push all changes."

**LLM interpretation**:
- The completion declaration of AGENTS.md §2.9, mode `normal`.
- "commit and push all changes" authorizes a second push of this branch, for the completion record and the local commit 8c354c80. It replaces the single-push rule for this turn only. No PR, tag, release or version bump.

**Actions**:
- Sprint MCP `complete-sprint` (`sprint-74-825vr9`, `normal`): validated `verification-report.md`, `retro.md`, `key-learnings.md`; manifest `status: complete`, `completedAt: 2026-12-09T21:22:28.084Z`, `completionMode: normal`.
- `publication.yaml`: completion fields set. `verification-report.md` and `retro.md`: status lines name the declaration.
- No PR exists for the branch (`gh pr list`, read-only); the human opens it.
- The main checkout has uncommitted sprint-index and older manifest changes from the sprint tooling; not touched (D1).
