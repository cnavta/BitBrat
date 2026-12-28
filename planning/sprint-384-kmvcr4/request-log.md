# Request Log – sprint-384-kmvcr4

## Request 1
**Timestamp**: 2026-12-22T17:09:39.944Z
**Prompt**: Start sprint
**Interpretation**: User initiated sprint via MCP start-sprint tool (unified worktree model)

**Details**:
- Title: Composition Registration & Deferred Bug Fixes
- Goal: Fix the registration of compositions, and fix other bugs that were discovered in recent sprints but deferred.
- Owner: castiron-cnavta
- Base: origin/main @ 69195c6b202f4b841e1cbf7a5f03de80845850fb
- Other active sprints at start: sprint-380-b9gt37, sprint-383-04iv4m
- Depends on: none

**Actions**:
- Created git worktree: .worktrees/sprint-384-kmvcr4/
- Created feature branch: feature/sprint-384-kmvcr4-composition-registration-defer (from origin/main)
- Created planning directory in worktree: .worktrees/sprint-384-kmvcr4/planning/sprint-384-kmvcr4/
- Created sprint-manifest.yaml in worktree

**Artifacts** (all in worktree, on feature branch):
- .worktrees/sprint-384-kmvcr4/planning/sprint-384-kmvcr4/sprint-manifest.yaml
- .worktrees/sprint-384-kmvcr4/planning/sprint-384-kmvcr4/request-log.md

**Note**: This sprint uses the unified worktree model where ALL sprint work (code + planning artifacts)
happens in the worktree. After PR merge, planning artifacts will be in main repo at planning/sprint-384-kmvcr4/

**Start verification (AGENTS.md 2.2 step 9)**: `pwd` = `.worktrees/sprint-384-kmvcr4`; `git branch --show-current` = `feature/sprint-384-kmvcr4-composition-registration-defer`; `git status --short --branch` = `## feature/sprint-384-kmvcr4-composition-registration-defer...origin/main`, only `planning/sprint-384-kmvcr4/` untracked.

**Tooling note**: the `start-sprint` MCP call failed with "Main branch does not exist" (the MCP server process runs outside the repository, so its `git rev-parse` check fails). The same tool function (`sprint-mcp/dist/tools/start-sprint.js`) was run with `node` from the main checkout with `SPRINT_ROOT` set; it ran under the repo lock as usual.

## Request 2 (REQ-002)
**Timestamp**: 2026-12-22T17:30:00Z
**Prompt**: "We are starting a new sprint. The goal of this sprint is to fix the registration of compositions, as well as other bugs that have been discovered in recent sprints that have been deferred. After initializing the sprint, scan the last 5 sprints for bugs that were discovered but not fixed ... and create a backlog of items found, in priority order."
**Interpretation**: Start the sprint (Request 1), then read the closing artifacts (verification report, retro, key learnings, backlog) of the five most recently completed sprints and record every bug found but not fixed as a backlog item, ordered by priority. Planning only; no code.

**Sprints scanned** (read-only, S3b): sprint-382-p20ryw (in its worktree; not merged to main), sprint-381-td8yje, sprint-75-nblegy, sprint-74-825vr9, sprint-73-e6sq95. Also read: sprint-380's `sprint-381-handoff.md`. sprint-380 and sprint-383 are in planning and have no findings.

**Result**: 21 items added (BL-001 to BL-021), all `todo`, `approval: pending`. P0: BL-001 (composition.register). P1: BL-002 to BL-006. P2: BL-007 to BL-009. P3: BL-010 to BL-021. Each item's `notes` names its source follow-up.

**Spot checks at base `69195c6b`**: BL-001, BL-004, BL-005, BL-006, BL-011, BL-012, BL-017, BL-019 confirmed still present in code. Others not yet re-verified.

**Left out, already fixed**: 5 OBS reflexes (fixed in 382); namespace hierarchy (381); unreachable `POST /mcp` route (S74 BL-014; removed, `tool-orchestrator-service.ts:704`); `.mcp.json` launcher entry (applied); grockle health record (grockle deleted in 381).
**Left out, not bugs (human/infrastructure)**: HTTPS or proxy for staging OAuth, Discord operator sign-in, one source for staging overlays across worktrees, measure the `--all` stop phase, prove obs-mcp image replacement, tool-count cap, check-token row expiry.

**Open points for the human**:
- sprint-382 is complete but not merged to main; this sprint is based on `69195c6b`, without 382's changes. BL-002 and BL-018 relate to 382 findings.
- BL-002 and BL-012 need a design decision before coding.
- No execution-plan.md yet; it follows once the human confirms which items are in scope.

## Request 3 (REQ-003)
**Timestamp**: 2026-12-22T17:45:00Z
**Prompt**: "Create a handoff document for a different agent to handle this sprint"
**Interpretation**: Write a self-contained document so another agent can take over the sprint from its current planning state. No scope or backlog change.
**Result**: `planning/sprint-384-kmvcr4/handoff.md` (state, backlog summary, BL-001 detail, open human decisions, next steps, environment notes, sources). Sprint status unchanged (`planning`); no item approved.

## Request 4 (REQ-004)
**Timestamp**: 2026-12-22T18:05:00Z (approximate)
**Prompt**: "Please familiarize yourself with the documentation in the sprint-384 planning directory and prepare for backlog execution. Do not start until I say."
**Interpretation**: Read-only preparation. No file changed.
**Result**: Reported that sprint-382 is merged (Release 0.58.0), that BL-001 is larger than described (stored shape, version ignored in lookups, delete removes the tool too early, register reports success on a failed registry write), and seven decisions for the human.

## Request 5 (REQ-005)
**Timestamp**: 2026-12-22T19:45:00Z (approximate)
**Prompt**: Answers to the seven decisions, plus: raise the scope with `agent.sendProgressUpdate` as a P1 item right after the composition fix, consider other locations such as the utility Bit, and write a document recommending a path forward that becomes backlog items after approval.

**Decisions (human)**:
1. Scope: P0-P2 (BL-001 to BL-009).
2. BL-001: include the revised scope.
3. BL-002: refuse `unassigned/*` for every caller first; per-caller rules later.
4. BL-007: notes key `user.fact.<platform>:<userId>.notes`.
5. BL-012: not implementing right now (deferred).
6. Protocol: use the updated `AGENTS.md` (committed on this branch by the human, `f4ceb848`).
7. `agent.sendProgressUpdate`: in scope as P1, directly after BL-001.

**Actions**:
- Backlog (via `backlog-write`): BL-001, BL-002 and BL-007 acceptance revised; BL-012 deferred; BL-001 to BL-009 approved for scope. Other P3 items unchanged (outside the approved scope).
- Manifest: goal extended with the progress tool; `baseCommit` updated to `50613c68`, the commit the branch now starts from (the branch had already been rebased when this turn began).
- Wrote `progress-update-tool-recommendation.md`. Its backlog items are not added yet; they wait for approval.

**Evidence**:
- Throwaway Jest probe outside the repository (deleted): a base-class Bit handler received no `correlationId` or `userId`; `extra.mcpReq._meta` held both.
- Read-only staging query: 0 registry rows for the progress tool; 0 stored compositions using it. Nothing was written to staging.

**State**: `planning`. No code changed. Next: approval of the recommendation, then backlog items, `execution-plan.md` and `validate_deliverable.sh`.

## Request 6 (REQ-006)
**Timestamp**: 2026-12-22T20:10:00Z (approximate)
**Prompt**: "What would be the increased scope taken on if we want to fix the shared base Bit class?"
**Result**: Read-only review of every tool handler. One active Bit is affected, image-gen-mcp (rate limit starts to apply, user ID in public image metadata, prompt logs). Recommended the base class fix instead of the helper.

## Request 7 (REQ-007)
**Timestamp**: 2026-12-22T20:20:00Z (approximate)
**Prompt**: "Let's move things to the utility bit, fix the base class, and go ahead with the architecture.yaml change and limit of 3 per request"
**Decisions (human)**: utility Bit; base class fix; `architecture.yaml` change; limit of 3 updates per request.
**Interpretation**: The question the human answered also proposed keeping the 5-minute image limit and leaving user IDs out of image metadata. The human did not object, so both are planned (BL-023) and restated with the plan for approval.
**Actions**:
- Backlog: BL-022 to BL-027 added after BL-001, approved for scope.
- Recommendation updated to the decided design; `touches` added to the manifest.
- Wrote `execution-plan.md` and `validate_deliverable.sh`.

**Baseline (`validate_deliverable.sh`, full run, 36 s, no code changed)**: build, config validation and ESLint (4 accepted errors) pass; full Jest 589 suites and 7103 tests pass (38 suites and 317 tests skipped, 42 todo). The three sprint outcome checks (BL-007, BL-025, BL-026) fail, as expected before implementation.

**Tooling note**: the updated `AGENTS.md` cites `npm run compress:check`, `npm run backlog:check` and `npm run changelog:compose`, and `AGENTS-uncompressed.md`; none exist in this repository at the base commit. The backlog is checked with the `backlog-read` MCP tool instead.

**State**: `planning`. Waiting for approval of `execution-plan.md`.

## Request 8 (REQ-008)
**Timestamp**: 2026-12-22T19:58:57Z
**Prompt**: "Approved, please begin, being sure to keep backog items up to date as they change."
**Decision (human)**: `execution-plan.md` approved as presented, including the 5-minute image limit default and no user IDs in image metadata.
**Interpretation**: Begin implementation in plan order, starting with BL-001; update each item's status as it changes. Staging writes still need a separate confirmation.

### Work log (REQ-008)
- **BL-001 code**: store saves the raw definition and maps columns to record fields; `{name, version}` lookups use both; the tool row follows the latest version on register, delete and startup; a failed registry write is reported and the new version is not kept; the tool cache is reloaded and clients are notified; manually assigned namespaces are kept. Evidence: 7 store tests pass on a fake pool and on a throwaway PostgreSQL 15 container; 6 handler tests; 11 of these 13 fail on the base sources; composition, tool-orchestrator and tool-gateway suites pass (1167 tests); tsc and ESLint clean. Staging check pending.
- **BL-022 done**: tools, resources and prompts on a base-class Bit receive `userId`, `userRoles`, `correlationId`, `sessionId` from `_meta`, then headers. Two prompt faults found on the way and fixed: a prompt without arguments read its context from the wrong parameter, and one with arguments passed the SDK a list where it expects a schema. Evidence: 10 tests with a real client over HTTP.
- **BL-023 done**: image-gen-mcp limits per real user, uses the caller's correlation ID, and stores no user ID with the image. Evidence: 3 new unit tests. The integration suite was already skipped (`describe.skip`); only its expectations were updated.
- **Both**: 11 of 16 tests in the two suites fail on the base sources; `src/common`, tool-orchestrator, image-gen and utility suites pass (2267 tests); tsc and ESLint clean.
- **BL-024 done**: utility provides `agent.sendProgressUpdate`; the destination comes only from the stored request. `Bit.publishEvent` became `protected` so utility can publish with the bus prefix and routing attributes. 15 sender tests and 6 tests through a real MCP client.
- **BL-025 done**: `chat/progress` capability, utility's `topics.produces`, chat profile in `env/local/llm-bot.yaml` and the guide. `config validate` passes. Token figures in the guide's profile table are estimates (+170 for the tool).
- **BL-026 done**: the tool-orchestrator stub is removed; a leftover registry row now fails with "handler not found" instead of claiming success. Reference page rewritten; examples use `mcp:agent.sendProgressUpdate`. The legacy tool-gateway version is unchanged and documented as such.
- **Checks**: `src/apps`, composition, namespace and utility suites pass (1507 tests); tsc clean; ESLint reports one error in a file this sprint has not changed.
- **BL-002 code**: `ToolGateway` refuses a tool whose only namespace is `unassigned/*` on every path (REST 403, MCP, composition steps), whatever the roles. **Consequence to tell the human**: a newly registered composition is in `unassigned/composition` and cannot be called until `architecture.yaml` maps it; `composition.register` now returns a `warning` saying so. Staging, read-only: the only unassigned rows are 99 OBS tools; all 7 reflexes that call tools, and the one composition, use mapped tools.
- **BL-004 code**: a namespace rewrite publishes `internal.tool.updated.v2` and drops the row from the gateway cache; at startup only after the tools are served. Evidence for both: `namespace-enforcement.test.ts` (9 tests, 6 fail on the base sources; the other 3 cover tools that must keep working); tool-orchestrator suites pass (1025 tests); tsc and ESLint clean. Staging checks pending.
- **BL-003 code**: `up()` watches the started containers (15 s to 2 min) and fails only the services that exit, restart or stay unhealthy; unset Compose variables are listed by name in the summary. **To tell the human**: context-pack is unhealthy on staging (BL-015, out of scope), so an `--all` deploy there will now report 1 failure and exit 1 until that is fixed.
- **BL-005 code**: a context deploy syncs the context's own secure directory; the remote copy is only removed when there is a local one to replace it. `down`, `ps` and `logs` no longer clean or sync the remote host.
- **BL-006 code**: scaffolding writes `env/<context>/.env.brat`, never the root file.
- **BL-008 code**: `--all` keeps each running service on its port, unless another service claims that port explicitly.
- **Checks**: brat orchestration, context, command and dev-mcp suites pass (709 tests); all 10 context/scaffold tests fail on the base sources; tsc and ESLint clean.
- **BL-009 done, no code change**: the route tests passed 20 of 20 times while the full Jest suite ran next to them, 20 of 20 earlier alone and with their neighbours, and 200,000 state round trips gave no failure. The cause of the single sprint-75 failure stays unknown, because its log was deleted. Noticed while reading, not changed: `verifyState` returns false if the clock steps back between creating and checking a state, and throws instead of returning false when the signature has the wrong length.
- **Full validation after BL-001 to BL-006, BL-008 and BL-022 to BL-026 code**: build, config validation and ESLint (4 accepted errors) pass; full Jest 598 suites, 7180 tests pass. One outcome check fails as expected: BL-007 is not implemented.
- **BL-007 not started**: it depends on BL-001, which is open until its staging check passes, and the backlog rules allow an override only on human direction. Order: prove BL-001 on staging, then implement BL-007 and redeploy tool-orchestrator.
- **Staging preparation (read-only)**: dry runs for tool-orchestrator, utility, image-gen-mcp and llm-bot pass; the staging overlay and secure files in this worktree equal the main checkout's; staging holds 1 composition and 427 registry rows (99 unassigned, all OBS).

## Request 9 (REQ-009)
**Timestamp**: 2026-12-22 (after the checkpoint)
**Prompt**: "Approved, go ahead with the staging rollout"
**Decision (human)**: the six rollout steps are approved: table backups; deploys of tool-orchestrator, utility and image-gen-mcp; `chat/progress` for llm-bot and its redeploy; test composition, messages and reflexes; then BL-007 with a second tool-orchestrator deploy, version 2 of `image.generate_with_notes` and one or two real images.

### Work log (REQ-009)
- **Backups**: `compositions_backup_s384` (1 row) and `platform_tool_registry_backup_s384` (427 rows); images of the four services tagged `pre-s384`.
- **Deploys (2026-12-22)**: tool-orchestrator (385 s, all layers rebuilt), utility, image-gen-mcp, then llm-bot with `chat/progress` in its git-ignored overlay (copy: `env/staging/llm-bot.yaml.bak-s384`). All healthy. The new summary named one unset Compose variable, `LLM_BOT_LLM_API_KEY`.
- **BL-001 done**: `evidence/bl-001-staging.cjs`. A new name is refused by the BL-002 rule, so the call was proven with a temporary copy of `image.generate_with_notes`, deleted afterwards. One image generated.
- **Found on 2026-12-24**: all containers were recreated on 2026-12-22T22:17Z from the images built by this rollout (not by this agent), and someone registered `open-stream-pop` on 2026-12-23T01:44Z. It is in `unassigned/composition`, so it cannot be called. Left as it is; for the human.
- **BL-002 done**: unassigned OBS tools get 403; `!crash` ran (it raised the real counter `star_citizen_crashes_this_patch` from 1 to 2); `!quack` passed the access check, but OBS was not connected.
- **BL-027 done**: `evidence/chat-frames.cjs`: progress update at 4.6 s, answer at 14.9 s, request marked final only with the answer.
- **BL-007 code**: the runner fills the composition `context` with `userId`, `sessionId` and `timestamp` (the guide already promised the last two), and a pointer can contain `{{name}}`, filled from that context. The example is version 2 and names no user. Evidence: 1134 composition and tool-orchestrator tests pass; 6 of the new tests fail on the base sources; tsc and ESLint clean.
- **BL-007 done**: tool-orchestrator redeployed (126 s); version 2 of `image.generate_with_notes` stored with `composition.register`; one image generated as test user `s384:notes-check`, whose own note was in the prompt. The note was deleted afterwards (the state row stays with an empty value). Two images were generated in total.
- **BL-004 open**: its staging check needs a namespace change while llm-bot is running, which the approved steps do not include.
- **Full validation**: 7 of 7 checks pass, including all three outcome checks; full Jest 598 suites, 7188 tests.
- **Closing documents written**: verification report, retro, key learnings, changelog fragment. BL-004 waits for the human's choice of a namespace change.

## Request 10 (REQ-010)
**Timestamp**: 2026-12-24
**Prompt**: "Go ahead and fix the `open-stream-pop` composition, and feel free to run it to test. It was create as a test itself, I asked the llm-bot to create the composition to see how well it did. Obviously there is some context that it is missing around naming."
**Decision (human)**: map `open-stream-pop` to `automation/stream`, redeploy tool-orchestrator, register a corrected version 2, and it may be run.
**Interpretation**: this also provides the namespace change for the BL-004 staging check. The remark about missing naming context is recorded as a finding; changing it is new scope and needs approval.

### Work log (REQ-010)
- **BL-004 done**: `composition:open-stream-pop` mapped to `automation/stream`; after the deploy the startup sync announced the change and llm-bot went from 28 to 29 tools in that namespace 5 s later, without a restart.
- **BL-001 reopened**: running `open-stream-pop` showed two faults. (1) llm-bot named its tools exactly as the `composition.register` description said (`obs-get-scene-item-id`); the compiler accepts that and the gateway does not. The missing context was the platform's, not the model's. (2) After version 2 was stored, calls were still checked against version 1's steps, because the gateway kept its cached row for up to 5 minutes; the first staging check missed it because both versions used the same tools.
- **BL-001 fix**: step names resolve to registry IDs when the tool row is written and when a step runs; the cached row is dropped on register and delete; the tool description is corrected and tells the model to pass on the `warning`. 5 new tests fail on the previous code; 1167 composition and tool-orchestrator tests pass; tsc and ESLint clean.
- **BL-001 done again**: on staging version 2 ran, was deleted, and version 1 (bare names, as llm-bot wrote it) ran 0.3 s later; both reached obs-mcp. Version 2 was stored again. OBS was not connected.
- **`open-stream-pop` is not finished**: `obs-get-scene-item-id` answers "Scene item ID for X in Y: N", not JSON, so step 2 cannot read the ID. The pop reflexes use fixed IDs in scene `Pops` (wat 2, fail 6, biff 4, powned 5); `booya` and `bro` are not recorded anywhere. Needs OBS running.
- **Full validation on df588c88**: 7 of 7 checks pass; 598 suites, 7193 tests. `origin/main` has not moved past the base, so no rebase was needed.
- **Handoff**: sprint status `verifying`; branch pushed once, see `publication.yaml`. No PR opened.

## Request 11 (REQ-011)
**Timestamp**: 2026-12-28T21:57:12Z
**Prompt**: "Sprint complete. Please finalize all sprint documentation, complete the sprint, then commit and push all changes"
**Decision (human)**: asked under rule S6, because sprint-380-b9gt37 is also active, the human confirmed `sprint-384-kmvcr4`. Normal completion.
**Exception (human)**: normal push without the rebase of AGENTS.md 2.8. Main moved from 50613c68 to ee2c386f after the handoff, with sprint 383's planning documents only; no shared files, trial merge without conflicts. `baseCommit` stays 50613c68.

### Work log (REQ-011)
- **Backlog check**: 0 errors; 15 done, 1 deferred, 11 P3 items todo and out of scope.
- **Validation**: not rerun; the run on df588c88 (7 of 7) still applies, because only planning documents changed since.
- **Open**: `open-stream-pop`, recorded as FOLLOW-005. No PR opened, no release.
