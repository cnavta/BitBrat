# Verification Report – sprint-381-td8yje (Tool Namespace Rework)

Branch `feature/sprint-381-td8yje-sprint-tool-namespace-rework`, base `b146af01`. Staging is the only runtime target (plan P-6). All staging writes were approved by the human (REQ-006, REQ-007).

## Result

All 18 delivery items (BL-001 to BL-018) are done with evidence; BL-019 is this closeout. Sprint completed (normal) on 2026-12-20 at the human's "Sprint complete" (Request 10). The final `validate_deliverable.sh` result is recorded in `publication.yaml` and `request-log.md` (Request 7, closeout).

On staging after the rollout:
- 289 registry rows; 0 in `unassigned/`, 0 drift from architecture.yaml, 0 manual; 57 namespace rows, none unlisted.
- llm-bot connects to `chat/creative,chat/story,chat/bidding,chat/counters,chat/memory`: 22 tools, no `bit.*`.
- `tool-args-check.js --verify-logs` PASS; bid chat calls `bid.list`; image chat calls `image.generate_with_notes` and gets an image URL; `!ping`, `!crash`, `!bid` execute.

## Completed

| Item | Status | Acceptance evidence |
|---|---|---|
| BL-001 baseline + golden fixture | done | `evidence/bl-001-baseline.md`, `src/common/tool-namespaces/__tests__/fixtures/staging-registry-2026-12-19.tsv` |
| BL-002 validate_deliverable.sh | done | `validate_deliverable.sh`; request-log Request 5 |
| BL-003 toolNamespaces contract + config validate | done | `src/common/tool-namespaces/contract.ts` and tests |
| BL-004 pure resolver | done | `src/common/tool-namespaces/resolver.ts` and tests |
| BL-005 toolNamespaces in architecture.yaml + golden test | done | `architecture.yaml`, `golden.test.ts` |
| BL-006 advertised names independent of namespaces | done | advertisement-builder, tool-registry collision check, tests |
| BL-007 writers through the resolver + namespace sync | done | `load.ts`, `namespace-sync.ts` and tests |
| BL-008 namespace table rebuilt from architecture.yaml | done | jest 154 suites; no production reader of the table |
| BL-009/010/011 renames (35 tools) | done | per-item jest/eslint runs (request-log Request 5) |
| BL-012 texts, docs, tool-namespaces guide | done | `evidence/bl-012-old-names.sh --strict` exit 0 |
| BL-013 migration 037 | done | `evidence/bl-013-migration-check.out.txt` (ALL CHECKS PASSED) |
| BL-014 llm-bot chat profile | done | `brat config validate`; `evidence/bl-014-staging-llm-bot.diff` |
| BL-015 expected vs actual in the admin-ui inspector | done | admin-ui jest 381 tests; web 240 tests |
| BL-016 staging rollout | done | `evidence/bl-016-rollout.md`, drift report, migration output |
| BL-017 image.generate_with_notes replaces grockle | done | `evidence/bl-017-composition.md` (image URL via `/mcp/chat/creative` and via chat) |
| BL-018 staging acceptance | done | `evidence/bl-018-staging-acceptance.md` |
| BL-019 closeout | in progress | this report, `retro.md`, `key-learnings.md`, `publication.yaml` |

No item is `blocked`, `deferred` or `cancelled`.

## Partial

None of the backlog acceptance criteria is partial. Known gaps outside the backlog are listed under Deferred.

## Deferred (found during the sprint, not in scope, not fixed)

| Gap | Effect | Evidence |
|---|---|---|
| `composition.register` cannot store on Postgres (registry record lacks the top-level `metadata`/`spec` the store requires) | New compositions can only be added by SQL insert + tool-orchestrator restart | `evidence/bl-017-composition.md` finding 1 |
| A namespace-sync rewrite publishes no tool event | Connected clients (llm-bot) keep a stale tool list until restarted | `evidence/bl-016-rollout.md`, `bl-018-staging-acceptance.md` |
| In `apply` mode, discovery also syncs rediscovered rows on a second path | Duplicate writes and log noise (harmless) | `evidence/bl-016-rollout.md` |
| `ToolRegistry.importFromBit` mis-reads dotted names (`mcp:image.generate` → `generate`) | No production caller today | request-log Request 5, BL-012 |
| 5 OBS reflexes name `mcp_obs-*` tools with no registry rows | `!biff`, `!powned`, `!fail`, `!quack`, `!wat` still fail | `evidence/bl-018-staging-acceptance.md` |
| `image.generate_with_notes` reads a hard-coded notes key (`user.fact.slack:UB1993GLB.notes`), inherited from grockle | Notes are one test user's, not the caller's | `examples/compositions/image-generate-with-notes.yaml` |
| `conditional` composition strategy still throws "not yet implemented" | Only reached when no composition runner is set (never in tool-orchestrator now) | `modules/gateway/tool-gateway.ts` |

## Deviations from the Execution Plan

1. **Composition execution fixed in this sprint (REQ-007).** Not planned: tool-orchestrator ran compositions without their steps (since Sprint 60). The human chose "fix now". New `modules/gateway/composition-runner.ts` (commit `7368b444`), deployed to staging.
2. **Composition registered by SQL, not `composition.register`** (BL-017 acceptance wording) because of the Deferred register bug; the definition was later updated by SQL again (backup `compositions_backup_s381_gwn_v1`).
3. **Composition spec corrected.** The notes pointer inherited from grockle never matched `state.get` output; fixed in the example YAML and on staging.
4. **Staging reflex data changed (REQ-007).** `!crash` and `!bid` now name `mcp:counter.increment` / `mcp:bid.submit` (backup `reflexes_backup_s381`). Not planned; a pre-existing failure.
5. **Restarts beyond the plan:** tool-orchestrator (`docker restart`, to load the inserted composition) and llm-bot (`docker restart`, stale tool list).
6. **Earlier deviations** recorded per item in `request-log.md`: one-off backfill scripts deleted rather than ported (BL-007); path allowlist and 35-not-38 old names (BL-012); grockle retired by BL-017, not migration 037 (BL-013).
7. **Test side effects on staging:** counter `star_citizen_crashes_this_patch` 0 → 1, a test bid of 5 in session `current`, and the generated test images. Left in place.

## Correction (REQ-008): admin-ui Was Down After the Rollout

The Result above omitted that admin-ui did not start after this sprint's `--all` deploy (2026-12-19 15:31Z): its staging overlay and session secret existed only in the Sprint 75 worktree. "20 succeeded" counted deployments, not running containers. Fixed on 2026-12-20 (request-log Request 8): overlay and secret lines copied into the deploying checkouts, `ADMIN_UI_HOST_PORT: 3028` pinned to match `ADMIN_UI_PUBLIC_URL`; admin-ui and oauth-flow redeployed and healthy. Operator login not exercised end to end.

## Staging Backups Kept

`platform_tool_registry_backup_s381_pre` (289), `platform_tool_namespaces_backup_s381_pre` (32), `platform_tool_registry_backup_037` (29), `compositions_backup_s381_grockle`, `platform_tool_registry_backup_s381_grockle`, `compositions_backup_s381_gwn_v1` (1), `reflexes_backup_s381` (7).
