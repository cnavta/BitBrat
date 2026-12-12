# BL-034 — Staging preparation (read-only)

**Date**: 2026-12-12 · **Request**: REQ-007 · **Result**: done (the settings list below is for the human; BL-035 is the human's step)

**No staging write was made.** Staging was read with `ssh -o ControlMaster=no -o ControlPath=none -o ConnectionAttempts=5 root@staging.bitbrat.lan` running `docker ps -a --format`, a read of `/proc/net/tcp`, and `ls` of two directories. `gcloud auth print-access-token >/dev/null; echo $?` printed `0`.

## 1. Host port for admin-ui
| Source | Result |
|---|---|
| `docker ps -a` published ports | 3001 to 3019 (one each, 19 ports), 3100, 4222, 5432, 6379, 8222, 9096 |
| `/proc/net/tcp` listeners (the host has no `ss`) | 22, 3001 to 3019, 3100, 4222, 5432, 6379, 8222, 9096; nothing else |
| oauth-flow | host port **3001** (`0.0.0.0:3001->3000`), unchanged since BL-001 and BL-002; no container publishes 80 or 443, so the scheme stays `http` |

**Proposed pinned port: `ADMIN_UI_HOST_PORT=3020`**, the lowest free port above the block 3001 to 3019. How `PortManager` treats it (`tools/brat/src/orchestration/docker/port-manager.ts`): a `<SERVICE>_HOST_PORT` value found in the environment is an **explicit** assignment, made in a first pass and added to the used set before any automatic assignment, so no other service can be given it, including on `--all`. Without the key, `admin-ui.compose.yaml` falls back to `${ADMIN_UI_HOST_PORT:-3001}`, which is oauth-flow's port; the pin is therefore required, not optional. The human may pick another free port; every URL below uses `<P>` = 3020.

## 2. Deploy set compared with staging
`resolveServices(loadArchitecture(...))` from this worktree (run read-only with ts-node), filtered on `active` as `bit deploy --all` does:
- **20 active services**: `admin-ui`, `api-gateway`, `auth`, `claim-check`, `context-pack`, `disposition-service`, `event-router`, `event-stream-analyzer`, `image-gen-mcp`, `ingress-egress`, `llm-bot`, `oauth-flow`, `persistence`, `query-analyzer`, `reflex`, `scheduler`, `state-engine`, `story-engine-mcp`, `tool-orchestrator`, `utility`. Inactive (never deployed): `obs-mcp`, `tool-gateway`.
- **Staging runs 26 containers**: the 19 services above except `admin-ui`, plus seven infrastructure containers that are not architecture services (`loki`, `nats`, `nats-box`, `ollama`, `postgres`, `promtail`, `redis`). One more is exited (`bitbrat-base`, build only).
- **Difference: `admin-ui` is the only service the deploy would add.** `tool-orchestrator` and `oauth-flow` would be recreated with changed code (BL-042, BL-037). All 26 had been up 2 days when read, so nothing was deployed since BL-001.

Counts of the 26: 22 healthy, 1 unhealthy (`context-pack`, known since Sprint 70), 3 with no health check (`nats-box`, `promtail`, `ollama`).

**Correction to BL-001.** `bl-001-baseline.md` said 25 running; the correct number is 26 (the same containers, the same states). It is corrected in that file.

## 3. Does a deploy apply `migrations/*.sql`? No
Read from the code of this worktree, and checked on the host:
- `filesToSync` in `tools/brat/src/orchestration/docker/orchestrator.ts` lists `infrastructure/postgres` but **not** the top-level `migrations/`; `/opt/bitbrat-staging/migrations` does not exist on the host (only the old `infrastructure/postgres/migrations` does).
- `docker-compose.staging.yaml` mounts only `../postgres/init` into `/docker-entrypoint-initdb.d`, which the Postgres image runs only when the data volume is first created.
- No non-test TypeScript file under `src/` matches `migrations/`, `apply_migration`, a `readdirSync` of a migrations directory or a quoted `.sql` file name (one `grep -rlE`, no hits); `tools/brat/src/seeding/verify-schema.ts` only prints advice and is used only by the seed writer.

Consequence for the order: **migration 036 is never applied by a deploy and a deploy never needs it.** It is applied by hand (`docker exec -i bitbrat-staging-postgres-1 psql -U bitbrat -d bitbrat -v ON_ERROR_STOP=1 < migrations/036-….sql`, dry run first inside `BEGIN … ROLLBACK`, BL-036). The backlog order holds: BL-042 (first deploy: BL-009 to BL-011, which do not touch namespaces) → BL-036 (dry run, then apply if exactly the two Tavily rows) → BL-037 (deploy with BL-027 to BL-029).

## 4. Local copies of ignored files (nothing read)
| Copy | Method | Result |
|---|---|---|
| `.secure.staging/.env` (main checkout → worktree) | `cp -p`, `cmp` | identical |
| `.secure.staging/gcp-credentials.json` | `cp -p`, `cmp` | identical |
| `env/staging/` (22 files plus one hidden example file) | `cp -pR`, `diff -rq` | identical |

All are git-ignored (`.secure.staging/.gitignore` has `*`; `.git/info/exclude` has `/env/staging/`). The overlays were not in the worktree and a deploy resolves overlays from the checkout that runs it; without them it would drop the flags the main checkout carries. **These are copies**: a later edit in the main checkout does not reach the worktree.

## 5. What the deploy already resolves, and what is missing
Run through the deploy's own `EnvironmentResolver` for `staging`, printing only non-secret values (the two secrets and `DATABASE_URL` only as present or absent):

| Name | Effective on staging | Needed from the human? |
|---|---|---|
| `TOOL_ORCHESTRATOR_URL` | `http://tool-orchestrator.bitbrat.local:3000` (set in three overlays in two forms: `…/mcp` in `global.yaml`, no suffix in `llm-bot.yaml` and `reflex.yaml`; the effective value is the no-suffix form). `orchestratorBase` reduces all forms to the same base (checked for this value, the `…/mcp` form and a trailing slash). | no |
| `DATABASE_URL` | resolves (built from `POSTGRES_HOST`, `POSTGRES_DB`, `POSTGRES_PORT`, secret password) | no |
| `MCP_AUTH_TOKEN` | resolves (from `.secure.staging/.env`) | no |
| `OAUTH_FLOW_HOST_PORT` | 3001 (`global.yaml` also sets `'3008'`; `oauth-flow.yaml` overrides it) | no (a stale duplicate; not changed) |
| `LLM_BOT_URL` | **unset** | **yes** (required at startup) |
| `ADMIN_UI_ENVIRONMENT`, `ADMIN_UI_PUBLIC_URL`, `ADMIN_UI_HOST_PORT`, `ADMIN_UI_OPERATORS` | unset, in no overlay | **yes** |
| `ADMIN_UI_SESSION_SECRET` | not in `.secure.staging/.env` (count 0) | **yes** (secret; required at startup) |
| `OPERATOR_LOGIN_SECRET` | not in `.secure.staging/.env` (count 0) | later, with BL-030/BL-031 |
| `OAUTH_FLOW_PUBLIC_URL`, `OPERATOR_LOGIN_REDIRECT_BASE`, `OPERATOR_LOGIN_CLIENTS` | unset | later, with BL-030/BL-031 |

### Keys for BL-035
Suggested file `env/staging/admin-ui.yaml` in the sprint worktree (any name works: every `*.yaml` in `env/staging` is pooled; the names below are used nowhere else):

```yaml
ADMIN_UI_HOST_PORT: 3020
ADMIN_UI_ENVIRONMENT: staging
ADMIN_UI_PUBLIC_URL: "http://staging.bitbrat.lan:3020"
LLM_BOT_URL: "http://llm-bot.bitbrat.local:3000"
ADMIN_UI_OPERATORS: "twitch:91960688"
```
Added later, when BL-030 and BL-031 are going to be deployed:
```yaml
OAUTH_FLOW_PUBLIC_URL: "http://staging.bitbrat.lan:3001"
OPERATOR_LOGIN_REDIRECT_BASE: "http://staging.bitbrat.lan:3001"
OPERATOR_LOGIN_CLIENTS: "admin-ui=http://staging.bitbrat.lan:3020/auth/callback"
```
Secrets, in the worktree's `.secure.staging/.env` (never read or printed by the agent): `ADMIN_UI_SESSION_SECRET` now; `OPERATOR_LOGIN_SECRET` later. One command that writes a random value without showing it: `printf '\nADMIN_UI_SESSION_SECRET=%s\n' "$(openssl rand -hex 32)" >> .secure.staging/.env`.

`LLM_BOT_URL` uses the `.bitbrat.local` alias, as `TOOL_ORCHESTRATOR_URL` does on staging (`llm-bot.compose.yaml` declares the alias; llm-bot listens on 3000 inside the network). Reachability from the admin-ui container is not proven until BL-019.

## 6. Other things found
- `docker-compose.staging.yaml` (the base for `--context staging`) is **stale**: 21 services, without `tool-orchestrator`, `claim-check`, `event-stream-analyzer` or `admin-ui`. Those first three run on staging anyway, because `DockerComposeStrategy.execute` and `deployAll` merge `infrastructure/docker-compose/services/<name>.compose.yaml` into a temporary compose file. `admin-ui.compose.yaml` exists, so it should deploy the same way. This is established by reading and by what staging runs; it is proven by the first admin-ui deploy (BL-042).
- This worktree has the Sprint 74 deploy code (single-service deploys keep ports, `--dry-run` writes nothing remotely).
- `admin-ui.compose.yaml` publishes `${ADMIN_UI_HOST_PORT:-3001}:3000`, passes the seven required settings in `environment`, and gets every other overlay key through `env_file: .env.brat`.

## Verification
| Check | Result |
|---|---|
| `ssh root@staging.bitbrat.lan docker ps -a --format …` (read-only) | 27 rows: 26 up, 1 exited |
| `gcloud auth print-access-token >/dev/null; echo $?` | 0 |
| `cmp` of both secure files, `diff -rq` of `env/staging` | identical |
| `git status` after the copies | clean (nothing from the copies is visible to git) |

**Correction (2026-12-12, REQ-009)**: the pinned port `3020` above is wrong after the human's `--all` deploy of that day. The automatically assigned block is now 3001 to 3026 (event-router holds 3020) and admin-ui was given 3027, which is free on the host. Use `ADMIN_UI_HOST_PORT: 3027`, `ADMIN_UI_PUBLIC_URL: "http://staging.bitbrat.lan:3027"` and `OPERATOR_LOGIN_CLIENTS: "admin-ui=http://staging.bitbrat.lan:3027/auth/callback"`. The snapshot in section 1 (ports 3001 to 3019) was true when taken; it did not hold after the deploy, so re-read the ports before pinning.
