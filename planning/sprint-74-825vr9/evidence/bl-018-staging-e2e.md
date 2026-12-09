# BL-018: staging end-to-end validation

Target: `staging` (`ssh://root@staging.bitbrat.lan`, remote directory `/opt/bitbrat-staging`, project `bitbrat-staging`).
Deploying checkout: this worktree, branch `feature/sprint-74-825vr9-sprint-74-follow-up-items-from`.
Confirmed steps (D11, REQ-004): one `--all --loki` deploy, `docker stop`/`docker start` of utility, scheduler and story-engine-mcp, one single-service deploy of utility, one `--dry-run` deploy, about three `@BitBrat` chat messages. Nothing else was written to staging.

All times are UTC, read from `date -u` or from the tools' own output. No value of a secret was read or printed; environment entries were compared by name only.

## Result

| # | Scenario | Result |
|---|----------|--------|
| S1 | `--all` deploy of the sprint head | **Pass, with a gap**: run by the human (REQ-005); deployed code verified; the deploy's own output, duration and stop-phase time were not recorded |
| S2 | `docker stop` + `docker start` of three Bits | **Pass**: 0.17–0.24 s, exit code 0, `bit.stopped` recorded, tools reactivated |
| S3 | Single-service deploy of utility | **Pass after a fix**: first attempt failed on a fourth defect (network name), fixed with tests; second attempt recreated only utility |
| S4 | `--dry-run` against staging | **Pass** |
| S5 | Tool-argument check | **Pass**: exit 0, `toolArgsKeys` on the namespace path for the correlationId |
| S6 | `tool_registry.*` log entries | **Pass**: 36,981 entries with a string `msg`, none as a character map; found by a Loki message query |
| S7 | llm-bot request without registry lookups | **Pass**: 0 lookup lines; the reply used the tool argument |
| S8 | Dev MCP from a worktree without `dist/` | **Pass**: connects, `message.send` round trip answered |

Chat messages sent: 2 (S5 and S8).

## Preparation (read-only, 2026-12-09T03:57Z–04:00Z)

| Check | Result |
|-------|--------|
| `.secure.staging/.env`, `.secure.staging/gcp-credentials.json` | Present in this worktree; `cmp` against the main checkout's files: identical (again on 2026-12-09T20:49Z). Not read. |
| `env/staging/` | 22 files; `diff -rq` against the main checkout's `env/staging`: no difference (again on 2026-12-09T20:49Z). No overlay was changed in this sprint. |
| SSH | PATH wrappers `ssh` (`ControlMaster=no`, `ControlPath=none`, `ConnectionAttempts=5`, `ServerAliveInterval=15`, `ServerAliveCountMax=8`) and `scp -S <wrapper>`. |
| Environment entries the deploy would write | 165 names resolved from this worktree; the remote `.env.brat` had 172. The 7 names only on the remote are `*_HOST_PORT` entries, which the deploy adds from its port assignment. `POSTGRES_PASSWORD` is in both. |
| `gcloud auth print-access-token` (local) | exit 1 before 2026-12-09T04:00Z (interactive sign-in needed); the staging host has no `gcloud`, so the pre-deploy hook depends on the local token. Two terminals opened for the sign-in timed out. exit 0 on 2026-12-09T20:48Z after the human signed in (REQ-005). |

State before any step (2026-12-09T03:59:56Z): 27 containers of the Sprint 73 deploy, started 2026-12-08T00:46:30Z–00:46:52Z.

## S4: `--dry-run` leaves staging unchanged: pass

Command: `npm run brat -- bit deploy --all --loki --context staging --dry-run`, 2026-12-09T04:00:24Z to 04:00:26Z, exit 0.

| Compared before and after | Result |
|---------------------------|--------|
| Remote listing of `/opt/bitbrat-staging` (`find` + `stat`: modification time, size, type, path of every file and directory, `node_modules` and `.git` pruned) | 3015 entries, byte-identical listings (`cmp`). Newest modification time stays 2026-12-08T00:34:51Z. |
| Containers (`docker inspect`: status, start time, creation time, image id) | 27 lines identical (`diff`). |
| Images `bitbrat-staging-*` | Unchanged. |
| Local worktree | No file newer than the marker taken before the run; `.env.brat` not written; the temporary merged compose file written and removed. |

No access token was generated. Observations, not changed:
- For the compose commands the dry run prints `[brat:docker] Executing remotely: ssh …` and ends with "Deployment complete: 19 succeeded, 0 failed", with no dry-run marker on those lines. Nothing ran, but the wording reads as if it had.
- Every `architecture.yaml` load prints `"unresolved":["POSTGRES_PASSWORD"]`; the name is among the entries the deploy writes, so the notice comes from the load-time interpolation.

## S1: the `--all` deploy: run by the human

The human ran the deploy after signing in ("We added the gcp creds and redeployed to staging", REQ-005). The LLM ran no `--all` deploy. Verified afterwards, read-only (2026-12-09T20:48Z–20:50Z):

| Check | Result |
|-------|--------|
| Source on the host equals this worktree | sha256 of 1121 files on the host (`src`, `tools`, `infrastructure/docker-compose`, `architecture.yaml`, `package.json`, `package-lock.json`, `Dockerfile.service`): 1119 identical to this worktree's; the other two are generated `.env.brat` copies that exist only on the host. No tracked file under `src` or `tools` is missing on the host. File times on the host match this worktree's. |
| Images | 19 `bitbrat-staging-*` service images built 2026-12-09T18:59:30Z. |
| Containers | All 27 created 2026-12-09T19:04:21Z–19:04:41Z; 26 running, `bitbrat-base` exited with code 0 (build-only, as designed). |
| Code inside the containers | `base_server.shutdown.complete` is in `/workspace/dist/common/base-server.js` of utility, scheduler, story-engine-mcp, tool-orchestrator and llm-bot; tool-orchestrator's entry file contains `toolArgsKeys` (4 places) and the namespace tool-count warning. |
| Registry | 259 tools, all `active`. |

Not available: the deploy's output. Its duration, the "n succeeded" line and the stop-phase duration were not recorded, and Docker's event history for the period returned nothing. The stop phase of this deploy stopped Sprint 73 containers, so it could not have shown the BL-003 improvement in any case; S2 and S3 measure it on Sprint 74 containers.

`context-pack` reports `unhealthy` (health URL answers 404). That is the state recorded since Sprint 70; it is not caused by this sprint.

## S2: `docker stop` and `docker start` of three Bits: pass

Timing is taken on the staging host around `docker stop` (from `/proc/uptime`), so SSH latency is excluded. Before this sprint every stop took 10 s and ended in SIGKILL (exit 137).

| Bit | `docker stop` at | Seconds | `docker stop` rc | Container exit code | `close()` duration (`base_server.shutdown.complete`) | tool-orchestrator on stop | Registry after stop | After `docker start` |
|-----|------------------|---------|------------------|---------------------|------------------------------------------------------|---------------------------|---------------------|----------------------|
| utility | 20:50:52Z | 0.20 | 0 | 0 | 24 ms, `code: 0` | `stopped_received` (`graceful: true`), `tools_deprecated` 25, `bit_stopped` | 25 `deprecated` | started 20:51:00Z; `started_received`, `restart_detected`, `tools_reactivated` 25 at 20:51:01Z; 25 `active` |
| scheduler | 20:51:18Z | 0.24 | 0 | 0 | 18 ms, `code: 0` | `stopped_received`, `tools_deprecated` 16, `bit_stopped` | 16 `deprecated` | started 20:51:22Z; `tools_reactivated` 16 at 20:51:23Z; 16 `active` |
| story-engine-mcp | 20:51:34Z | 0.17 | 0 | 0 | 15 ms, `code: 0` | `stopped_received`, `tools_deprecated` 16, `bit_stopped` | 16 `deprecated` | started 20:51:39Z; `tools_reactivated` 16 at 20:51:39Z; 16 `active` |

Each Bit logged, in order: `base_server.shutdown.start` (`reason: signal:SIGTERM`), the publish of `internal.bit.stopped.v1`, the resource shutdowns, `base_server.http.closed` (`graceful: true`), `base_server.shutdown.complete`. No `base_server.shutdown.timeout` or `.error` line exists in any container since the deploy.

**`BIT_SHUTDOWN_TIMEOUT_MS`**: the default of 8 s is confirmed. Real `close()` took 15–24 ms on three Bits, and the default stays below Docker's 10 s grace period. No adjustment.

**Stop phase of a full deploy**: not measured (see S1). With 19 Bits at about 0.2 s each instead of 10 s each, the 4–5 minute stop phase should shrink to seconds; the next `--all` deploy will show it.

## S3: single-service deploy of utility: pass after a fix

**Attempt 1**, `npm run brat -- bit deploy utility --context staging`, 20:52:06Z–20:52:17Z, exit 1. The three BL-004 defects were gone (the compose file was transferred, the base image and the service image built on the host), then `docker compose up` answered:

    network bitbrat-network declared as external, but could not be found

All 27 containers were unchanged afterwards (`diff` of status, start time, creation time and image id). The remote and local temporary compose files were removed.

**Cause**: a fourth defect on the same path. The minimal compose file declared the external network with the compose key as its name (`bitbrat-network`). The staging base file declares that key with `name: bitbrat-staging-network`, and an external network is looked up by its Docker name. The BL-004 test fixture already had the staging form, but its assertion had been written to the wrong value (`name: 'bitbrat-network'`), so the test confirmed the defect.

**Fix** (`docker-compose-strategy.ts`): the minimal file takes the network's declared `name` from the base file and falls back to the key. Tests in `docker-compose-strategy-single-service-remote.spec.ts`: the wrong assertion corrected, plus three cases (declared name used and the service still refers to the key; key used when no name is declared; the real `docker-compose.staging.yaml` of the repository as the base file). 16 of 16 pass; 4 fail on the committed strategy. `tsc`, ESLint and the 16 orchestration suites pass.

**Attempt 2**, same command, 20:54:09Z–20:54:18Z, exit 0, "[utility] ✓ Deployment succeeded (7710ms)", "Using external network: bitbrat-staging-network (compose key: bitbrat-network)".

| Check | Result |
|-------|--------|
| Containers compared before and after | Only `bitbrat-staging-utility-1` differs (created and started 20:54:18Z, new image id). 26 of 27 lines identical: every other container kept its start time. |
| Host port | `3020/tcp -> 0.0.0.0:3018`, the same as before the deploy (port kept). |
| Network and health | `bitbrat-staging-network`; `healthy`. |
| Old container | Stopped gracefully: tool-orchestrator logged `stopped_received` at 20:54:18.424Z, then `started_received`, `restart_detected` and `tools_reactivated` 25 at 20:54:19Z. Registry: 25 `active`. |
| Temporary compose file on the host | None left. |

The retry is the same confirmed step (one utility redeploy); the first attempt changed no container.

## S5: tool-argument check: pass

`node tools/staging-check/tool-args-check.js --context staging --verify-logs`, 20:54:35Z, exit 0. The gateway URL came from the context (`ws://staging.bitbrat.lan:3003/ws/v1`); the token came from `.mcp.json` and is not in the output.

- correlationId `84671e10-11ad-47bc-aca3-0ba46261c472`; reply after 7307 ms, 101 characters, names the counter `staging-check-probe`.
- tool-orchestrator, same correlationId: `mcp_server.tool_execution_via_namespace_endpoint`, `toolId: mcp:counter.get`, `hasArgs: true`, `toolArgsKeys: ["key","name","scopeType","scopeValue"]`.

On 2026-12-08, with Sprint 73 code, the same check ended with exit 4 (no `toolArgsKeys` on that event).

## S6: `tool_registry.*` log entries: pass

tool-orchestrator log since its start (19:04:28Z), read 20:55Z:

- 36,981 lines with `"msg":"tool_registry.…"` in 12 distinct messages (`get_tool`, `update_tool`, `tool_updated`, `update_health`, `health_updated`, `query_tools`, `query_tools_result`, …), each with named context fields, for example `{"msg":"tool_registry.query_tools_result","totalFound":259,"afterRbacFilter":259}`.
- 0 lines with character-map keys (`"0":"x","1":"y"`).
- Loki: `{service="tool-orchestrator"} |= "tool_registry.query_tools_result"` returns the entries; `{service="tool-orchestrator"} | json | msg=~"tool_registry.*"` counts 18,704 in the last hour.

Observation: 2 lines since the start have an object as `msg` (`eventType: tool.invocation` and `event: tool_gateway.tool_execution_success`), one pair per tool execution. They come from the four calls in `modules/gateway/tool-gateway.ts` that pass an object variable as the only argument, listed for a human decision in BL-008. Not changed.

## S7: llm-bot request without registry lookups: pass

llm-bot log since its start (19:04:31Z), read 20:55Z: `prepareToolsForLlm.complete` 1 (42 tools, `withSchema: 42`), and 0 lines each for `schema_fallback`, `schema_injected`, `fallback_to_dot_format`, `schema_fetch_failed`, `name_mapping_fallback` and `platform_tool_registry`. Baseline with Sprint 73 code: 168 `schema_fallback` lines for 4 requests.

For the S5 correlationId: tool call `mcp_utility_counter_get` succeeded in 225 ms; the reply reads "The counter `staging-check-probe` is currently `0`." with the key built from the argument; `llm_bot.processed` status `OK`.

No tool-count warning was logged by llm-bot or tool-orchestrator, as expected at the default threshold of 100 (llm-bot has 42 tools).

## S8: dev MCP through the launcher without `dist/`: pass

Client: a stdio JSON-RPC client that starts `node tools/brat/bin/dev-mcp.js --context staging` the way an MCP client does, with the token taken from `.mcp.json` (never printed).

| Case | Result |
|------|--------|
| This worktree with its build (between 04:00Z and 04:03Z) | server `brat-dev-mcp` 1.0.0, connected after 900 ms, 18 tools, 0 non-protocol stdout lines, exit 0 |
| `dist/` moved aside, connection only (between 04:00Z and 04:03Z) | launcher note on stderr: "No build in <worktree>; using the build in /Users/…/BitBratPlatform. Tools run that checkout's code."; connected after 754 ms, 17 tools (the main checkout's build is from 2026-11-30), 0 non-protocol lines, exit 0 |
| `dist/` moved aside, `message.send` round trip (20:56:01Z) | connected after 824 ms; `message.send` with "@BitBrat please reply with the single word pong": `status: success`, correlationId `68507b37f8a30180e603b3d7874d30f1`, `response.type: chat.message.received`, 4170 ms; 0 non-protocol lines, exit 0. llm-bot for that correlationId: `llm_call.finish` with `responsePreview: "pong"`, `llm_bot.processed` status `OK` |

`dist/` was restored after each run. The human's `.mcp.json` still names the old `npm run brat` command (D6); a Claude Code session uses the launcher once that entry is changed.

## Staging end state (2026-12-09T20:56:15Z)

- 27 containers: 26 running, `bitbrat-base` exited (0). Health: all Bits `healthy` except `context-pack` (`unhealthy` since Sprint 70, see S1). scheduler and story-engine-mcp run since 20:51Z, utility since 20:54:18Z, everything else since the human's deploy at 19:04Z.
- Code: the sprint head. The synced `tools/` directory on the host includes the network-name fix (it is in `brat`, not in service code). The utility image was rebuilt at 20:54Z from the same service source; the other images are those of the 18:59Z build.
- Registry: utility 25, scheduler 16, story-engine-mcp 16 tools `active`.
- llm-bot processed 2 requests since its start, both `OK`.
- No overlay, flag, migration or database row was changed by the LLM. No file was left on the host.
- The api-gateway is published on host port 3003 since the 19:04Z deploy (3021 after the Sprint 73 deploy); tools that resolve the URL from the context follow it.
