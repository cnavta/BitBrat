# Deliverable Verification – sprint-74-825vr9

**Sprint**: sprint-74-825vr9 (follow-up items and bugs from Sprints 71–73)
**Branch**: `feature/sprint-74-825vr9-sprint-74-follow-up-items-from` (branch point `0e1694a4`; compared against `origin/main` `5b6ed3e2`, Release 0.55.0)
**Plan**: execution-plan.md rev. 2 (approved in REQ-003; D10 and D11 added in REQ-004)
**Status**: complete. The human declared "Sprint complete" on 2026-12-09 (REQ-006); implementation, local validation and staging end-to-end validation are done.

## Summary

| Category | Items |
|----------|-------|
| Completed | BL-001 … BL-013, BL-017 … BL-020 (BL-019 completes with this report, the learning artifacts and the push) |
| Partial | none (one recorded gap in BL-018: the `--all` deploy's own output was not captured) |
| Deferred | BL-014, BL-015, BL-016 (human decision D9, REQ-003) |

## Completed

- [x] **BL-001** Baseline on the kept base `0e1694a4`: build and `brat config validate` pass; full Jest 516 suites passed, 2 failed (both caused by the base's `architecture.yaml`), 38 skipped; staging baseline read-only. Evidence: `evidence/bl-001-baseline.md`, commit `205fa58e`.
- [x] **BL-002** Sprint 73 recorded as complete with the human's declaration (REQ-003) and its pushed head (`git ls-remote`). Commit `4a7e5411`.
- [x] **BL-003** Every Bit closes its HTTP listener in `close()` and exits after SIGTERM/SIGINT: code 0 on a clean close, code 1 on a `close()` error or at `BIT_SHUTDOWN_TIMEOUT_MS` (default 8 s); no exit under Jest. `base-server-shutdown.test.ts` 21 cases, two with real child processes; 4 of 4 selected cases fail on the base code. Commit `3dfde4cb`.
- [x] **BL-004** `brat bit deploy <service>` works for remote Docker contexts: the minimal compose file is transferred and used by its remote path, carries the base image and a correct build context, and the service keeps its published host port. 13 + 5 + 10 tests; 12 of 13 strategy tests fail on the base code. Commit `cb7cc727`. A fourth defect (the external network named by its compose key) was found on staging and fixed in `0560b2da` (3 more tests). Confirmed on staging (S3).
- [x] **BL-005** The dev MCP server keeps stdout for the protocol (16 non-protocol lines before, 0 after) and starts through `tools/brat/bin/dev-mcp.js`, which falls back to the main checkout's build in a worktree without `dist/`. 29 tests. Commit `33a27544`. The human's `.mcp.json` is unchanged (D6); the entry to apply is in the request log.
- [x] **BL-006** `--dry-run` on remote contexts performs no `rsync`, `scp`, hook, token generation or remote write. 13 + 6 + 4 tests (10 fail on the base code); real CLI with recording stubs. Commit `ce44623f`. Confirmed on staging (S4, `evidence/bl-018-staging-e2e.md`).
- [x] **BL-007** `FakeDocumentStore` returns keys in PostgreSQL JSONB order at every level; the rule was read from the staging PostgreSQL 15.20 (read-only). 9 new cases, 6 fail on the base fake. No existing suite depended on key order. Commit `91485c60`.
- [x] **BL-008** 121 object-first logger calls in five tool-orchestrator modules (plus one in a sixth file) now pass the message first; a typed `ModuleLogger` and a source guard reject new ones. Commit `c50d5bc9`.
- [x] **BL-009** llm-bot no longer queries `platform_tool_registry` while preparing tools (staging baseline: 168 lookups for 4 requests, none matched). Recording-store test, 5 of 6 fail on the base profile. Commit `a7f2e3bc`.
- [x] **BL-010** tool-orchestrator logs `toolArgsKeys` on the namespace path and for its own tools. Real-SDK tests fail on the base code. Commit `fa5d0574`.
- [x] **BL-011** `tools/staging-check/tool-args-check.js` (53 tests), run against staging on 2026-12-08T23:51:30Z: reply received; `--verify-logs` exit 4 as expected for Sprint 73 code. Two deviations fixed on the way (see Deviations). Commit `9d773eb5`.
- [x] **BL-012** Warn-only tool-count warnings in llm-bot (`LLM_TOOL_COUNT_WARN`) and on namespace endpoints (`MCP_NAMESPACE_TOOL_COUNT_WARN`), default 100, 0 switches off; no tool is dropped (44 tests). Commit `6527a205`.
- [x] **BL-013** Agent-dev tests work on a temporary repository root; two consecutive full runs leave `git status` and `.env.brat` unchanged; no suite is excluded. Commit `7373794d`.
- [x] **BL-017** `validate_deliverable.sh` with the stdout probe and the link check. Commit `bb7c71d6` (its `backlog.yaml` does not parse; repaired in `a33ea5c4`, see Deviations).
- [x] **BL-018** Staging end-to-end validation, S1 to S8. The human ran the `--all` deploy (REQ-005); the deployed code was verified against this worktree. `docker stop` of three Bits: 0.17–0.24 s, exit code 0; single-service deploy of utility recreated only that container; dry run changed nothing; `toolArgsKeys` logged on the namespace path; `tool_registry.*` entries have a string `msg`; llm-bot issues no registry lookup; the dev MCP launcher completed a `message.send` round trip without `dist/`. Evidence: `evidence/bl-018-staging-e2e.md`; commits `773c9284`, `ee3b2488`, `0560b2da`, `79ba65f8`.
- [x] **BL-020** `architecture.yaml`, `package.json`, `package-lock.json` and `CHANGELOG.md` equal `origin/main`'s (D10). `validate_deliverable.sh --install`: Passed 77, Failed 0, Warnings 2; full Jest twice: 536 suites passed, 0 failed, 38 skipped; 5986 tests passed. Evidence: `evidence/bl-020-validation.txt`, commit `05f2fdc6`.
- [x] **BL-019** Closeout: this report, `retro.md`, `key-learnings.md`, `publication.yaml`, the final validation run (`evidence/bl-019-validation.txt`), manifest status `ready-for-handoff`, one push of the branch. No PR, tag or release by the LLM.

## Partial

- None. Recorded gap inside BL-018: the `--all` deploy was run by the human, so its output, its duration and the stop-phase duration (against the 4–5 minute baseline) are not on record. The stop time per Bit was measured instead (S2).

## Deferred or Cancelled

- [ ] **BL-014**, **BL-015**, **BL-016** (P3 stretch): deferred by the human, "D9 - Let's do P1 and P2 items" (REQ-003).

## Acceptance Criteria (execution-plan §7)

| AC | Result | Evidence |
|----|--------|----------|
| 1. Baseline on the kept base recorded | PASS | `evidence/bl-001-baseline.md` |
| 2. Sprint 73 manifest `complete`, publication names the pushed head | PASS | commit `4a7e5411` |
| 3. SIGTERM: `bit.stopped`, HTTP server closed, exit 0 inside the deadline; hanging `close()` exits 1; no exit under Jest | PASS | `base-server-shutdown.test.ts` (21, two real child processes) |
| 4. Staging: `docker stop` under 10 s with exit code 0 for three Bits, `bit.stopped` recorded | PASS | BL-018 S2: utility 0.20 s, scheduler 0.24 s, story-engine-mcp 0.17 s; exit code 0; `stopped_received` and `bit_stopped` at tool-orchestrator |
| 5. Staging: single-service deploy recreates only that container | PASS after a fix | BL-018 S3: first attempt failed (network name), fixed in `0560b2da`; second attempt changed only utility, 26 of 27 containers kept their start time |
| 6. `--dry-run` writes nothing (unit) and leaves remote file times unchanged (staging) | PASS | BL-006 tests; BL-018 S4 |
| 7. dev MCP stdout is protocol only; launcher works without `dist/` | PASS | `dev-mcp-stdout-probe.js` (0 non-protocol lines); BL-018 S8 (connection and `message.send` round trip, 0 non-protocol lines) |
| 8. `FakeDocumentStore` in JSONB order; full suite passes | PASS | `fake-document-store.test.ts`; full Jest |
| 9. No object-first logger call; guard; staging `tool_registry.*` entries have a string `msg` | PASS with one note | `logger-call-order.test.ts`; BL-018 S6: 36,981 entries with a string `msg`, 0 character maps. Note: four calls in `modules/gateway/tool-gateway.ts` pass an object variable as the only argument (listed in BL-008 for a human decision); on staging they write two object-`msg` lines per tool execution |
| 10. llm-bot issues no registry query; staging chat still sends arguments | PASS | `llm-profile-prepare-tools.test.ts`; BL-018 S7 (0 lookup lines; 168 before) and S5 (`toolArgsKeys` non-empty) |
| 11. Namespace path logs `toolArgsKeys` | PASS | `mcp-namespace-endpoints.test.ts`; BL-018 S5: `["key","name","scopeType","scopeValue"]` for correlationId `84671e10-11ad-47bc-aca3-0ba46261c472` |
| 12. `tool-args-check.js` exits 0 only with a reply, prints correlationId and log query, no token | PASS | 53 tests; staging runs 2026-12-08T23:51:30Z (Sprint 73 code: reply, exit 4 with `--verify-logs`) and 2026-12-09T20:54:35Z (exit 0) |
| 13. One `warn` above the threshold, none below, no tool dropped | PASS | BL-012 tests |
| 14. Full Jest leaves `git status` clean, no suite excluded | PASS | BL-013; `validate_deliverable.sh` tree comparison |
| 15. `validate_deliverable.sh` passes; no failure outside the baseline; links in touched files resolve | PASS with one note | Final run 2026-12-09T21:00:31Z–21:02:44Z with a clean install at `11d95cf2` (`evidence/bl-019-validation.txt`): Passed 83, Failed 0, Warnings 1; full Jest twice: 536 suites passed, 0 failed, 38 skipped; 5989 tests passed. Note: 21 links were already broken in the base versions of touched documents and were not fixed (BL-016 deferred); no new broken link |

## Deviations

- **Base (D1, D10)**: the branch keeps its base `0e1694a4`. The four files in which that base was older than `origin/main` were set to `origin/main`'s content in one commit (BL-020), by the human's decision in REQ-004.
- **BL-008**: one more object-first call fixed in a sixth file; two message-less calls in `loki-client.ts` received event names (`loki.query.http_error`, `loki.query.success`).
- **BL-011**: `correlationId` added to three tool-orchestrator events, because no query could otherwise show `toolArgsKeys` for one request; `ApiGatewayClient` now rejects `connect()` on a connection error (it ended the process before).
- **BL-013**: `base-server-yaml.test.ts` no longer rewrites the real `architecture.yaml`.
- **BL-017**: two Sprint 74 suites renamed from `.test.ts` to `.spec.ts`, because `jest.config.js` drops `docker-compose.*\.test\.ts` when Docker is unavailable and they need no Docker.
- **Slip, recorded**: commit `bb7c71d6` contains a `backlog.yaml` that does not parse (an invalid escape in an evidence string) and a commit message that says it parses. Repaired in `a33ea5c4` before any push; the helper now escapes backslashes.
- **Slip, recorded (earlier)**: one temporary file was written to and removed from `/tmp` on the staging host during a read-only check, without confirmation. Checks pipe their input since then.
- **BL-018, S1**: the plan had the LLM run the `--all` deploy. Local `gcloud` needed an interactive sign-in, two terminals opened for it timed out, and the human then signed in and ran the deploy (REQ-005). The LLM verified the result and ran no second `--all` deploy.
- **BL-018, S3**: the single-service deploy was run twice, because the first attempt failed before changing any container. The fix (`0560b2da`) was made during validation. It is in `brat`, not in service code; the images built at 18:59Z are those of the code before the fix and are unaffected by it.
- **Slip, recorded (BL-004)**: the single-service test asserted the wrong network name although its fixture had the staging form, so the test confirmed the defect that staging then showed.

## Status of the Sprint 71–73 Follow-ups

| Source | Item | Status after this sprint |
|--------|------|--------------------------|
| S71 F3, S72 F2 | Bits never exit after `close()` | Fixed (BL-003) and confirmed on staging (S2). The full deploy's stop phase is still to be measured on the next `--all` deploy |
| S72 F1 | Single-service deploy fails on remote contexts | Fixed (BL-004 and `0560b2da`) and confirmed on staging (S3) |
| S71 F9 | bitbrat-dev MCP server does not connect | Fixed (BL-005), confirmed with a stdio client on staging (S8). The human's `.mcp.json` entry still has to be changed (D6) |
| Staging notes | `--dry-run` not side-effect-free | Fixed and confirmed on staging (BL-006, S4) |
| S72 F3 | Fake document store keeps key order | Fixed (BL-007) |
| S72 F5 | Pino-style logger calls | Fixed (BL-008) and confirmed on staging (S6). Four object-only calls in `tool-gateway.ts` remain for a human decision |
| S71 F6 | llm-bot registry lookup never matches | Removed (BL-009) and confirmed on staging (S7) |
| S73 F4, S71 F5, S72 F6 | Weak argument evidence on the namespace path; no maintained check | Fixed (BL-010, BL-011) and confirmed on staging (S5) |
| S73 F2, S71 F2 | No alarm on tool counts | Warn-only warnings (BL-012) |
| S70 F6 | Agent-dev tests write into the repository | Fixed (BL-013) |
| S73 F1 | Unreachable `POST /mcp` route | Open (BL-014 deferred) |
| S72 F9 | Stale `tool-gateway` dependencies in the local compose file | Open (BL-015 deferred) |
| S71 F8 | NATS declarations; allow-listed broken links | Open (BL-016 deferred) |
| Plan §3.3 | Namespace hierarchy, reconnect loop, secure files in worktrees, `router.dlq.v1`, `importedAt`, registration deprecation phase 3, context discovery fallback, stale registry record, backup table | Open, not selected |

## Backlog Reconciliation

- 20 items: 17 done (BL-019 with the handoff push), 3 deferred (human decision D9, REQ-003). None blocked.
- Every done item names its evidence and commit in `backlog.yaml`; every transition carries a time from `date -u` and a turn id.
- BL-018 was blocked twice, both times waiting for the human (confirmation of the staging steps; the `gcloud` sign-in), and was unblocked by REQ-004 and REQ-005.
- Staging writes by the LLM were limited to the steps of D11: one dry run, stop and start of three Bits, the utility redeploy (two attempts), two chat messages. No overlay, flag, migration or database row was changed.
- No PR, tag, release or version bump was made by the LLM. The branch is pushed once at handoff; the human opens the PR.
