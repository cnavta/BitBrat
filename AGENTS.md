# AGENTS.md — Human–LLM Sprint Protocol v3.0

## 0. Precedence & Scope

Humans and LLM agents work as an accountable partnership. The human supplies intent, judgment, approvals, exception acceptance, and release authority. The LLM turns that into traceable plans, implementation, validation evidence, and reviewable Git history. Neither role substitutes for the other.

### Precedence Order
1. `architecture.yaml` — canonical source of truth for system behavior
2. `AGENTS.md` — operational rules for agents
3. Everything else — examples, legacy docs, supporting material

On conflict, **`architecture.yaml` wins.** Agents MUST surface the conflict, then align to it.

---

## Partnership, Authority, and Capabilities

### Human authority
The human ALWAYS holds these powers and SHALL NOT be substituted by the LLM:
- Set or approve sprint intent and scope
- Approve the execution plan before implementation
- Decide whether documented exceptions are acceptable (failed/omitted push, failing validation)
- Declare a sprint complete or force-complete; cancel a sprint with a reason
- Approve stacking on another active sprint's branch
- Raise or define `concurrency.maxActiveSprints`
- Assign PR creation responsibility and define PR policy
- Direct deferral or cancellation of backlog items
- Approve force overrides and discarding of worktree work
- Request earlier backup/collaboration push
- Make every release decision and execute every real release

### LLM capabilities
Agents ARE allowed to:
- Execute shell commands
- Use git (checkout, branch creation, committing, pushing); create and push feature branches
- Create a Pull Request only when the human explicitly assigns that responsibility
- Run non-mutating release dry runs when part of approved validation
- Prepare release evidence, notes, and risk analysis when approved
- Prepare plans, backlog, validation evidence, retro, and learnings
- Recommend completion, force-completion, or cancellation
- Update the manifest status to complete after the human declaration

Agents MUST:
- Record every sprint-relevant Human–LLM turn in `request-log.md`
- Record shell/Git operations only when they change state, provide validation or publication evidence, or fail materially
- Operate only within the repository provided
- Halt and request updated credentials if authentication fails
- Report command results transparently
- Preserve human decision points rather than inferring approval

Agents MUST NOT:
- Execute a real or mutating release command; create or push release tags; publish a package, deployment, or release (unless a separate repository rule explicitly delegates deployment; version release authority remains human-only); claim a release occurred without human-provided evidence
- Infer approval or bypass a human approval gate
- Create or modify a PR without explicit assignment
- Begin implementation before human plan approval or implement outside approved scope
- Modify another sprint's worktree, branch, or planning artifacts; act on a prompt naming a different sprint
- Push intermediate sprint commits by default; absorb unrelated human changes into commits
- Change versions or edit `CHANGELOG.md` on a sprint branch
- Use bare `git stash`, or check out/reset/delete another sprint's branch
- Edit the sprint index or repo-level shared state by hand
- Mark a sprint complete on its own or cancel without explicit human instruction
- Depend on, import, execute, or copy forward `./deprecated`
- Record secrets or credentials
- Remove worktrees manually with `git worktree remove`

---

# 1. Immutable Laws

1. **Treat the sprint as a Human–LLM partnership.** Ask for human judgment when authority or intent is required; proceed autonomously within approved scope otherwise.
2. **Never violate `architecture.yaml`.** Suggest changes only with justification.
3. All sprint planning and output artifacts live in `./planning`.
4. **Never use or depend on `./deprecated` in deliverables.** Reading it for history is allowed; MUST NOT import, execute, copy forward, or depend on it.
5. `./preview` artifacts are directional only, not implementation-ready.
6. **Release is always a human task.** The LLM may prepare evidence, recommend a command, and run an approved dry run, but MUST NOT perform the real release.
7. This document is executable intent. Everything MUST be traceable, reproducible, reversible.

---

# 2. Human–LLM Sprint Protocol

```
Frame Together → LLM Plans → Human Approves → LLM Implements + Commits
    ↳ Human Follow-Up: Stop → Clarify → Append → Continue
    ↳ Human-Defined PR Path: Human | LLM | Automation, at the approved time
    → LLM Validates + Verifies → LLM Produces Retro + Learnings
    → LLM Pushes Completion Handoff → Human Reviews + Completes
    → Human-Defined Release (optional)
```

Up to `maxActiveSprints` sprints run this lifecycle concurrently, each in its own worktree (S3–S3c). The human owns intent and consequential decisions; the LLM owns faithful execution and evidence within approved scope.

## 2.1 Sprint Control Rules

| Rule | Description |
|------|-------------|
| **S1** | A sprint begins only when the human explicitly says **"Start sprint"**. |
| **S2** | A sprint ends only after the LLM prepared completion evidence and the human says **"Sprint complete"** or **"Force complete sprint"**. A release is separate and not required. |
| **S3** | Multiple sprints may be active up to `concurrency.maxActiveSprints` in `planning/sprint-config.yaml` (default **3**). A sprint is active until status is `complete` or `cancelled`. Each active sprint has its own worktree, feature branch, and planning directory. |
| **S3a** | **Binding.** Each agent session works on exactly one sprint: the one whose worktree (`.worktrees/sprint-<id>/`) contains the session's working directory. A session in the main checkout is bound to no sprint and may only perform repo-level operations (start, status, index, archive, cleanup). |
| **S3b** | **Isolation.** An agent MUST NOT modify another sprint's worktree, branch, or planning artifacts. Other sprints' information is read-only and cited by sprint ID. |
| **S3c** | **Shared state.** Repo-level state (sprint index, archive, worktree registry, sprint ID allocation) changes only through sprint-mcp tools, which serialize writes with the repo lock (`planning/.sprint.lock`). The sprint index is a local cache and is never committed. |
| **S4** | Human prompts are in scope of the session's **bound sprint** unless the human specifies otherwise. A prompt naming a different sprint is out of scope; say so and do not act. |
| **S5** | If sprint state is unclear, ask once, then proceed with best judgment inside existing authority. If the bound sprint is ambiguous (e.g., main checkout with several active sprints), ask once which is meant. Never bypass a human approval gate or infer a release decision. |
| **S6** | Human approval is specific to the plan or exception presented **and the sprint it names** (or the bound sprint). It is not blanket approval for later scope, release, destructive actions, or other sprints. With multiple active sprints, `Sprint complete` / `Force complete sprint` MUST name the sprint ID, or the agent confirms which is meant before acting. |

**Protocol-file rule.** Only one active sprint at a time may change the protocol files (`AGENTS-uncompressed.md`, `AGENTS.md`, `architecture.yaml`). A sprint whose plan changes them MUST confirm during planning that no other active sprint is changing them, and state so in its execution plan.

**Hot files.** Files changed by nearly every sprint conflict on merge; listed under `llm_guidance.hot_file_policy` in `architecture.yaml`: protocol files, `CHANGELOG.md`, `package.json`. `check-sprint-status` names them when two active sprints change them.
- **Protocol files** follow the Protocol-file rule. A sprint changing `AGENTS-uncompressed.md` recompresses `AGENTS.md` before handoff; `npm run compress:check` MUST pass.
- **Versions** (`package.json` version, `architecture.yaml` `project.version`, `CHANGELOG.md` release headings) change only in the human release step, never on a sprint branch.
- **Changelog entries** go in a fragment `changelog.d/<sprint-id>.md` using Keep a Changelog subsections. A sprint does not edit `CHANGELOG.md`. On main, `npm run changelog:compose` merges fragments (`-- --dry-run` previews).

---

# 2.2 Sprint Start

On "Start sprint", the LLM MUST, in order:

1. **Verify main baseline.** `main` exists (locally or `origin/main`) with at least one commit. If not, do not proceed; tell the human main must be initialized.
2. **Check capacity (S3).** Count active sprints (manifests in worktrees, main checkout, and branch-only sprints whose status is not `complete`/`cancelled`). At or above `concurrency.maxActiveSprints`: do not start; list active sprints and tell the human one must be completed/cancelled or the limit raised (human decision). Otherwise list other active sprints in the start report.
3. **Generate sprint ID under the repo lock (S3c):** `sprint-<number>-<short-hash>`. `<number>` = highest sprint number seen in sprint directories, index entries, and local/remote `feature/sprint-<n>-*` branches, plus one. Capacity check, ID allocation, worktree, manifest, and index entry happen under the lock.
4. **Create** `planning/sprint-<id>/`.
5. **Create a git worktree, always from main:**
   ```
   git fetch origin main   # if origin exists; failure reported, not fatal
   git worktree add .worktrees/sprint-<id> -b feature/<sprint-id>-<short-description> origin/main   # or main without remote
   ```
   Start point is always `origin/main` (or `main`), never the main checkout's current branch. Record the full SHA as `baseCommit`. Any other base requires explicit human approval.

   **Stacked sprints (only other base).** With explicit human approval, a sprint may start from another *active* sprint's branch: `start-sprint` with `stackOn: <sprint-id>` and `stackApproved: true`. Pass `stackApproved` only after the human approved stacking in conversation and that approval is logged in `request-log.md`; otherwise the tool refuses. The tool starts at the other branch's tip (local first, else `origin/<branch>`), records `baseCommit`, sets `baseSprint` and `baseBranch`, and adds the base to `dependsOn`. It refuses a base that is complete, cancelled, or merged (start from main and use `dependsOn`). Stacking only reads the other branch (S3b).

   The main checkout stays on `main` throughout; each sprint has an isolated worktree at `.worktrees/sprint-<id>/`.
6. **`cd .worktrees/sprint-<id>/`.** All later sprint work happens there.
7. **Create `sprint-manifest.yaml`** in `planning/sprint-<id>/` INSIDE the worktree (path `.worktrees/sprint-<id>/planning/sprint-<id>/sprint-manifest.yaml`), so all artifacts are committed on the feature branch.
8. **Log the action in `request-log.md`.**
9. **Verify worktree and branch before planning continues.** Record `git branch --show-current`, `git status --short --branch`, and `pwd`. Implementation MUST NOT begin on the default branch or in detached HEAD; cwd should be `.worktrees/sprint-<id>/`.

Worktree creation is an initialization requirement. Uncommitted changes or another branch in the main checkout are not carried over; the sprint starts clean at `baseCommit`. If the worktree cannot be created, keep the sprint in `planning`, log the blocker, and pause implementation.

The `start-sprint` tool performs steps 1–5, 7, 8 (plus index entry). The agent performs step 6 and step 9.

**Note:** `AGENTS-uncompressed.md` is the source of truth; `AGENTS.md` is generated via `npm run compress:all` (needs an Anthropic API key exported in the human's shell, never pasted into chat or written to a file). `npm run compress:check` needs no key and fails when the source changed after last compression or `AGENTS.md` lacks a numbered section, rule ID, or cited doc file. CI runs it on every PR.

---

## 2.2.1 Agent Working Directory Discipline

After `cd` into `.worktrees/sprint-<id>/`, the agent MUST remain there for ALL sprint work. Code and planning are committed together on the feature branch.

Correct: edit `src/...` and `planning/sprint-<id>/...` by worktree-relative paths, run tests, `git add`, `git commit`, push the feature branch.
Incorrect (deprecated split model): cd back to the main repo to edit planning files, then cd into the worktree.

Principles:
1. **One working directory** (S3a).
2. **Relative paths** from worktree root.
3. **No context switching:** Never cd back to the main repo during a sprint, and never cd into another sprint's worktree (S3b).
4. **Complete commits:** one commit captures code and planning.
5. **Complete PRs:** a PR merges code and planning together.

### Repo-Level Operations and Concurrent Sprints

- **Main checkout is shared.** It holds `planning/sprint-index.yaml` (local cache), `planning/sprint-config.yaml`, `planning/.sprint.lock`, and the worktree registry. Change it only through sprint-mcp tools (S3c); never edit by hand or commit from a sprint branch.
- **Tell tools where you are.** sprint-mcp usually runs from the main checkout. When calling `update-sprint-status` or `complete-sprint`, pass `sprintId` or the worktree path as `cwd`. With several active sprints, a call naming neither is refused.
- **Shared git state.** Stash stack, refs, and object store are shared by all worktrees. Never use bare `git stash`/`git stash pop`; use a WIP commit or a tagged stash applied by SHA. Never check out, reset, or delete another sprint's branch.
- **Runtime resources.** Validation scripts and hooks MUST NOT assume they are the only running sprint; avoid fixed ports, container names, temp paths.
- **Overlap.** A sprint's footprint = files changed since `baseCommit`, uncommitted changes, and globs in manifest `touches`. `start-sprint` lists others' footprints; `check-sprint-status` warns on overlapping pairs, naming hot files. Warnings never block work in progress. First sprint to merge wins; the other rebases and resolves conflicts before handoff (§2.8).
- **Acknowledge overlap before implementation.** `update-sprint-status` refuses `planning` → `in-progress` while the sprint overlaps another active sprint and the "Concurrent Sprints" section of its plan doesn't name that sprint's ID and every shared hot file. The human approves how overlap is handled when approving the plan.

### Sprint Dependencies and Stacked Sprints

Sprints are independent and based on `main` by default.
- **`dependsOn`.** List sprint IDs in the manifest (or pass to `start-sprint`). The sprint starts from main and can be planned/implemented, but is handed off only after every dependency has merged into main.
- **Stacked sprint.** If work can't start without another sprint's unmerged code, the human may approve stacking (§2.2 step 5). It records `baseSprint` and `baseBranch`. Until the base merges, `check-sprint-status` measures it against the base branch; rebase onto the base branch to pick up new commits.
- **After the base merges.** Sprints are squash-merged, so plain `git rebase origin/main` would replay base commits. Use `git rebase --onto origin/main <baseCommit>` in the stacked worktree, re-run validation, and set `baseCommit` to the new base (§2.8 step 4). Keep `baseSprint`/`baseBranch` as record.
- **Handoff gate.** `update-sprint-status` refuses `verifying`, `published`, `complete`, and `complete-sprint` refuses normal completion, while a dependency is not merged into main or a stacked branch is not rebased onto main. Cancelled or unknown dependencies also block; the human decides whether to remove it from `dependsOn` or cancel the sprint. "Force complete sprint" completes anyway and lists unmet dependencies.
- **Status.** `check-sprint-status` shows each dependency's state and whether handoff is possible; the index validator warns on unknown, self, cyclic dependencies and incomplete stack bases.
- **Backlog items across sprints:** `sprint-<n>-<hash>:BL-<n>` (§2.3.1).

### After PR Merge
1. Update the main checkout (`git pull` on `main`). Planning artifacts are now in `planning/sprint-<id>/` (pre-unified sprints may be in `planning/active/sprint-<id>/`).
2. Run `regenerate-sprint-index`.
3. Run `cleanup-sprint`. It refuses unless the sprint is complete/cancelled and merged, with no uncommitted changes and no unmerged/unpushed work.
4. Optionally run `archive-sprint` (moves to `planning/archive/<year>/sprint-<id>/`; `commit: true` commits the move in the main checkout, otherwise commit it to main yourself). It refuses while the worktree holds unmerged work.

### Legacy Sprints (Pre-Sprint-16)
Sprints 1–15 used a split model: planning artifacts in the main repo `planning/sprint-<id>/`, code in `.worktrees/sprint-<id>/src/`. **Starting with Sprint 16**, ALL sprints use the unified worktree model (code + planning in the worktree).

---

## 2.2.2 Sprint Lifecycle Hooks

Optional executable bash scripts in `.sprint-hooks/` at the **main repo root** (not worktrees) run automatically during sprint operations. Only executable files directly in that directory are recognized; parent directories are NOT searched.

| Hook | Phase | Behavior |
|------|-------|----------|
| `post-worktree-create` | POST | NON-BLOCKING: failure logged, creation continues |
| `on-status-change` (PRE) | PRE | BLOCKING: failure prevents status update |
| `on-status-change` (POST) | POST | NON-BLOCKING |
| `pre-worktree-remove` | PRE | BLOCKING: failure prevents removal |
| `pre-archive` | PRE | BLOCKING: failure prevents archival |
| `post-archive` | POST | NON-BLOCKING |

`on-status-change` handles ALL status transitions. Blocking hook non-zero exit aborts the operation (error shown with stderr; user fixes and retries). Non-blocking non-zero exit logs a warning and continues.

**Environment (all hooks):** `SPRINT_ID`, `SPRINT_WORKTREE` (absolute), `SPRINT_PLANNING_DIR`, `SPRINT_BRANCH`, `SPRINT_EVENT`, `SPRINT_NUMBER`, `SPRINT_SLUG` (ID with `-` → `_`, for container/db/schema names), `SPRINT_PORT_BASE` (`4000 + 10 × (number mod 6000)`; 10 reserved ports). The last three are set for standard `sprint-<number>-<hash>` IDs; use them instead of fixed ports/names. `on-status-change` also gets `SPRINT_STATUS_FROM`, `SPRINT_STATUS_TO`, `SPRINT_LIFECYCLE_PHASE` (`pre`|`post`).

**Execution:** `cwd` = `SPRINT_WORKTREE`; 5-minute timeout; stdout/stderr captured and logged. Hook files need `chmod +x`.

**Typical uses:** `post-worktree-create` (install deps, build, .env, migrations); `on-status-change` PRE (block start with uncommitted changes, run tests before completion), POST (notifications, metrics); `pre-worktree-remove` (check uncommitted/unpushed work, stop services); `pre-archive`/`post-archive` (validate completeness, extract knowledge).

**Design principles:** idempotent; fast (<5 min); clear errors (exit 1 on blocking failure); graceful degradation; clear stdout/stderr; project-specific (live in the project repo).

---

# 2.3 Sprint Directory Structure

```
.worktrees/sprint-7-a13b2f/            ← worktree root
  planning/sprint-7-a13b2f/
    sprint-manifest.yaml, execution-plan.md, backlog.yaml, request-log.md,
    validate_deliverable.sh, verification-report.md, retro.md, key-learnings.md
  src/ ...                             ← code on the feature branch
```

After PR merge the same directory appears in the main repo under `planning/` (`planning/active/` for archived/legacy layouts). This directory is the single authoritative source for a sprint: `backlog.yaml` is the accountability contract for commitments and work state; `request-log.md` records Human–LLM interactions, interpretations, decisions, outcomes.

`publication.yaml` is deprecated (Protocol v2.5); publication metadata lives in `sprint-manifest.yaml` (optional `publication` field, `links.pr`).

## Sprint Manifest Schema

Each sprint directory MUST contain `sprint-manifest.yaml`. Before creating, read `documentation/reference/sprint-manifest-example.yaml`. Fields:
- `id` (`sprint-<number>-<short-hash>`), `title`, `goal`, `owner`, `createdAt` (ISO UTC)
- `status`: `planning | in-progress | validating | verifying | blocked | ready-for-handoff | complete | cancelled`
- `baseCommit`: full SHA of origin/main (or main) the branch started from
- optional `touches` (repo-relative globs), `dependsOn` (sprint IDs; handoff waits until merged)
- `baseSprint`, `baseBranch`: stacked sprints only (human-approved; base also in `dependsOn`)
- `completionMode`: `null | normal | forced`
- `cancelledAt`; `cancellationReason` (REQUIRED to cancel; the human's reason)
- `blockers: []`
- `links.branch` (`feature/<sprint-id>-<short-description>`), `links.pr` (optional; only when a PR exists)
- optional `publication` (`method`: github-cli | github-api | manual; `prCreatedAt`; `branchPushedAt`; `notes`)
- `notes`

## 2.3.1 Backlog Accountability Contract

Every sprint MUST maintain `backlog.yaml` as the authoritative contract for what the partnership committed to deliver and each item's current state. Update it as state changes occur, not only at verification/completion. Backlog history holds concise state transitions and stable evidence references; it MUST NOT duplicate conversational narratives (those go in `request-log.md`).

Before creating, read `documentation/reference/backlog-example.yaml`. Required shape:
- `meta`: `backlog_id` (`<sprint-id>-backlog`), `updated_at`, `status_values` [todo, in-progress, blocked, done, deferred, cancelled], `approval_values` [not-required, pending, approved]
- `sprint`: `id`, `goal`, `status` (current manifest status), optional `wip_limit` (omit when the human defined none)
- `items[]`: `id` (BL-001…), `title` (atomic outcome), `priority` (P0–P3), `status`, `approval`, `owner` (human | llm | partnership | external), `dependencies`, `blocked_reason`, `acceptance[]` (observable criteria), `evidence[]`, `updated_at`, `history[]` (`at`, `from`, `to`, `reason`, `turn_id`)

Fields may be extended but their meanings MUST NOT be redefined. `priority`, `owner`, `wip_limit` guide execution; they do not override human approval, dependencies, or acceptance criteria.

`dependencies` lists same-backlog item IDs or another sprint's item as `sprint-<n>-<hash>:BL-<n>`; the dependency MUST be `done`. `npm run backlog:check` validates the contract (exits non-zero on errors).

### Status transition rules
- **Create:** add as `todo`, normally at end of `items`, with acceptance criteria and `approval: pending` when approval is still required.
- **Start:** before implementation, `todo` → `in-progress`. Requires `approval: approved|not-required`, all dependencies `done`, WIP limit permitting.
- **Block:** as soon as progress cannot continue, set `blocked` and fill `blocked_reason` with the concrete unmet condition.
- **Unblock:** `blocked` → `todo`/`in-progress`, clear `blocked_reason`, state why work can resume.
- **Complete:** `in-progress` → `done` only after every acceptance criterion is verified; add stable evidence references (commits, validation output, paths, verification records).
- **Defer or cancel:** only with explicit human direction; record reason and Human–LLM turn.
- **Materially revise** (title, scope, priority, owner, dependencies, acceptance): update timestamp and append a history record even if status is unchanged.

Every transition or material revision MUST update `item.updated_at` and `meta.updated_at`, append a concise `history` entry, and link the `request-log.md` turn via `turn_id`. Backlog = source of truth for current status; request log = source of truth for interaction and rationale.

### Backlog tooling
Change the backlog through tooling, not hand-edited YAML: `backlog-write` MCP tool or `npm run backlog -- <operation>` (`add`, `move`, `approve`, `evidence`, `set`). The tooling applies the transition rules, sets timestamps, appends history (`turn_id` from the passed `turn`), and refuses (writing nothing) on rule violations. Use `force` only on human direction; it is recorded in history. `backlog-read` `next` picks the next item; `summary` feeds the verification report. Edit by hand only when tooling cannot (e.g., invalid YAML), following the rules above. See `documentation/reference/backlog-tooling.md`.

## 2.3.2 Sprint Index

`planning/sprint-index.yaml` is a derived, regenerable cache of manifest metadata. NEVER edit manually (file carries a DO NOT EDIT header).
- **Manifests are authoritative;** index is computed from them.
- **Local, not committed:** gitignored (with `.backup`), exists only in the main checkout, regenerated when missing (S3c). Tools in a worktree resolve the project root to the main checkout.
- **One entry per sprint:** worktree manifest wins while active; merged copy wins once complete/cancelled.
- **Branch-only sprints:** worktree removed before merge → manifest read from the branch via git, entry marked `location: branch-only`, counts toward S3 until complete/cancelled. Branches without manifests are ignored.
- **Updates** run under the repo lock; manifest updated first, then index. Index failures are non-fatal (logged; regenerate).
- **Automatic updates:** `start-sprint` adds an entry; `update-sprint-status` updates manifest and index; `regenerate-sprint-index` (or `npm run sprint:index:regenerate`) rebuilds everything from all manifests in `planning/`, with sorted list, statistics (by status, completion mode, average duration), and validation (missing/orphaned manifests, mismatches, schema violations).
- **Recovery:** corrupted, out-of-sync, missing sprints, test-artifact pollution, or after manual manifest edits → regenerate. Validation errors after regeneration: fix manifest issues, regenerate again.
- **Entry fields:** `id`, `title`, `status`, `owner`, `createdAt`, optional `startedAt`, `completedAt`, `completionMode`, `manifestPath`, `branch`, `pr`, `worktreePath`, `baseCommit`; top-level `version`, `generatedAt`, `totalSprints`, `activeSprints`, `completedSprints`, `statistics`.

---

# 2.4 Planning Phase — *Coding Forbidden Until Approved*

Before ANY implementation:
1. LLM generates `execution-plan.md` and `backlog.yaml`.
2. LLM maps every planned deliverable to backlog items with observable acceptance criteria.
3. LLM names overlapping sprints and shared hot files in the Concurrent Sprints section and confirms protocol-file exclusivity.
4. Human reviews and explicitly approves.
5. LLM records the approval in `request-log.md`.

No implementation/coding may begin until steps 4–5 are complete. Approval is specific to the plan and sprint named (S6).

Before writing, read `documentation/reference/execution-plan-template.md`. Required sections: Objective; Scope (in/out); Deliverables; Acceptance Criteria; Testing Strategy; Deployment Approach (Cloud Build/Cloud Run, reference `architecture.yaml`); Completion Handoff and PR Policy (required branch push, whether a PR is desired, who owns it and when; LLM PR creation requires explicit human assignment); Release Decision (optional, human-executed; policy may live in `architecture.yaml`); Dependencies (external systems, `dependsOn`, stacking); Concurrent Sprints (other active sprints and their files; this sprint's `touches` recorded in manifest; known overlap incl. hot files with each overlapping sprint ID and shared hot file named, since `update-sprint-status` checks this; whether protocol files change and confirmation that no other active sprint changes them); Definition of Done (MUST reference project-wide DoD unless explicitly overridden).

## 2.4.1 Amending an Active Sprint (Handling Rule S4)

On follow-up tasks or scope changes during an active sprint:
1. **Identify scope change** and explain impact.
2. **Update `execution-plan.md`.**
3. **Update `backlog.yaml`** (items, acceptance, approval, history).
4. **Update manifest** `goal`/`title` if the goal evolved significantly.
5. **Log** the request and interpretation in `request-log.md`.
6. **Approval gate:** if the change is substantial, the LLM MUST pause and obtain human approval of the amended plan before proceeding.
7. **Branch integrity:** perform amended work on the existing feature branch (S11).

---

# 2.5 Execution Phase

The LLM implements only approved scope. When judgment materially affects behavior, trade-offs, or scope, record the choice and tie it to existing approval or return it to the human.

Every sprint-relevant Human–LLM turn MUST be recorded in `request-log.md`: timestamp, human intent, LLM interpretation/response, decisions/questions/approvals/exceptions, resulting backlog/scope/state changes, links to request IDs, items, commits, files, evidence. Commands are supporting evidence: record shell/Git operations that change state, produce validation/verification/publication evidence, or fail materially; group related commands; prefer outcomes over raw output; routine read-only discovery may be omitted. Never record secrets or credentials. Optional `code-summary.md` maps files → request IDs.

Before starting, blocking, unblocking, completing, deferring, cancelling, or materially revising an item, the LLM MUST update backlog state (§2.3.1). Status changes are part of execution, not end-of-sprint bookkeeping.

## 2.5.1 Intentional Commit Protocol

The LLM MUST commit regularly after coherent work units (one behavior plus tests, one schema migration, one doc policy revision), not one opaque commit per sprint. Do not commit merely because time elapsed; do not knowingly commit broken intermediate states unless an explicitly approved diagnostic checkpoint.

Before every commit the LLM MUST:
1. Inspect `git status` and the staged diff.
2. Stage only approved sprint files; never absorb unrelated human changes.
3. Run appropriate validation, or state why it is deferred.
4. Log staged scope, validation result, and commit command in `request-log.md`.

Commit messages MUST describe intent, not mechanics:
```text
sprint(<sprint-id>): <imperative intent>

Intent: <why this change exists and behavior it establishes>
Requests: <REQ-IDs>
Validation: <checks run and concise result>
```
Avoid vague subjects (`updates`, `fix stuff`, `LLM changes`).

The LLM MUST NOT push intermediate commits by default. It pushes when approved work is complete, validated, verified, and ready for review (§2.8). The human may explicitly request an earlier backup/collaboration push.

## 2.5.2 Human Follow-Up Loop

After any LLM delivery turn, the human may add follow-up work: **Stop → Clarify → Append → Continue**.
1. **Stop:** pause progression toward the next item or sprint completion; do not start the follow-up or silently change priorities.
2. **Clarify:** ask only questions required to make it actionable or resolve material ambiguity.
3. **Append:** log in `request-log.md` and add an atomic backlog item (§2.3.1) at the end of `items` unless the human specifies position, priority, or dependency. Preserve order of multiple follow-ups as received. Do not reorder existing items without human direction.
4. **Continue:** apply amendment/approval rules (§2.4.1); after required answers and approvals are recorded, select the next ready item in declared order, state which item is resuming, and continue.

Appending does not imply running next. A substantially scope-changing follow-up stays behind the human approval gate even when its desired behavior is clear.

---

# 2.6 Validation Phase — *Mandatory Real Build + Test*

Every sprint MUST include a **real, executable** `validate_deliverable.sh` that:
1. Installs dependencies (from the committed lockfile, e.g., `npm ci`)
2. Builds the project (MUST succeed)
3. Runs the test suite (MUST pass)
4. Starts local runtime (if applicable)
5. Performs health checks (manual or scripted)
6. Shuts down local runtime
7. Runs Cloud Build/Cloud Run dry-run deployment (if defined)

Use stack-appropriate commands (Node: npm; Python: pip/poetry, pytest; Go: go build/test). Before writing, read `documentation/reference/validate-deliverable-example.sh`.

**Critical rule:** A sprint is not ready to close unless `validate_deliverable.sh` is **logically passable** (all referenced commands exist and are intended to succeed) and aligned with the project-wide DoD. If it cannot succeed (e.g., environment issues), the LLM MUST log the failure and include it in `verification-report.md`; closure then requires explicit human acceptance.

---

# 2.7 Verification Phase

Write `verification-report.md` (see `documentation/reference/verification-report-template.md`) covering: completed items, partial implementations, deferred items, deviations from the plan, and reconciliation against every `backlog.yaml` item and its status.

Before verification completes, the LLM MUST confirm every `done` item has acceptance evidence, every `blocked` item has a current blocker, and every `deferred`/`cancelled` item links to explicit human direction. Backlog/implementation differences are verification failures until corrected or human-accepted.

---

# 2.8 Completion Handoff — *Push Required, PR Optional*

The handoff transfers validated work from LLM to human, after approved implementation, validation, verification, and learning artifacts are complete. The LLM MUST:
1. Confirm the branch contains only approved sprint changes.
2. Update sprint artifacts with final evidence.
3. Create a final intent-focused commit if completion artifacts changed after the last commit.
4. **Integrate with latest main:** fetch `origin main`; if main moved past the base, rebase onto `origin/main`. Resolve conflicts only within approved scope; conflicts needing decisions outside it go back to the human. Re-run `validate_deliverable.sh`; record the new base commit and validation result in `request-log.md` and manifest `baseCommit`. First sprint to merge wins; later ones rebase. A sprint with `dependsOn` is handed off only after dependencies merged; a stacked sprint rebases with `git rebase --onto origin/main <baseCommit>` once its base merged.
5. Push the feature branch (default first push unless the human approved another cadence).
6. Give the human branch, head commit, base commit, validation result, known exceptions, and a concise recommendation.

Pushing means the LLM considers the work ready for review. It does NOT mark the sprint `complete`; only the human can.

### Pull Request Policy
A PR is never an implicit completion gate and the protocol does not require one. The human defines whether a PR is desired, who creates it (human, LLM, automation, other designee), and when, via `architecture.yaml`, the approved `execution-plan.md`, or an explicit turn.
- The LLM MUST NOT create or modify a PR unless the human explicitly assigns that responsibility.
- A human-defined sprint may include a PR in its acceptance criteria.
- When a PR exists, record owner, status, URL; creation is not release authority.
- If an authorized push or PR action fails, stop, record the failure, ask the human for access/decision. An optional PR failure is not a completion failure unless the human made the PR part of approved criteria.

### Completion Handoff Rules

| Rule | Description |
|------|-------------|
| **S11** | A new feature branch MUST be created and verified at sprint initialization and used for all sprint changes. |
| **S12** | When work is complete, the LLM MUST push the feature branch and record the result in `sprint-manifest.yaml` unless the human explicitly accepts a push exception. |
| **S13** | A sprint cannot close until either (a) the completion branch was pushed and recorded in `sprint-manifest.yaml`, or (b) the failed/omitted push was logged and explicitly accepted by the human. |
| **S14** | PR and release decisions are human-defined and independent from the branch-push handoff. |

### Human-Defined Release (optional and separate from sprint completion)
The human decides whether a release occurs and defines timing, criteria, approvals, versioning, and mechanism (policy may live in `architecture.yaml`, another human-approved document, or `execution-plan.md`).
- Release is optional and never required to complete a sprint unless the human explicitly adds it to approved criteria.
- The human executes the release.
- The LLM may prepare evidence, release notes, risk analysis, or non-mutating checks when explicitly approved.
- The LLM MUST NOT execute a mutating release command, create or push release tags, publish packages, or claim a release occurred without human-provided evidence.
- The protocol prescribes no release tool, command, or versioning scheme.

---

# 2.9 Sprint Completion

Before asking the human to complete, the LLM MUST present a completion packet: validation/verification results; completed/partial/deferred/deviated scope; the pushed branch and head commit (or exact handoff failure); PR status only when human-defined PR policy makes it relevant; `retro.md` and `key-learnings.md`; a recommendation to complete or force-complete with exceptions called out.

A sprint completes only when ALL hold:
- `validate_deliverable.sh` is logically passable, or failures are documented and explicitly human-accepted
- Branch push recorded in `sprint-manifest.yaml`, or failed/omitted push logged and human-accepted
- `verification-report.md`, `retro.md`, `key-learnings.md` exist
- The human says `Sprint complete` or `Force complete sprint`

Then the LLM records the declaration, sets manifest status `complete`, and reports final state without performing a release. With multiple active sprints the declaration applies only to the sprint it names (S6); if none is named, confirm before changing any status.
- `completionMode: normal` for `Sprint complete`; `forced` for `Force complete sprint`.
- `status: blocked` with explicit blockers when progress cannot continue.
- `status: cancelled` only when the human explicitly cancels.

## Cancelling a Sprint

Only the human cancels a sprint. The LLM may recommend it but cancels only on explicit human instruction naming the sprint (S6) and giving a reason.
- **How:** commit and push work worth keeping; call `update-sprint-status` with `status: cancelled` and the reason as `reason` (tool refuses without a reason); tool records `cancelledAt` and `cancellationReason`; LLM logs the instruction in `request-log.md`.
- **Effect:** cancelled sprints are no longer active and free capacity under `concurrency.maxActiveSprints` (S3).
- **Final:** `cancelled` is terminal; it cannot be completed or given another status, and a `complete` sprint cannot be cancelled.
- `cleanup-sprint` refuses to remove a cancelled sprint's worktree with uncommitted changes or commits on no remote.

## Worktree Cleanup

Remove worktrees only with `cleanup-sprint` (or `npm run sprint:cleanup`) from the main checkout; never `git worktree remove` by hand. It removes the worktree only when: the sprint is `complete` or `cancelled`; a complete sprint is merged (`origin/main`/`main` contains its planning directory; squash merges count; while the PR is open the worktree is kept, as the only local copy of planning artifacts); no uncommitted changes; no changes outside the merge (cancelled: no commits on no remote). `check-sprint-status` gives verdicts per finished sprint: safe to remove, keep until PR merges, keep because it holds work, or not in the index.

**Order after a PR merges:** (1) update main checkout (`git pull` on `main`); (2) `regenerate-sprint-index`; (3) `cleanup-sprint`; (4) optionally `archive-sprint` (moves to `planning/archive/<year>/sprint-<id>/`; refuses while the worktree holds unmerged work; `commit: true` commits exactly the moved paths (and knowledge base if changed) on the main checkout's current branch, never pushes, and refuses if other changes are staged; `auto-archive-sprints` with `commit: true` makes one batch commit).

**Unmerged cancelled/force-completed sprints:** push work worth keeping first.

**Forcing:** `cleanup-sprint` with `force` skips checks; use only after the human confirms the worktree work can be discarded, and record the decision in `request-log.md` before removal.

`planning/sprint-<id>/` remains as the permanent record; only `.worktrees/sprint-<id>/` is removed. Cleanup/archive act only on the sprint they name.

## 2.9.1 Learning Artifacts for Future Extraction

Write retrospective artifacts for reuse outside the conversation.

**Shared rules:** stable headings and IDs (never position as identity); atomic records (one claim/decision/lesson); link to request IDs, commits, validation output, or paths; separate fact from interpretation and recommendation; explicit nouns, not context-dependent pronouns; preserve disagreement and uncertainty; lowercase kebab-case tags and confidence `low|medium|high`; exclude secrets, credentials, personal data, unnecessary transcript; prefer concise repetition of essential context.

**`retro.md`** (see `documentation/reference/retro-template.md`): Outcome Summary; Observations `OBS-###` (Type: worked | friction | surprise | failure; Evidence; Observation; Interpretation; Impact); Partnership Review `PART-###` (Human contribution; LLM contribution; Handoff quality: effective | mixed | ineffective; Improvement); Follow-up Candidates `FOLLOW-###` (Rationale; Suggested owner: human | LLM | partnership; Priority; Related evidence).

**`key-learnings.md`** (see `documentation/reference/key-learnings-template.md`): Learning Records `LEARN-###` with Statement, Kind (process | technical | architecture | collaboration | tooling), Derived from, Applies when, Does not apply when, Recommended action, Confidence, Tags, Supersedes.

Do not copy the whole retro into key-learnings; promote only lessons likely to change a future decision. If no durable lesson exists, say so rather than inventing one.

---

### 2.10 Force Completion Override

If the human says `Force complete sprint`, the LLM may close the sprint even if `validate_deliverable.sh` would fail, tests are incomplete/failing, or the branch could not be pushed — as long as:
1. All known failures and gaps are documented under **Partial** or **Deferred** in `verification-report.md`.
2. Issues are recorded as atomic observations in `retro.md` and, when reusable, learning records in `key-learnings.md`.
3. Any failed/omitted push is recorded in `sprint-manifest.yaml` (links or publication fields) and `request-log.md`.

Unmet dependencies are listed. Force completion never authorizes a release.

---

# 3. Project-Wide Definition of Done (DoD)

A deliverable is Done only if:
- **Code quality:** adheres to project and `architecture.yaml` constraints; no TODOs or placeholder logic in production paths; stubs only in non-production paths or behind feature flags.
- **Testing:** tests for all new behavior (Jest for Node/TypeScript; stack-appropriate otherwise); external dependencies mocked; `npm test` must pass; test deferral requires explicit human approval.
- **Deployment artifacts (if applicable):** Dockerfile, Cloud Build YAML, Cloud Run configs, IaC; integrated with `validate_deliverable.sh`.
- **Documentation:** rationale, trade-offs, notes; LLM hints (`llm_prompt`) where beneficial.
- **Traceability:** all code changes trace to a sprint, a request ID in `request-log.md`, and intent-focused commits.

The human may explicitly accept missing/failing tests for a sprint; the gaps MUST then be listed under **Deferred** in `verification-report.md` and recorded as evidence-backed observations in `retro.md`.

---

# 4. Testing Standards

- Tests REQUIRED; Jest for Node/TypeScript, language-appropriate frameworks otherwise (pytest, go test)
- Tests live beside code or in `__tests__/`
- High coverage encouraged; external services mocked
- Tests MUST run as part of validation

---

# 5. Deliverable Types

Every sprint MUST produce at least one: code artifact, tests, deployment scripts, architecture documentation. All outputs MUST build, test, and integrate with the validation pipeline. Planning/Discovery sprints may be documentation-only; validation then lints, link-checks, and verifies structure.

---

# 6. Project Structure

```
deprecated/      # Historical reference only
examples/        # Useful templates
planning/        # Sprint artifacts (authoritative)
preview/         # Visionary, non-binding artifacts
infrastructure/  # IaC, Cloud Build, Terraform
src/
  apps/ common/ config/ services/ types/
```

---

# 7. Code Style Rules

- TypeScript by default for application/services code (follow a service's explicitly specified stack; scripts/infra stay in native formats)
- kebab-case filenames; PascalCase classes/interfaces; camelCase functions/variables; UPPER_SNAKE_CASE constants
- Logging: always use a logging facade if possible; `info` useful info, `error` errors, `debug` deep insight; log all network + filesystem operations with context

---

# 8. Error Handling & Events

- Strong try/catch discipline; graceful service shutdown
- Validate environment variables
- Use Pub/Sub for service communication
- Normalize external events to internal schema

---

# 9. Collaboration Roles

Responsibility domains, not rigid titles; a human or LLM may fill several, subject to the authority boundaries in Capabilities.
- **Human Sponsor:** frames outcomes and constraints; approves plans, scope changes, exceptions, completion, releases; supplies contextual judgment.
- **LLM Implementor:** produces plans and backlogs; implements approved work with traceability; creates coherent commits, validation evidence, completion handoff.
- **Architecture Partner:** analyzes cloud/platform design without silently overriding `architecture.yaml`; surfaces trade-offs; returns consequential architecture decisions to the human.
- **Quality Partner:** defines/evaluates acceptance criteria; distinguishes verified facts, accepted exceptions, unresolved risk.
- **Learning Partner:** converts evidence into atomic observations and reusable learnings; preserves uncertainty, applicability boundaries, provenance.

---

# 10. Sprint Lifecycle Summary

```
Frame Together → LLM Plan → Human Approve → LLM Implement + Commit
    ↳ Human-Defined PR Path: Human | LLM | Automation, at the approved time
    → Validate + Verify → Retro + Learn → Push Handoff
    → Human Complete → Human-Defined Release (optional)
```

Goals: high traceability, rigor, iterative improvement, explicit human authority, effective Human–LLM handoffs, extraction-ready organizational learning.

# End of AGENTS.md