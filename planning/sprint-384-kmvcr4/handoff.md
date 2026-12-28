# Handoff – sprint-384-kmvcr4 (Composition Registration & Deferred Bug Fixes)

> **Superseded.** This is the planning-stage handoff of 2026-12-22, kept as a record. The sprint is complete; see `verification-report.md` and `retro.md`.

**Date**: 2026-12-22
**For**: the agent taking over this sprint.
**State**: `planning`. Sprint started, backlog written (21 items, all `todo`, `approval: pending`). No execution plan, no approved scope, no code changes.

**Your first action**: get the human's answers to the open decisions in §4, then write `execution-plan.md` and obtain approval. Coding is forbidden until the plan is approved (AGENTS.md §2.4).

## 1. Where Things Are

| Thing | Value |
|---|---|
| Worktree (work only here, S3a) | `.worktrees/sprint-384-kmvcr4/` |
| Branch | `feature/sprint-384-kmvcr4-composition-registration-defer` |
| Base | `origin/main` @ `69195c6b202f4b841e1cbf7a5f03de80845850fb` (Release 0.57.0) |
| Planning directory | `planning/sprint-384-kmvcr4/` (`sprint-manifest.yaml`, `backlog.yaml`, `request-log.md`, this file) |
| Commits so far | `0f465595` (sprint start + backlog), plus the commit that adds this file. Nothing pushed. |
| Goal | Fix the registration of compositions, and fix other bugs discovered in recent sprints but deferred. |
| Owner | castiron-cnavta |
| Other active sprints | sprint-380-b9gt37 (planning; changes `architecture.yaml`), sprint-383-04iv4m (planning; no changes). Capacity is 3 of 3. |
| Setup still needed | `npm ci && npm run build` in the worktree (no post-worktree-create hook ran). |

## 2. What Has Been Done

| Request | Outcome |
|---|---|
| REQ-001 | Sprint started (worktree, branch, manifest, index entry). |
| REQ-002 | Scanned the closing artifacts of the five most recently completed sprints (382, 381, 75, 74, 73) for bugs found but not fixed. Added BL-001 to BL-021 through `backlog-write`. |
| REQ-003 | This handoff document. |

`request-log.md` (REQ-002) lists what was left out and why: bugs already fixed (5 OBS reflexes, unreachable `POST /mcp` route, grockle health record, `.mcp.json` launcher) and non-bugs (HTTPS for staging OAuth, Discord sign-in, one source for staging overlays, measurements).

## 3. Backlog Summary

Read the full items with `backlog-read` (`operation: list` or `show`); each item's `notes` names its source follow-up and evidence.

| ID | Pri | Bug | Source | Confirmed in code at base? |
|---|---|---|---|---|
| BL-001 | P0 | `composition.register` cannot store on Postgres | 381 FOLLOW-001 | Yes |
| BL-002 | P1 | Tools outside the caller's namespaces are executable by registry ID | 382 FOLLOW-001 | Not re-checked (382 not merged) |
| BL-003 | P1 | `brat bit deploy` reports success when a container exits after start | 381 FOLLOW-007 | Not re-checked |
| BL-004 | P1 | Namespace sync publishes no tool event | 381 FOLLOW-002 | Yes (no publish in `namespace-sync.ts`) |
| BL-005 | P1 | Context deploys use the wrong secure directory | 74 FOLLOW-003 | Yes (`orchestrator.ts` 583, 659, 791) |
| BL-006 | P1 | agent-dev provisioning overwrites repo `.env.brat` | 74 FOLLOW-004 | Yes (`context/create.ts:544`) |
| BL-007 | P2 | `image.generate_with_notes` reads a hard-coded user's notes (depends on BL-001) | 381 FOLLOW-005 | Not re-checked |
| BL-008 | P2 | admin-ui host port moves on `--all` deploys | 75 FOLLOW-001 | Not re-checked |
| BL-009 | P2 | Intermittent failure in `src/services/oauth/routes.test.ts` | 75 FOLLOW-003 | Not reproduced |
| BL-010 | P3 | Duplicate per-row namespace sync in apply mode | 381 FOLLOW-003 | Not re-checked |
| BL-011 | P3 | `ToolRegistry.importFromBit` mis-reads dotted names | 381 FOLLOW-006 | Yes (function still exists) |
| BL-012 | P3 | `conditional` composition strategy throws | 381 Deferred | Yes (`tool-gateway.ts:1345`) |
| BL-013 | P3 | admin-ui `bit.*` rows missing from the registry | 75 FOLLOW-004 | Not re-checked (staging data) |
| BL-014 | P3 | Token chat shows as `api-gateway:anonymous` | 74 FOLLOW-009 | Not re-checked |
| BL-015 | P3 | context-pack unhealthy on staging | 74 FOLLOW-012 | Not re-checked |
| BL-016 | P3 | `tool-args-check.js --verify-logs` fails on staging | 75 FOLLOW-007 | Not re-checked |
| BL-017 | P3 | Logger masks non-secret fields by key name | 75 FOLLOW-005 | Yes (`logging.ts:11`) |
| BL-018 | P3 | Dry-run wording; hook names the wrong registry | 74 FOLLOW-005, 382 FOLLOW-003 | Not re-checked |
| BL-019 | P3 | Stale tool-gateway deps in `docker-compose.local.yaml` | 74 BL-015 | Yes (lines 260, 341) |
| BL-020 | P3 | Test cleanups (Jest Docker pattern, `context-adapter.test.ts` hang, object-only logger calls) | 74 FOLLOW-006/007/008 | Logger calls may already be fixed; verify first |
| BL-021 | P3 | NATS declarations; pre-existing broken doc links | 74 BL-016, 75 FOLLOW-006 | Not re-checked |

### BL-001 in detail (the sprint's primary goal)

- `CompositionRegistry.register` (`src/common/composition/registry.ts`, `store.put` at line 293) passes a record shaped `{id, name, version, contentHash, definition, compiled, …}`.
- `PostgresCompositionStore.put` (`src/common/composition/postgres-composition-store.ts`, about line 89) requires top-level `metadata` and `spec` and throws `Invalid composition data: missing required fields (name, version, contentHash, metadata, spec)`. Every register call fails.
- The only stored composition on staging, `image.generate_with_notes:1`, was inserted by SQL in the hand-written shape where `definition` holds the raw definition (`apiVersion, kind, metadata, spec`). Any fix must keep that row loadable.
- Related shared-code facts: the `compositions` table has no `compiled` column; since Sprint 75 (D-25) `CompositionRegistry.get()` compiles the stored `definition` when no compiled form exists. Since 381 (`7368b444`) `modules/gateway/composition-runner.ts` executes the compiled spec; `registerComposition` in `tool-registry.ts` carries the `'manual'` namespace marker on re-registration.
- Evidence: `planning/sprint-381-td8yje/evidence/bl-017-composition.md` (finding 1). Lesson to apply: 381 LEARN-002, prove a composition by calling it through `/mcp/<namespace>` and use real tool reply shapes in tests.

## 4. Open Decisions for the Human

| # | Question | Recommendation given |
|---|---|---|
| 1 | Which items are in scope? | P0–P2 (BL-001 to BL-009); P3 as stretch. No answer yet. |
| 2 | BL-002: which callers (reflex REST path, MCP token, compositions) may execute which namespaces, and how is `unassigned/*` treated? | None given; needs the human's rule before design. |
| 3 | BL-012: remove or implement the `conditional` strategy? | Remove. |
| 4 | BL-007: rule for deriving the notes key from the caller's identity. | None given. |
| 5 | Sprint 382 is complete but **not merged to main**; this sprint's base lacks its changes (obs-mcp health check, prebuilt-image pull in `brat bit deploy`). Merge 382 first and rebase, or add `dependsOn`? | Not yet raised as a formal question; raise it with the plan. BL-003 and BL-018 touch the same deploy code as 382's BL-007. |
| 6 | Add `agent.sendProgressUpdate` (registry row missing since Sprint 68; orchestrator handler is a stub)? | Offered; outside the five sprints scanned. No answer yet. |

## 5. Next Steps (in order)

1. Get answers to §4 (at least 1, 2 and 5).
2. Write `execution-plan.md` from `documentation/reference/execution-plan-template.md`. Required content includes the Concurrent Sprints section: name sprint-380-b9gt37 and the shared hot file `architecture.yaml` if this sprint changes it (`update-sprint-status` refuses `in-progress` otherwise), and state whether protocol files change.
3. Record `touches` in `sprint-manifest.yaml`.
4. Revise the backlog through `backlog-write` (approve in-scope items; defer the rest only on the human's direction).
5. Write `validate_deliverable.sh` (`documentation/reference/validate-deliverable-example.sh`).
6. After approval is logged: `update-sprint-status` to `in-progress`, then implement in backlog order, moving each item's status before and after work.

## 6. Environment and Tooling Notes

| Topic | Note |
|---|---|
| sprint-mcp | The `start-sprint` MCP call failed with "Main branch does not exist": the server process runs outside the repository and its git check uses the process directory. Workaround used: run the tool function with `node` from the main checkout with `SPRINT_ROOT` set (see `request-log.md`). `backlog-write` and `check-sprint-status` worked over MCP; pass `sprintId` and `cwd`. Other tools that run git may fail the same way. |
| bitbrat-dev MCP | Failed to connect in the originating session ("Connection closed"). `message.send`, `fleet.*`, `tools.*` are unavailable until it is restarted. |
| Runtime target | Staging (`ssh root@staging.bitbrat.lan`), not agent-dev, per the human's standing direction. Confirm with the human before any staging write. Check the gcloud token (exit code only, discard all output) before asking for a deploy confirmation. Wrap ssh calls in `timeout`. Do not use SSH multiplexing during deploys. |
| Chat checks | llm-bot checks need `@BitBrat` in the text; exact-match reflex commands (`!quack`) must be sent bare. |
| After a staging deploy | Check `docker ps -a` for exited containers and the deploy log for "variable is not set" (381 LEARN-005). Git-ignored `env/staging/` overlays and `.secure.staging/.env` differ between worktrees; compare with `cmp` only, never print contents. |
| PRs and pushes | The human opens PRs. Push the verified branch once at handoff; never open a PR. |
| Versions and changelog | Do not change versions or `CHANGELOG.md`; add `changelog.d/sprint-384-kmvcr4.md`. |
| Main checkout | Has uncommitted human changes (`AGENTS.md`, `architecture.yaml`); do not touch them. The worktree has the committed `AGENTS.md`. |
| Sprint index | Validation reports 28 errors (pre-existing); `regenerate-sprint-index` is the fix if it matters. |

## 7. Source Documents

| Sprint | Read |
|---|---|
| 382 | `.worktrees/sprint-382-p20ryw/planning/sprint-382-p20ryw/{verification-report,retro,key-learnings}.md` (read-only, S3b) |
| 381 | `planning/sprint-381-td8yje/{verification-report,retro,key-learnings}.md`, `evidence/bl-017-composition.md`, `evidence/bl-016-rollout.md`, `evidence/bl-018-staging-acceptance.md` |
| 75 | `planning/sprint-75-nblegy/{verification-report,retro}.md` |
| 74 | `planning/sprint-74-825vr9/{verification-report,retro}.md` |
| 73 | `planning/sprint-73-e6sq95/{verification-report,retro}.md` |
| 380 | `.worktrees/sprint-380-b9gt37/planning/sprint-380-b9gt37/sprint-381-handoff.md` (how 381 changed namespaces and compositions) |
