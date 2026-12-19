# Execution Plan – sprint-381-td8yje

Rev. 1, **approved by the human 2026-12-19 (Request 5)**, including decisions P-1 – P-7.
Architecture: `planning/sprint-381-td8yje/technical-architecture.md` (rev. 4, "TA"). Backlog: `planning/sprint-381-td8yje/backlog.yaml`.
Role: LLM as Lead Implementor; the human approves scope, staging writes, completion and the PR.

## 1. Objective

Replace the proof-of-concept tool namespaces with the design in TA rev. 4:
- **Purpose-targeted views.** Namespaces become views of the registry: each functional tool is in exactly one capability namespace and in any number of purpose views. The `bit.*` control plane is confined to `fleet/<service>`.
- **One source of truth.** Assignments and namespace metadata live in `architecture.yaml` (`toolNamespaces`).
- **Membership-independent names.** Advertised tool names stop depending on namespaces.
- **Renames.** 38 functional tools get short `<noun>.<verb>` names.
- **Staging outcome.** llm-bot on staging is served 22 purpose-selected tools (about 2,560 tokens) instead of 38 tools (about 3,020 tokens, 22 of them `bit.*`).

## 2. Scope

### In scope

| Area | What |
|---|---|
| Config | `toolNamespaces` schema and validation in `brat config validate`; the section itself in `architecture.yaml` (TA §3, §4, §5.2) |
| Resolver | One pure module that maps (origin service, canonical name, source) to namespaces and an optional advertised-name override (TA §2, §5.2) |
| Registry | Every writer of `namespaces` uses the resolver; Sprint 67 heuristic removed; sync of existing rows (`off`/`report`/`apply`, decision P-1); `platform_tool_namespaces` rebuilt from YAML with counts computed on read |
| Advertisement | New name rule (TA §5.1): `bit.*` → `<origin service>.<canonicalName>`, others → canonicalName or override; collisions refused |
| Renames | 35 tools in 9 services renamed in source; callers, tests and text updated (TA §4.1, §5.3) |
| Data | Migration 037 retires the 38 old-name rows; the `grockle` composition replaced by `image.generate_with_notes` on staging |
| Consumers | llm-bot profile `chat/creative,chat/story,chat/bidding,chat/counters,chat/memory` (TA §5.4) |
| admin-ui | Inspector shows the namespaces expected from YAML next to the actual ones (Q3, P2) |
| Docs | New guide `documentation/guides/tool-namespaces.md`; tool-workbench guide, references and `CLAUDE.md` updated |

### Out of scope

| Item | Why / where |
|---|---|
| Collapsing `bit.*` into parameterized `fleet.*` tools | TA §7 follow-up |
| Schedule schema trim and the `chat/reminders` view | TA §7 follow-up (Q5) |
| Merging `tool.invocations` into `tool.metrics` | TA §7 follow-up (Q6) |
| RBAC on admin, moderation and fleet tools | TA §7 follow-up |
| obs-mcp reactivation and the 5 OBS reflexes | Known issue (Q8); `automation/stream` is only reserved |
| Sprint 380's manual-edit flow (`namespaceAssignment` marker, apply route) | Sprint 380. This sprint only honours the marker if a row carries it (§4 P-3) |
| Per-service env isolation on Docker deploys (every overlay pools into `.env.brat`) | Deploy tooling; noted, not fixed |

## 3. Milestones and Order

Items are worked in backlog order; WIP limit 1. Each milestone ends in a commit (§2.5.1).

| # | Milestone | Items | Exit check |
|---|---|---|---|
| M0 | Baseline and validation script | BL-001, BL-002 | Build, lint, Jest and config validate recorded on base `b146af01`; staging read-only snapshot and golden fixture exported; `validate_deliverable.sh --quick` runs |
| M1 | Contract: schema, resolver, YAML | BL-003, BL-004, BL-005 | `brat config validate` passes with the section; golden test: every staging tool (after renames) resolves to its TA §4 namespaces |
| M2 | Registry and advertisement mechanics | BL-006, BL-007, BL-008 | Unit and module tests green; no reference to `assignNamespaces` remains; names on every endpoint are membership-independent |
| M3 | Renames and text | BL-009 – BL-012 | No old name left in `src/`, `tools/`, `documentation/`, `CLAUDE.md` (scripted grep, allowlist for history notes); full Jest green |
| M4 | Data migration and consumers | BL-013, BL-014, BL-015 | Migration 037 passes dry-run, apply and re-run on a local Postgres fixture; profiles updated; admin-ui shows expected vs actual |
| M5 | Staging rollout and acceptance | BL-016, BL-017, BL-018 | One human approval for all staging writes; acceptance checks in BL-018 pass with evidence |
| M6 | Closeout | BL-019 | Verification report, retro, key learnings; branch pushed once; the human opens the PR |

## 4. Decisions Requested With Approval

| # | Decision | Proposal | Why |
|---|---|---|---|
| P-1 | How "YAML seeds" (Q3) is applied to existing rows | New env `TOOL_NAMESPACE_SYNC` = `off` / `report` / `apply`, code default `report`. On startup and on each discovery, tool-orchestrator compares each row's namespaces with the resolver's. `report` logs `tool_registry.namespace_drift`; `apply` rewrites rows that do not carry the manual-edit marker. Staging runs `apply`. | Makes rollout reversible and observable; a code default that writes nothing on its own |
| P-2 | How the 38 old-name rows are retired | Migration 037 with an explicit ID list, applied **after** the deploy. Deletes an old row only when its replacement row exists; backup table first; dry-run mode; idempotent (as 036). | Discovery never deletes rows (lifecycle keeps them), so a stale `mcp:get_state` would otherwise stay advertised and fail when called |
| P-3 | Order relative to sprint 380 | This sprint merges first (380 has no code yet). 380 rebases on the new name rule (no renames on membership edit) and the resolver. The sync in P-1 already skips rows with 380's `namespaceAssignment` marker. Migration number 037 is claimed here; 380 takes the next one. | Both touch `tool-registry.ts`, `advertisement-builder.ts`, `src/types/tool-workbench.ts` |
| P-4 | Unmapped tools | Registered in `unassigned/<origin service>` (served by no profile) with `tool_registry.namespace_unassigned` at warn, rather than refused | Fail closed (TA P7) without losing discovery data |
| P-5 | Advertised-name collision | Refuse the colliding row (error log `tool_registry.name_collision`, row not written). Existing rows win. | Keeps names unique without qualifiers (TA §5.1) |
| P-6 | Runtime target | Staging only (as since Sprint 72). Agent-dev is not used. Local runtime steps of AGENTS.md §2.6 are replaced by the staging checks in BL-018. | Standing human direction |
| P-7 | Staging writes | Listed together in BL-016 and BL-017 for **one** approval: copy `.secure.staging` into the worktree, edit `env/staging/llm-bot.yaml` and `env/staging/tool-orchestrator.yaml` (main checkout and worktree), deploy `--all --loki --context staging`, migration 037 dry-run then apply, register `image.generate_with_notes`, retire `grockle`. `gcloud auth print-access-token` is checked before asking. | Staging is shared; no write without confirmation |

## 5. Deliverables

| Deliverable | Path |
|---|---|
| Schema and validator | `tools/brat/src/config/schema.ts`, validator tests |
| Namespace section | `architecture.yaml` → `toolNamespaces` |
| Resolver + golden fixture | `src/common/tool-namespaces/resolver.ts`, `__tests__/`, fixture exported from staging (ids, canonical names, origin servers only) |
| Registry, sync, namespace table | `src/apps/tool-orchestrator-service/modules/registry/*`, `own-tool-rows.ts`, `import/*`, `tool-orchestrator-service.ts` adapter |
| Name rule | `modules/advertisement/advertisement-builder.ts`, `explain.ts`, `src/types/tool-workbench.ts`, `web/admin-ui/src/modules/tools/why-absent.tsx` |
| Renames | 9 services (TA §4.1) + tests; admin-ui and dev MCP callers of `tool.explain` |
| Migration | `migrations/037-retire-renamed-tools.sql` + local check script in `evidence/` |
| Profiles | `env/local/llm-bot.yaml` (comment and example); staging overlays (untracked, human-owned) |
| admin-ui | Expected-vs-actual namespaces in the tool inspector |
| Docs | `documentation/guides/tool-namespaces.md` (new), `tool-workbench.md`, `external-mcp-import.md`, references, `CLAUDE.md` |
| Sprint artifacts | `validate_deliverable.sh`, `evidence/`, `verification-report.md`, `retro.md`, `key-learnings.md` |

## 6. Acceptance Criteria

1. `brat config validate` passes. It fails with a specific message for:
   - a tool matched by two capabilities;
   - a view entry for a tool that has no capability;
   - `bit.*` listed in a capability or view;
   - an invalid path;
   - an unknown service.
2. The resolver golden test maps all 289 staging tools (fixture, after renames) to exactly the namespaces in TA §4. Zero land in `unassigned/`.
3. No registry writer assigns namespaces other than through the resolver. `assignNamespaces` is deleted.
4. Advertised names:
   - `bit.*` tools are always `<origin service>.<canonicalName>`.
   - Every other tool is advertised as its canonical name or its override.
   - The same tool has the same name on root and on every namespace endpoint.
   - A colliding functional row is refused.
5. `platform_tool_namespaces` holds exactly the YAML namespaces (with their parents and `fleet/<service>`), with description, audience and kind. Tool counts are computed when read.
6. None of the 38 old names remain in code, tests, docs or `CLAUDE.md`, apart from allowlisted history notes and migration 037.
7. Migration 037:
   - **Dry run:** lists the rows it would change and changes nothing.
   - **Apply:** removes only the old rows whose replacement exists.
   - **Re-run:** changes nothing.
   - **Guard:** fails if a replacement is missing.
8. Staging (BL-018):
   - zero drift and zero `unassigned/` rows;
   - the 38 old IDs are absent;
   - each namespace endpoint lists the expected names;
   - llm-bot connects to 5 namespaces with 22 tools and 0 `bit.*`;
   - `tool-args-check.js --verify-logs` exits 0;
   - a chat request uses a renamed tool, and `image.generate_with_notes` works;
   - reflexes `!crash` and `!bid` still run.
9. `validate_deliverable.sh` passes: build, lint (accepted baseline only), config validate, full Jest, web build, tests and lint.

## 7. Testing and Validation Strategy

| Level | What | Where |
|---|---|---|
| Unit | Schema/validator cases; resolver (globs, views, `bit.*`, external override, composition, unassigned); name rule; sync decisions (off/report/apply, marker skip); namespace-table rebuild | Jest, beside code |
| Golden | Staging tool list (exported read-only in BL-001, after-rename names applied by a mapping table in the test) resolved against the real `architecture.yaml` | `src/common/tool-namespaces/__tests__/` |
| Module | Registry writers with the in-memory store; advertisement plans on root and namespace scope; `tool.explain`; admin-ui explanation route | existing suites, updated |
| Migration | Throwaway local Postgres container with fixture rows: dry-run, apply, re-run, missing-replacement guard | `evidence/bl-013-migration-check.sh` |
| Web | admin-ui inspector and why-absent | `npm run test:web`, `build:web`, `lint:web` |
| Runtime | Staging only (P-6): deploy, migration, live checks | BL-016 – BL-018, evidence files |

Full `npx jest` is the regression reference from BL-001. Lint keeps the accepted baseline of existing errors as recorded in BL-001.

## 8. Deployment Approach

- **Target and command.** Staging (`executionContexts.staging` in `architecture.yaml`), deployed with `npm run brat -- bit deploy --all --loki --context staging`. It runs in the background with a stall alarm and without SSH multiplexing.
- **Order:**
  1. Deploy with `TOOL_NAMESPACE_SYNC=report` and llm-bot's new profile in the same deploy. Check the drift log: it should name exactly the expected rewrites.
  2. Switch to `apply` (tool-orchestrator restart only) and verify zero drift.
  3. Run migration 037 as a dry run, then apply it.
  4. Swap the composition.
- **Accepted degradation window:** between steps 1 and 2 (minutes), llm-bot sees only rows registered by the new code. Chat on staging is degraded during that window, which is accepted for the shared test environment.
- **Rollback:**
  - Set `TOOL_NAMESPACE_SYNC=off` and restore registry rows from the migration's backup table.
  - Restore the old llm-bot overlay value.
  - Redeploy the base commit.
  - Restoring the old names means redeploying the old code. The old rows come back from the backup table or from rediscovery.

## 9. Completion Handoff and PR Policy

- **Push:** the branch is pushed once, after validation and verification (§2.8). Intermediate commits are not pushed.
- **PR desired:** yes.
- **PR owner and timing:** the human opens the PR after reviewing the pushed branch. The LLM does not create or modify PRs.

## 10. Dependencies

| Dependency | Needed for |
|---|---|
| Staging host and Postgres reachable; `gcloud` token valid | BL-001 snapshot, BL-016 – BL-018 |
| `.secure.staging/` in the main checkout (copied, never read) | Deploy from the worktree |
| `env/staging/` overlays in the main checkout | P-7 edits |
| Local Docker | Migration check (BL-013) |
| Sprint 380 | Coordination only (P-3); no code dependency |

## 11. Release Decision

- Release guidance defined: no. Version bump and release are the human's call after merge (`npm run release`), outside this sprint.

## 12. Risks

| Risk | Mitigation |
|---|---|
| Renames break a caller that names tools by string (reflex, composition, schedule payload, prompt text) | BL-001 inventories stored references on staging (reflexes, compositions, schedules, routing rules); BL-012's scripted grep; BL-018 runs the reflexes and the composition |
| `apply` sync rewrites rows wrongly | `report` first (P-1); golden test (BL-005); backup in migration 037 covers the retire step only, so BL-016 also takes a full `platform_tool_registry` backup table before `apply` |
| Name collision at deploy (two rows want one name) | Golden test checks uniqueness; P-5 refusal is logged; BL-018 checks the error log |
| Sprint 380 conflicts | P-3; touch-points listed in TA §6 |
| Staging deploy instability (SSH, gcloud) | Known procedure from earlier sprints; human runs or approves each step |
| llm-bot quality changes with fewer, renamed tools | Chat and tool-args checks; tool descriptions are unchanged |

## 13. Definition of Done

The project-wide DoD (build, lint at accepted baseline, tests, docs) plus:
- every backlog item is `done` with evidence, or deferred or cancelled by the human;
- `validate_deliverable.sh` passes;
- the staging acceptance in BL-018 is recorded;
- `verification-report.md` reconciles every item;
- the branch is pushed;
- the human declares the sprint complete.
