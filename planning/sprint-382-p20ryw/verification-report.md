# Verification Report – sprint-382-p20ryw

**Goal**: get obs-mcp running on staging, its tools registered, and the OBS reflexes working end to end.
**Result**: all 7 backlog items `done`. obs-mcp runs `f8d0ed32` on staging and is healthy. tool-orchestrator is connected. The 5 OBS reflexes call `mcp:obs-*` tools, and `!quack` ran `mcp:obs-trigger-media-input-action` successfully. Two follow-ups were found and left for later sprints (see Deferred / Not in scope).

## Validation

| Check | Result | Evidence |
|---|---|---|
| `npm run build` | pass | validate_deliverable.sh, 2026-12-22 |
| `brat config validate` | pass | validate_deliverable.sh |
| ESLint | pass: 4 accepted baseline errors (same as sprint 381), 0 new | validate_deliverable.sh |
| obs-mcp health check rule | pass | validate_deliverable.sh |
| Orchestrator suites (BL-007) | pass: 10 suites, 114 tests, 2 skipped | REQ-010, validate_deliverable.sh |
| Full Jest | pass: 589 suites / 7103 tests passed, 38 suites / 317 tests skipped, 42 todo, 0 failed; no working-tree residue | full run 2026-12-22 on the BL-007 code (committed unchanged as 6f5686e6) |
| Staging dry run `bit deploy obs-mcp --context staging --dry-run` | pass: plans `pull obs-mcp` between build and up; nothing changed on staging | REQ-010, validate_deliverable.sh `--staging-dry-run` |

`validate_deliverable.sh --quick --staging-dry-run`: 6 passed, 0 failed. AGENTS.md 2.6 local runtime/health steps are replaced by the staging checks below (staging is the runtime target).

## Backlog reconciliation

| Item | Status | Acceptance verified by |
|---|---|---|
| BL-001 health check on `/mcp` | done | commit 027d5b9d; f8d0ed32 run locally: right token exit 0, wrong token 1, nothing listening 1 |
| BL-002 staging runs f8d0ed32, healthy | done | `docker inspect`: image `sha256:f8d0ed32…`, healthy (REQ-004, REQ-011) |
| BL-003 tools register per namespace mapping | done | `connected` 20:27:31Z, 0 `connect_error` after; 27 rows `automation/stream` then 28 after the human added media-input-action (99 in `unassigned/obs-mcp` by human design, REQ-005; staging count 2026-12-22); llm-bot uses chat/* only |
| BL-004 5 reflex rows renamed | done | backup `reflexes_backup_s382` (5 rows), UPDATE 5, 0 rows with `mcp_obs-` |
| BL-005 end-to-end reflex | done | `!quack`, correlation `a3a6bacffffb68b65ba72d875c59d531`: reflex success → tool-orchestrator `rest_api.tool_execution.success` (159 ms, obs-mcp) |
| BL-006 404 is unhealthy | done | commit 778df8a4; 56b3cb75 fails, f8d0ed32 passes, live staging passes |
| BL-007 deploy pulls prebuilt images | done | commit 6f5686e6; 8 new tests; human's staging deploy logged `Pulling prebuilt image(s): obs-mcp` → `Pulled` |

No `blocked`, `deferred` or `cancelled` items.

## Completed

- obs-mcp health check: `GET /mcp` with bearer token; unhealthy on 401, 404, 5xx, timeout, no connection.
- obs-mcp `f8d0ed32` deployed on staging, healthy, connected to OBS (`joepc.lan:4455`) since 2026-12-22T00:50Z.
- `automation/stream` maps the human-selected OBS tools (scene, source, stream, hotkey-by-name, media-input-action); its description was updated by the human (cfcdb7c0).
- Reflex rows `reflex-obs-fail`, `reflex-obs-biff`, `reflex-obs-powned`, `reflex-1787020618905-qo4yiw6`, `reflex-1787262508147-w6t3bek` call `mcp:obs-*`.
- `brat bit deploy` pulls Bits that use a prebuilt image (`image:` and no `entry`) before `up`.

## Partial

- **BL-003, "connect without restart"**: tool-orchestrator was restarted by the human's deploy (20:27:08Z) before the connect at 20:27:31Z. Registry rows created at 16:30Z suggest an earlier retry had already connected, but that container's logs were gone.
- **BL-005, visible effect**: the LLM has no screen access; the OBS-side effect of `!quack` was not observed by the LLM.
- **BL-007, new image replacing an old one**: registry `latest` did not change during the sprint, so the deploy pulled the same digest. The pull step and its success are proven; replacing an old build is not yet observed.

## Deferred / Not in scope

Recorded as follow-up candidates in retro.md (the human did not ask for them in this sprint, so they are not backlog items):
- `POST /v1/tools/:tool` (tool-orchestrator) and `ToolGateway.execute` apply no namespace gate: the 99 OBS tools in `unassigned/obs-mcp` are hidden from MCP listings but callable by registry ID with the MCP auth token.
- Pre-deploy hook prints `bitbrat-dev` while the image registry project is `bitbrat-local` (message only).

## Deviations

- **No execution-plan.md and no approved plan before coding**: the human gave a numbered task list (REQ-002), which was used as the plan; backlog items were written up at completion from that list and later requests.
- **Scope added during the sprint by the human**: BL-006 (REQ-008) and BL-007 (REQ-010).
- **Staging writes**: the deploys were run by the human. The LLM wrote to staging only once: the BL-004 reflex backup and update (REQ-007), after a rolled-back dry run.
- **Runtime target**: staging instead of agent-dev, per standing human direction.
