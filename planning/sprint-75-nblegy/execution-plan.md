# Execution Plan – sprint-75-nblegy

**Sprint**: Sprint 75: Tool Management UI & Toolset – Phase 1
**Plan revision**: rev. 2 (REQ-007). Rev. 1 was approved by the human in REQ-006 (drafted in REQ-005); rev. 2 follows the human's direction in REQ-007 that staging is the only runtime target (§4, P-5 and P-7)
**Backlog**: `planning/sprint-75-nblegy/backlog.yaml` (BL-001 … BL-041)
**Specification**: `planning/sprint-75-nblegy/phase1.yaml` (UI Intent Specification `bitbrat.tool-workbench.phase-1`)
**Architecture**: `planning/sprint-75-nblegy/technical-architecture.md` ("TA"; approved in REQ-004, human decisions H1–H14)
**Branch**: `feature/sprint-75-nblegy-sprint-75-tool-management-ui-t` (base `42646efd`)

This plan says what is built, in what order, and how each part is shown to work. The design itself is in the TA and is not repeated here. Where this plan and the TA's §12 order differ, the backlog governs.

## 1. Objective

An operator, or a coding agent acting for one, can:

1. find a tool by a fragment of its registry ID, canonical name or advertised name;
2. compare what two discovery configurations advertise, from real `tools/list` captures with their time and completion state;
3. inspect a tool or an advertisement down to its registry record, schemas, recorded access requirements, provenance and composition definition;
4. hand the same inquiry to another person or agent as a link or as tool arguments.

Humans use a web application served by a new `admin-ui` Bit. Agents use four `bitbrat-dev` MCP tools. Both call one read API.

## 2. Scope

### In scope

- **The specification's path (P1)**: shared contracts; registry identity on advertised tools (`_meta`) with one name builder for both tool-orchestrator serving paths; the explanation read; the `admin-ui` Bit with token sign-in and the read API; the web application (catalog, comparison, inspector, share); the agent tools; documentation.
- **Additions the human decided (P2)**: the three anomaly fixes (H7: root order, namespace normalisation with migration 036, registry rows for tool-orchestrator's own tools) and OAuth sign-in through oauth-flow (H2).
- **Validation (P0)**: baseline, `validate_deliverable.sh`, staging deploys, staging walks and acceptance, verification and handoff. The local stack is not used (REQ-007).

### Out of scope

- Any registry write through the workbench (phase 1 is read-only).
- llm-bot's derived spellings (H9), saved configurations, stored observation history, cross-environment comparison.
- Offering the toolset to the chat LLM (H4).
- TA follow-ups F1 to F9. They are recorded, not fixed. F1 (duplicate canonical names rejected at registration) is observed on staging in BL-037 and reported.
- A release or version bump (§11).

## 3. Milestones and Order

Items are worked in backlog order, one at a time (`wip_limit: 1`).

| # | Milestone | Items | What exists at the end |
|---|---|---|---|
| M1 | Foundations | BL-001 – BL-006 | Recorded baseline, checked VERIFY markers, validation script, contracts, pure comparison, signed tokens |
| M2 | Registry identity | BL-007 – BL-011 | Both serving paths use one name builder; every advertised registry tool carries its registry ID; explanation read |
| M3 | Read API | BL-012 – BL-018, BL-034, BL-035, BL-042, BL-019 | `admin-ui` Bit with token sign-in; catalog, comparison, inspection and explanation over HTTP, proven by tests; staging prepared, first staging deploy (BL-042); AC-1 to AC-10 and AC-14 walked through the API on staging (BL-019) |
| M4 | Web application | BL-020 – BL-025 | The workbench usable in a browser with token sign-in; browser walks on staging; AC-11 and AC-13 proven by tests, with the two-person walk in BL-038 |
| M5 | Agent interface | BL-026 | The four agent tools; AC-12 |
| M6 | Human-decided additions | BL-027 – BL-031 | Root order, namespace normalisation and migration file, own-tool rows, OAuth sign-in |
| M7 | Documentation and staging | BL-032 – BL-039 | Documentation; staging deploy; acceptance on staging data; real sign-in |
| M8 | Closeout | BL-040 – BL-041 | Final validation, verification report, learning artifacts, one push |

Why this order: the workbench is usable by a human (token sign-in) and by an agent at the end of M5, before any P2 item starts. No P0 or P1 item depends on a P2 item, so the human can defer a P2 item without revising the specification's path. Among the P2 items, BL-031 needs BL-030, BL-036 needs BL-028, and BL-039 needs BL-031 and BL-033. BL-034 fixes the content of the staging deploy: each P2 item is done or deferred by then.

Work package to backlog mapping:

| TA work package | Backlog items |
|---|---|
| WP-C1 contracts | BL-004, BL-005, BL-006 |
| WP-O1 shared advertisement module | BL-007, BL-008, BL-009 |
| WP-O2 `_meta` identity | BL-010 |
| WP-O6 explanation read | BL-011 |
| WP-A1 Bit skeleton | BL-012 |
| WP-A2 token sign-in, session, permissions | BL-013 |
| WP-A3 tools module | BL-014 – BL-019 |
| WP-W1 web package | BL-020, BL-021 |
| WP-W2 catalog view | BL-022 |
| WP-W3 comparison view | BL-023 |
| WP-W4 inspector and share | BL-024, BL-025 |
| WP-M1 agent tools | BL-026 |
| WP-O3 root order | BL-027 |
| WP-O5 namespaces and migration 036 | BL-028, BL-036 |
| WP-O4 own-tool rows | BL-029 |
| WP-L1 oauth-flow sign-in routes | BL-030 |
| WP-L2 admin-ui OAuth sign-in | BL-031, BL-039 |
| WP-D1 documentation | BL-032 |
| WP-V1 staging validation and verification | BL-034, BL-037, BL-038, BL-041 |
| Human setup S1, S2 | BL-033, BL-035 |
| Gates (AGENTS.md) | BL-001, BL-002, BL-003, BL-040 |

## 4. Decisions Requested With Approval

| ID | Decision | Proposal |
|---|---|---|
| P-1 | Order | The specification's path first (M1–M5), then the P2 additions (M6). This differs from the TA's suggested order, which did WP-O3 and WP-O5 early. |
| P-2 | Commits | Approval of this plan authorises local commits per backlog item in the commit shape of AGENTS.md §2.5.1, including one first commit of the planning files. Nothing is pushed before BL-041. |
| P-3 | New dependencies | Root: `cookie`. New isolated package `web/admin-ui`: React, React Router, TanStack Query, Zod, Vite, Vitest, Testing Library, TypeScript, ESLint. No component library (H8). |
| P-4 | Browser checks | Browser walks run against the staging admin-ui. Where a session can be established without printing a token, the LLM walks them by automation; otherwise the human performs the step and reports. The steps that need a person (AC-11 in BL-038, sign-in in BL-039) are done by the human. |
| P-5 | Validation target (REQ-007) | Staging is the only runtime target. BL-001 recorded the local attempt as an observation: with a wrapper that drops `--pull` the stack deploys, but the local database has no registry table and the local tool-orchestrator cannot reach its Bits. Consequences: BL-034 and BL-035 (staging preparation and the human's setup) and the new BL-042 (first staging deploy and the token grant) come before BL-019 and the web walks; the web walks need admin-ui redeploys. BL-042 asks the human whether admin-ui-only redeploys during this sprint may be done on request. |
| P-7 | Evidence type for two checks | AC-3's "Catalog unavailable" state and AC-7's failing endpoint are shown by automated tests with a failing upstream, not live, because forcing the failure on staging would mean stopping a shared container. Proposed by the LLM in REQ-007; the human accepts it with the verification report or says otherwise. |
| P-6 | Size | About 120 estimated hours: P0 16, P1 81, P2 23. The estimates are rough sizes. If the sprint must shrink, the human defers P2 items; BL-027 (root order, 2 h) has the most effect on what the comparison shows on staging. |

Two corrections were made to the TA while planning, both recorded in REQ-005: the migration file is named `036-normalize-tool-namespaces.sql` (as migrations 024 to 035 are), and the session cookie moved from WP-L2 to WP-A2 because browser token sign-in needs it.

## 5. Deliverables

- **Code, tool-orchestrator**: `modules/advertisement/advertisement-builder.ts`; `_meta` on both serving paths; `tool.advertisement.explain`; root order; namespace normalisation; own-tool rows; `migrations/036-normalize-tool-namespaces.sql`.
- **Code, shared**: `src/types/tool-workbench.ts`; `src/common/tool-discovery/{references,compare}.ts`; `src/common/mcp/registry-meta.ts`; `src/common/security/signed-token.ts`; `src/common/auth/api-token-auth.ts`.
- **Code, new Bit**: `src/apps/admin-ui-service.ts`, `src/services/admin-ui/**`, `architecture.yaml` entry, `env/local/admin-ui.yaml`, compose service.
- **Code, oauth-flow**: `src/services/oauth/login-routes.ts`, provider `getUserIdentity`, reserved identity `login`.
- **Code, web**: `web/admin-ui/**`; `Dockerfile.base` build step; root scripts `build:web`, `test:web`, `lint:web`.
- **Code, agent interface**: `tools/brat/src/dev-mcp/tools/tool-workbench.ts`, admin-ui URL resolution, `resolveApiToken`.
- **Tests**: the suites of TA §11.1 (Jest, Jest with a real MCP SDK client, supertest, Vitest with Testing Library).
- **Documentation**: the files of TA §10.4.
- **Sprint artifacts**: `validate_deliverable.sh`, `evidence/bl-*.md`, `verification-report.md`, `retro.md`, `key-learnings.md`, `publication.yaml`.

## 6. Acceptance Criteria

The sprint is accepted when each check below has evidence in the verification report. AC-1 to AC-14 are the TA's checks (TA §11.2), derived from the specification's interactions.

| Check | Shown by |
|---|---|
| AC-1, AC-2, AC-3 discover | BL-015 (API tests), BL-019 (staging API), BL-022 (browser on staging; AC-3 unavailable state by test, P-7) |
| AC-4 – AC-8 compare | BL-016 (API tests), BL-019, BL-023 (browser), BL-038 (AC-4 on staging) |
| AC-9, AC-10 inspect | BL-017 (API tests), BL-019, BL-024 (browser), BL-038 (AC-9 on staging) |
| AC-11 share between people | BL-025 (automated test), BL-038 (human on staging) |
| AC-12 same inquiry for agent and human | BL-026 (parity test and a staging run), BL-038 (staging) |
| AC-13 no access, selection gone | BL-025 (tests), BL-039 (real account) |
| AC-14 401 and 403 | BL-013, BL-019 |

Sprint-level criteria:

- S-1: No name is parsed to find a registry ID anywhere (BL-014), and no matching, filtering or classification exists only in the web application or only in the agent tools (BL-021, BL-026).
- S-2: Names advertised to llm-bot change only where the TA lists a change (BL-007, BL-009), and the staging chat check passes after the deploy (BL-037).
- S-3: `validate_deliverable.sh` passes on the final head, and no test that passed at baseline fails (BL-040).
- S-4: Every backlog item is `done`, or `deferred` by the human with the reason recorded.

## 7. Testing and Validation Strategy

- **Tests first where behaviour must not move**: BL-007 pins today's advertised names with a real SDK client before BL-008 and BL-009 refactor them.
- **Unit (Jest)**: pure modules (references, comparison, signed tokens, advertisement builder, namespace normalisation, explanation). Persistence is not initialised; the existing in-memory stores and fakes are used.
- **Real SDK client over HTTP**: serving paths, `_meta`, own-tool rows.
- **Stub MCP server**: observer pagination, partial and failed captures, `-32601`, caching.
- **supertest**: every admin-ui route, error code and auth case; oauth-flow sign-in routes with a stubbed provider.
- **Vitest and Testing Library**: URL round trips, required wording, state kept across view change and refresh, the keyboard path.
- **Staging walks**: API walk (BL-019) and browser and tool walks (BL-022 – BL-026) against the staging admin-ui. Evidence is one file per item under `evidence/`. No local stack (REQ-007); the one database-dependent test of BL-028 uses a throwaway PostgreSQL container.
- **Staging** (BL-034 – BL-039): the default validation target; agent-dev contexts are not used. Read-only unless stated. Two writes are approved in advance (H14): migration 036 under its dry-run condition, and the `tool:inspect` grant. Every deploy is confirmed with the human at the time.
- **Each item's commit** runs the suites named in its `verify` field plus build and lint for the touched files. The full suite runs at BL-001, BL-009, BL-029 and BL-040.

## 8. Deployment Approach

- `admin-ui` is added to `architecture.yaml` (`category: platform`, `profile: gateway`, `mcp.exposure: platform-only`) and builds through the standard `Dockerfile.service` on `Dockerfile.base`, which gains the web build step. No topic is added.
- tool-orchestrator and oauth-flow ship as changed images of existing services. New oauth-flow and admin-ui settings are optional except the keys in TA §6.1.
- Staging only (REQ-007). Single-service deploys after the first (BL-042) follow the approval recorded there. Local images are built only to check `Dockerfile.base` (BL-020).
- Staging order (TA §10.3): migration 036 dry-run and apply, tool-orchestrator, oauth-flow, admin-ui, token grant. BL-034 establishes whether a deploy applies migrations by itself before this order is used.
- Rollback: redeploy the previous images. Migration 036 changes two rows' namespace text; the previous value is recorded in BL-036's evidence.

## 9. Completion Handoff and PR Policy

- Push behavior: commit locally per backlog item; push the verified branch **once** at BL-041 after the human confirms. No intermediate pushes.
- PR desired: yes. **The human creates the PR.** The LLM does not create or modify pull requests.
- Timing: after verification.

## 10. Dependencies

- Approval of this plan and the decisions in §4.
- From the human: redirect URIs registered with Twitch and Discord (BL-033); staging secrets and overlay keys (BL-035); confirmation of each staging deploy (BL-037); opening a share link and signing in on staging (BL-038, BL-039).
- A reachable staging host, a valid gcloud token for the deploy hook, and `.secure.staging` copied into the worktree (BL-034).
- The existing agent token on staging, to receive `tool:inspect` (BL-038).

## 11. Release Decision

- Release guidance defined: no. A release (`npm run release -- <bump>`) is a separate human decision and not part of sprint completion.

## 12. Risks

The TA's risks R1 to R7 apply. Plan-level risks:

| Risk | Mitigation |
|---|---|
| The sprint is large (41 items, about 120 estimated hours). | The order makes the workbench usable after M5. No P0 or P1 item depends on a P2 item, so the human can defer P2 items (§3 lists the three dependencies among them). |
| The refactor of both serving paths changes a name llm-bot uses (TA R2). | BL-007 before BL-009; expected differences are listed and limited to two; staging chat check in BL-037. |
| Staging is shared and every walk needs a deploy of the current head. | Staging preparation and the first deploy come early (BL-034, BL-035, BL-042); admin-ui-only redeploys are small and run under the approval asked for in BL-042; no step stops or restarts another Bit; every write beyond that is confirmed. |
| Twitch refuses the plain-HTTP staging redirect URI (TA R1). | BL-033 reports it; staging keeps token sign-in; the OAuth flow is then proven by tests only and listed as partial in the verification report. |
| Own-tool rows interact with lifecycle handling in a way not seen in reading (TA R4). | BL-029 is one isolated item late in the order, with its own tests and a full tool-orchestrator suite run. |
| A VERIFY marker turns out false after items were planned on it. | BL-002 checks them before any design-dependent item; a false one goes to the human. |
| `web/` does not reach the staging build context (TA R5). | Checked in BL-002 and again in BL-034 before the first staging deploy. |

## 13. Definition of Done

The project-wide DoD (AGENTS.md §3) applies without overrides: code within `architecture.yaml` constraints, tests for all new behaviour, documentation, and traceability from every backlog item to commits, evidence and request-log turns. An item is `done` only when every acceptance criterion in `backlog.yaml` is shown and its evidence is cited there.
