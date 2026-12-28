# Verification Report – sprint-384-kmvcr4

**Goal**: fix the registration of compositions, and fix other bugs that recent sprints found and deferred.
**Result**: all 15 approved items are `done`. `open-stream-pop`, a composition the human asked to have fixed (REQ-010), now runs up to OBS but is not finished: see Partial.

## Validation

| Check | Result | Evidence |
|---|---|---|
| `validate_deliverable.sh` (full) | pass: 7 passed, 0 failed | run on 2026-12-24 on df588c88, the last code commit |
| Full Jest | pass: 598 suites, 7193 tests; 38 suites and 315 tests skipped, 42 todo | same run |
| ESLint | 4 accepted baseline errors, 0 new | same run |
| Build, `brat config validate` | pass | same run |
| New tests on the base sources | fail, as intended (counts per item in `request-log.md`) | REQ-008, REQ-009 |

Staging replaces the AGENTS.md 2.6 local runtime checks, by standing human direction.

## Backlog reconciliation

| Item | Status | Verified by |
|---|---|---|
| BL-001 composition registration | done | tests on a real PostgreSQL 15; staging register, list, get, call, delete without SQL or a restart. Reopened and fixed on 2026-12-24: listed tool names now run, and a new version takes effect at once |
| BL-022, BL-023 caller identity, image-gen | done | tests with a real MCP client; staging log shows the real user and correlation ID |
| BL-024, BL-025, BL-026 progress tool in utility | done | tests; registry row in `chat/progress` |
| BL-027 progress on staging | done | update at 4.6 s, answer at 14.9 s, same connection; request final only with the answer |
| BL-002 unassigned tools refused | done | staging: 403 for two OBS tools, refusal over MCP, `!crash` ran |
| BL-003, BL-005, BL-006, BL-008 deploy tool | done | tests; seven staging deploys, with ports kept and one unset variable reported |
| BL-004 namespace change reaches clients | done | tests; staging: mapping `open-stream-pop` took llm-bot from 28 to 29 `automation/stream` tools 5 s after the event, without a restart |
| BL-007 caller's notes | done | staging image prompt contained the test user's own note |
| BL-009 oauth test | done | 40 repeats, 20 beside the full suite; cause unknown, no code change |

BL-012 is `deferred` by the human (REQ-005). The other P3 items stay `todo`, out of scope, for a later sprint: BL-010, BL-011, BL-013 to BL-021.

## Partial

- **`open-stream-pop` (REQ-010)**: mapped, and its tools are found. OBS was not connected, so it was not seen to work, and it will still fail with OBS connected: its second step reads `sceneItemId` from JSON, but `obs-get-scene-item-id` answers with a sentence. It needs fixed scene item IDs; those of `booya` and `bro` can only be read while OBS runs.
- **BL-002**: `!quack` passed the access check and reached obs-mcp, but OBS was not connected, so the media action was not seen to run.
- **BL-003**: no container failed during these deploys, so failure reporting is proven by tests only.

## Deviations

- Four tool-orchestrator deploys instead of one: BL-007 depends on BL-001, BL-004 needed a namespace change, and BL-001 was reopened.
- The composition call for BL-001 used a temporary copy of `image.generate_with_notes`, because the BL-002 rule refuses new names.
- BL-007 also fills `sessionId` and `timestamp`, which the composition guide already promised but the runner never supplied.

- **No rebase at completion**: main gained 4 commits after the handoff (sprint 383's planning documents only). A trial merge has no conflicts, and no code changed on either side since the validation run, so the human chose a normal push over the rebase in AGENTS.md 2.8 (REQ-011).

## Open at completion

- `open-stream-pop` still cannot show a pop (see Partial). The human completed the sprint with this reported; it is recorded as FOLLOW-005 in `retro.md`.

## Left on staging

- Backup tables `compositions_backup_s384` and `platform_tool_registry_backup_s384`; image tags `pre-s384` for four services.
- One state row with an empty value, `user.fact.s384:notes-check.notes`; two generated images, whose links expire after 48 hours.
- The counter `star_citizen_crashes_this_patch` is one higher, from the `!crash` test.
- `open-stream-pop` versions 1 (as llm-bot wrote it, 2026-12-23) and 2 (registry IDs).
