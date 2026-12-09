# BL-018: staging end-to-end validation

Target: `staging` (`ssh://root@staging.bitbrat.lan`, remote directory `/opt/bitbrat-staging`, project `bitbrat-staging`).
Deploying checkout: this worktree, branch `feature/sprint-74-825vr9-sprint-74-follow-up-items-from`.
Confirmed steps (D11, REQ-004): one `--all --loki` deploy, `docker stop`/`docker start` of utility, scheduler and story-engine-mcp, one single-service deploy of utility, one `--dry-run` deploy, about three `@BitBrat` chat messages. Nothing else was written to staging.

All times are UTC, read from `date -u` or from the tools' own output. No value of a secret was read or printed; environment entries were compared by name only.

## Status

| # | Scenario | Result |
|---|----------|--------|
| S4 | `--dry-run` against staging | **Pass** (2026-12-09T04:00Z) |
| S8 | Dev MCP from a worktree without `dist/` | Connects: **pass**. `message.send` round trip: **not run yet** (after S1) |
| S1 | `--all` deploy of the sprint head | **Not run yet**: waiting for the human's `gcloud auth login` |
| S2 | `docker stop` + `docker start` of three Bits | Not run yet (needs S1) |
| S3 | Single-service deploy of utility | Not run yet (needs S1) |
| S5 | Tool-argument check | Not run yet (needs S1) |
| S6 | `tool_registry.*` log entries | Not run yet (needs S1) |
| S7 | llm-bot request without registry lookups | Not run yet (needs S1) |

## Preparation (read-only)

| Check | Result |
|-------|--------|
| `.secure.staging/.env`, `.secure.staging/gcp-credentials.json` | Present in this worktree; `cmp` against the main checkout's files: identical. Not read. |
| `env/staging/` | 22 files; `diff -rq` against the main checkout's `env/staging`: no difference. |
| SSH | PATH wrappers `ssh` (`ControlMaster=no`, `ControlPath=none`, `ConnectionAttempts=5`, `ServerAliveInterval=15`, `ServerAliveCountMax=8`) and `scp -S <wrapper>`; six connections in a row succeeded. |
| Staging context in `architecture.yaml` | host `ssh://root@staging.bitbrat.lan`, `remoteDir: /opt/bitbrat-staging`, overlay `env/staging`, secure path `.secure.staging`, pre-deploy hook `.brat/hooks/staging/pre-deploy-gcp-auth.sh`. |
| Environment entries the deploy would write | 165 names resolved from this worktree; the remote `.env.brat` has 172. The 7 names only on the remote are `*_HOST_PORT` entries (api-gateway, claim-check, context-pack, event-router, event-stream-analyzer, tool-orchestrator, utility), which the deploy adds from its port assignment. No name is only local. `POSTGRES_PASSWORD` is in both. |
| `gcloud auth print-access-token` (local) | **exit 1**: "Reauthentication failed. cannot prompt during non-interactive execution." The staging host has no `gcloud`, so the pre-deploy hook needs the token that `brat` generates locally; without it the hook exits 1 and the deploy stops. The human has to run `gcloud auth login`. |

State before any step (2026-12-09T03:59:56Z): 27 containers of the Sprint 73 deploy, 26 running and `bitbrat-base` exited (as designed), all started 2026-12-08T00:46:30Z–00:46:52Z; service images created 2026-12-08T00:40:34Z (host local time 2026-12-07 19:40:34).

## S4: `--dry-run` leaves staging unchanged: pass

Command: `npm run brat -- bit deploy --all --loki --context staging --dry-run`, 2026-12-09T04:00:24Z to 04:00:26Z, exit 0.

| Compared before and after | Result |
|---------------------------|--------|
| Remote listing of `/opt/bitbrat-staging` (`find` + `stat`: modification time, size, type, path of every file and directory, `node_modules` and `.git` pruned) | 3015 entries, byte-identical listings (`cmp`). Newest modification time stays 2026-12-08T00:34:51Z. |
| Containers (`docker inspect`: status, start time, creation time, image id) | 27 lines identical (`diff`). |
| Images `bitbrat-staging-*` | Unchanged (ids and creation times as before). |
| Local worktree | No file newer than the marker taken before the run; `.env.brat` not written; the temporary merged compose file written and removed. |

What the run printed for the remote side: "Would sync … `.brat/hooks/`", "Would run pre-deploy hook", "Would transfer secure file", "Would transfer … `.docker-compose.merged.yaml`", "Would write env file", "Would remove on … before syncing", "Would sync 20 path(s)", "Would copy the GCP ADC key". No access token was generated.

Observations, not changed:
- For the compose commands the dry run prints `[brat:docker] Executing remotely: ssh …` and ends with "Deployment complete: 19 succeeded, 0 failed", with no dry-run marker on those lines. Nothing ran (the comparison above, and the whole run took 2 s), but the wording reads as if it had.
- Every `architecture.yaml` load prints `"unresolved":["POSTGRES_PASSWORD"]`. The name is among the entries the deploy writes (see Preparation), so the notice comes from the load-time interpolation, not from a missing value.

## S8: dev MCP through the launcher: connection part pass

Client: a stdio JSON-RPC client that starts `node tools/brat/bin/dev-mcp.js --context staging` the way an MCP client does, with the token taken from `.mcp.json` (never printed), then `initialize` and `tools/list`.

| Case | Result |
|------|--------|
| This worktree with its build | server `brat-dev-mcp` 1.0.0, connected after 900 ms, 18 tools, 0 non-protocol stdout lines, exit 0 |
| This worktree with `dist/` moved aside (then restored) | launcher note on stderr: "No build in <worktree>; using the build in /Users/…/BitBratPlatform. Tools run that checkout's code."; connected after 754 ms, 17 tools (the main checkout's build is from 2026-11-30), 0 non-protocol stdout lines, exit 0 |

The `message.send` round trip from the case without `dist/` is run after S1.
