# BitBrat Rapid Administration Tool (brat)

`brat` is the primary CLI tool for managing the BitBrat Platform. It simplifies common tasks such as environment validation, service bootstrapping, deployment, and infrastructure management.

## Installation

`brat` is included with the BitBrat Platform repository. To use it, ensure you have installed the project dependencies:

```bash
npm install
```

## Usage

You can run `brat` commands using `npm run brat`:

```bash
npm run brat -- <command> [options]
```

*(Note: Use `--` to pass arguments through npm to the underlying script)*

## Global Flags

- `--env <name>`: Specify the environment (e.g., `local`, `dev`, `prod`). Can also be set via `BITBRAT_ENV`.
- `--project-id <id>`: Override the cloud project ID.
- `--region <name>`: Override the cloud region.
- `--dry-run`: Preview changes without applying them.
- `--json`: Output results in JSON format.

## Core Commands

### Setup & Interaction

#### `brat setup`
Interactive platform initialization. Guides you through configuring your cloud project ID, OpenAI API Key, and Bot Name.

```bash
npm run brat -- setup [--project-id <id>] [--openai-key <key>] [--bot-name <name>]
```

**What it does:**
- **Configuration**: Generates `.bitbrat.json`, `.secure.local`, and `env/local/global.yaml`.
- **Identity**: Sets up bot personalities and instructions in the database.
- **Rules**: Bootstraps the Event Router with default rules for core platform stages.
- **Security**: Creates an initial admin API token and stores its hash in the database.
- **Local Persistence**: Sets up the local environment to use the database emulator and other local services.

#### `brat chat`
Start an interactive chat session with your bot. This is the primary tool for testing rules and interactions locally.

```bash
npm run brat -- chat [--env <name>] [--url <url>] [--project-id <id>]
```

**Features:**
- **Auto-Discovery**: In `local` environment, the tool automatically discovers the API Gateway port by querying Docker.
- **Authentication**: Requires an API token. It looks for `BITBRAT_API_TOKEN` environment variable or a `token` field in `.bitbrat.json` in the root directory.
- **Interactive Commands**:
    - `/help`: Show available terminal commands.
    - `/clear`: Clear the terminal screen.
    - `/exit` or `/quit`: End the chat session.

#### `brat code`
Launch a coding agent with BitBrat project context automatically configured. This command auto-detects installed coding agents, configures them with full project context, and provides an AI-assisted codebase exploration experience.

```bash
npm run brat -- code [options]
```

**Features:**
- **Auto-Detection**: Automatically discovers installed coding agents on your system
- **Zero-Config**: Injects BitBrat context (CLAUDE.md, architecture.yaml, AGENTS.md, README.md) without manual setup
- **MCP Integration** (Claude Code only): Auto-discovers and configures MCP servers from your local environment
- **Preference Persistence**: Remembers your preferred agent in `~/.bratrc`
- **First-Run Welcome**: On first use, automatically provides an interactive introduction to BitBrat
- **Pass-Through Flags**: Forward arguments to the underlying agent

**Options:**
- `--list`, `-l`: List all detected coding agents with versions
- `--agent <name>`, `-a <name>`: Launch a specific agent (claude-code, aider, continue, openhands)
- `--project-root <path>`, `-p <path>`: Override the project root directory (default: auto-detected)

**Examples:**

```bash
# Interactive: Select from detected agents
npm run brat -- code

# List all installed agents
npm run brat -- code --list

# Launch Claude Code specifically
npm run brat -- code --agent claude-code

# Launch Aider
npm run brat -- code --agent aider

# Pass flags to the agent (e.g., use opus model)
npm run brat -- code -- --model opus

# Use different project root
npm run brat -- code --project-root /path/to/project
```

**Supported Agents:**

| Agent | Installation | Features |
|-------|--------------|----------|
| **Claude Code** | `npm install -g @anthropic-ai/claude-code` | Full MCP auto-configuration, stdio proxy, tool discovery |
| **Aider** | `pip install aider-chat` | Context injection via `--read` flags |
| **Continue** | `npm install -g continue` | Config file generation |
| **OpenHands** | `pip install openhands` | Environment-based configuration |

**Preference File (~/.bratrc):**

After first use, your preferred agent is saved:

```yaml
version: 1
codingAgent:
  preferred: claude-code
  plugins:
    claude-code:
      model: claude-sonnet-4.5
```

**MCP Auto-Configuration (Claude Code):**

For Claude Code, `brat code` automatically:
1. Detects running MCP servers (via Docker or tool-gateway)
2. Configures `mcpServers` block in `.claude/config.json`
3. Sets up authentication tokens
4. Enumerates available tools

Example generated config:

```json
{
  "mcpServers": {
    "bitbrat-tool-gateway": {
      "command": "node",
      "args": ["/path/to/mcp-stdio-proxy.js"],
      "env": {
        "MCP_AUTH_TOKEN": "..."
      }
    }
  }
}
```

**Troubleshooting:**

*Agent not detected:*
- Ensure the agent is installed (see installation commands above)
- Verify it's in your PATH: `which claude` or `which aider`
- Check version compatibility: `claude --version`

*MCP connection failed (Claude Code):*
- Ensure tool-gateway is running: `npm run local`
- Check `MCP_AUTH_TOKEN` environment variable is set
- Verify Docker is running for local development

*Preference file errors:*
- Delete corrupted file: `rm ~/.bratrc`
- File will be regenerated on next run
- Check YAML syntax if editing manually

**See Also:**
- [Coding with brat code](../guides/coding-with-brat-code.md) - Comprehensive guide
- [Coding Agent Plugins](../guides/coding-agent-plugins.md) - Plugin development guide

---

### Diagnostics & Config

#### `brat doctor`
Run diagnostic checks to ensure required tools (`gcloud`, `terraform`, `docker`) are installed and accessible. It also verifies your cloud authentication and project configuration.

```bash
npm run brat -- doctor [--json] [--ci]
```
- `--json`: Output the diagnostic report in JSON format.
- `--ci`: Run in non-interactive mode suitable for CI pipelines.

#### `brat config show`
Display the resolved platform configuration, including merged environment overlays.

```bash
npm run brat -- config show [--json]
```

#### `brat config validate`
Validate `architecture.yaml` against the platform schema.

```bash
npm run brat -- config validate [--json]
```

### Service Management

#### `brat service bootstrap`
Scaffold a new **[Bit](../concepts/bit-model.md)** from a template. Every Bit serves the universal
`bit.*` control plane out of the box; `--mcp` additionally scaffolds domain tools.

```bash
npm run brat -- service bootstrap --name <name> [--mcp] [--force]
```
- `--mcp`: Also scaffold domain tools served over MCP (`mcp.exposure: platform+domain`).
- `--force`: Overwrite existing files.

### Deployment

#### `brat bit deploy --all`
Deploy all services defined in `architecture.yaml` to the specified execution context. Services marked
`active: false` are automatically skipped. The deployment strategy (docker-compose or cloud-run) is
automatically selected based on the execution context configuration.

```bash
npm run brat -- bit deploy --all [--context <name>] [--concurrency N] [--dry-run]
```
- `--context`: Target execution context (`local`, `staging`, `prod`). Defaults to `local`.
- `--concurrency`: Maximum concurrent deployments (default: 1).
- `--dry-run`: Print what the deploy would do without doing it. See [`--dry-run`](#bit-deploy---dry-run).
- `--force-recreate`: Force recreate containers (docker-compose only).
- `--no-cache`: Build images without cache (docker-compose only).
- `--image-tag`: Image tag for deployment (cloud-run only).

> Services must have `active: true` in `architecture.yaml` to be deployable. Inactive services
> are skipped when using `--all`, or cause an error when deployed by name.

#### `brat bit deploy <service>`
Deploy one service and leave everything else running. Works for local and for remote Docker contexts
(`deployment.docker.host: ssh://…`), such as `staging` (remote support: Sprint 74).

```bash
npm run brat -- bit deploy <service> [--context <name>] [--dry-run] [--force-recreate] [--no-cache]
```

What it does on a docker-compose context:

| Step | Local context | Remote context |
|------|---------------|----------------|
| Compose file | Writes `.docker-compose.<service>.temp.yaml` in the repository root: the one service, the build-only `bitbrat-base` image definition and the existing network as `external`, under the Docker name the context's compose file declares for it (staging: `bitbrat-staging-network`). No infrastructure service, no `depends_on`. | The same file, copied with `scp` to `<remoteDir>/.docker-compose.<service>.temp.yaml`. Compose runs on the remote host inside `remoteDir`. |
| Files | Uses the working tree. | Re-syncs the deployment files to `remoteDir` (the same sync as `--all`). |
| Build | Base image when its cache key changed, then the service image. | Base image, then `build --pull <service>`. |
| Start | `up -d --no-build` of the minimal file. | `up -d --no-build <service>`. |
| Cleanup | Deletes the temp file. | Deletes the local and the remote temp file, also after a failure. |

- **Prerequisite**: the context's infrastructure and network already run (one `bit deploy --all` before).
- **Other containers are not stopped, recreated or rebuilt.** Their start times do not change.
- **Host port**: the service keeps the host port its running container publishes. Set
  `<SERVICE>_HOST_PORT` to choose a different one.
- **Failed transfer**: if the compose file cannot be copied, the deploy stops with the host and path in
  the error, before any container on the remote host is changed.
- Environment overlays (`env/<context>/*.yaml`) are resolved from the checkout that runs the deploy, as
  for `--all`.

#### After the start: does it stay up?

Since Sprint 384 every deploy (`<service>` and `--all`) watches the started containers for at least 15 seconds, and up to 2 minutes for a health check that has not passed. The summary lists what it found, and the exit code is 1 when a service failed:

```
Deployment complete: 19 succeeded, 1 failed
  FAILED admin-ui: exited with code 1
  WARN: Compose variable is not set (an empty string was used): ADMIN_UI_PUBLIC_URL
```

- **Failed**: the container exited, keeps restarting, was not created, or its health check fails. Containers are left as they are; read `docker logs <container>`.
- **Unset variables** are a warning, by name only. They do not fail the deploy.

#### Host ports and secrets

- **`--all` keeps ports too** (Sprint 384): a running service stays on the host port it publishes now. A new service, or one whose port another service claims with `<SERVICE>_HOST_PORT`, gets the next free port from 3001.
- **Secrets**: a remote deploy replaces the directory named by the context's `envOverlay.secure` (staging: `.secure.staging`). Without a local copy, the remote one is left alone.
- **`docker down`, `docker ps` and `docker logs`** use the files of the last deploy. They no longer replace files on the remote host.

#### `bit deploy --dry-run`

`--dry-run` makes **no change on a remote host** (Sprint 74). It applies to `bit deploy --all` and to
`bit deploy <service>` on docker-compose contexts.

| A real deploy to a remote context | With `--dry-run` |
|-----------------------------------|------------------|
| Syncs `.brat/hooks/` to `remoteDir` (`rsync --delete`) | `[dry-run] Would sync <dir>/ to <host>:<remoteDir>/.brat/hooks/ (rsync --delete)` |
| Runs the context's hooks on the remote host; `pre-deploy` gets a new GCP access token | `[hooks] [dry-run] Would run <type> hook on remote: <host>:<path>`. No token is generated |
| Copies each `secureFiles` entry to `<remoteDir>/.secure/` (`scp`, `chmod`) | `[dry-run] Would transfer secure file <local path> to <host>:<remote path> (<permissions>)` |
| Copies the compose file to `remoteDir` | `[dry-run] Would transfer <local file> to <host>:<remote file>` |
| Writes `.env.brat` | `[dry-run] Would write env file to <path>` |
| Removes the old deployment files in `remoteDir` (`rm -rf`) | `[dry-run] Would remove on <host>:<remoteDir> before syncing: <names>` |
| Syncs the deployment files (`rsync`, or `scp` when rsync fails) | `[dry-run] Would sync <n> path(s) to <host>:<remoteDir>: <names>` |
| Copies the GCP key to `<remoteDir>/secrets/` | `[dry-run] Would copy the GCP ADC key <local path> to <host>:<remote path> (mode 600)` |
| Runs `docker compose build` and `up` on the remote host | `[brat:docker] Executing remotely: ssh <host> "<command>"` for each command |

- **Paths, never contents**: the preview names secure files and keys by path. It prints no file content
  and no token.
- **Read-only remote commands still run**: `docker ps` (host ports in use, the api-gateway container)
  and `docker inspect` (that container's environment) over ssh. They change nothing.
- **Local temporary files**: the generated compose file is written in the repository root and deleted
  again, as in a real deploy.
- **Local contexts**: output and behaviour are unchanged. A local hook still runs in a dry run.
- The summary still ends with `Deployment complete: <n> succeeded`: with `--dry-run` this means the
  plan was produced without an error, not that anything was deployed.

### Infrastructure (IaC)

#### `brat infra plan <module>`
Generate an execution plan for infrastructure changes using Terraform (via CDKTF).

```bash
npm run brat -- infra plan network|lb|connectors|buckets --env <name>
```

#### `brat infra apply <module>`
Apply infrastructure changes.

```bash
npm run brat -- infra apply network|lb|connectors|buckets --env <name>
```

### Cloud Platform

#### `brat apis enable`
Enable all required cloud APIs for the project (Google Cloud).

```bash
npm run brat -- apis enable --env <name>
```

#### `brat cloud-run shutdown`
Stop all Cloud Run services in the environment to save costs. Sets min-instances to 0.

```bash
npm run brat -- cloud-run shutdown --env <name>
```

### Fleet Control Plane

#### `brat fleet`
Drive the universal [`bit.*` control plane](../reference/bit-control-plane.md) across the fleet. Brat acts
as a **fleet MCP client**: by default it routes through the `tool-gateway` fabric (one auth/RBAC/discovery
chokepoint), with an audited `--direct <bit>` break-glass path for emergencies. Read subcommands require
the `bit:read` scope; mutating subcommands require `bit:operate`. RBAC is server-authoritative — Brat only
forwards identity and never self-authorizes. See the [`brat fleet` guide](../guides/brat-fleet.md) for the
full operations walkthrough.

```bash
npm run brat -- fleet <subcommand> [<bit> | --all] [options]
```

**Subcommands:**
- `fleet list`: Enumerate live Bits (name, profile, exposure).
- `fleet info [<bit> | --all]`: `bit.info`.
- `fleet health [<bit> | --all]`: `bit.health`.
- `fleet config <bit> [--describe]`: `bit.config.get` / `bit.config.describe` (secrets redacted).
- `fleet flags <bit> get [--key K]`: `bit.flags.get`.
- `fleet flags <bit> set --key K --value V`: `bit.flags.set` (elevated).
- `fleet log <bit> --level <error|warn|info|debug>`: `bit.log.level` (elevated).
- `fleet drain <bit> [--confirm]`: `bit.drain` (elevated).
- `fleet shutdown <bit> [--confirm]`: `bit.shutdown` (elevated).
- `fleet restart <bit> [--confirm]`: `bit.restart` — graceful close then exit so the orchestrator respawns a fresh instance (elevated).

**Modifiers:**
- `--all`: Fan out across every discovered Bit (READ-only; fleet-wide mutations require `--confirm`).
- `--direct <bit>`: **Break-glass** — bypass the gateway and connect directly to one Bit (audited; never with `--all`).
- `--confirm`: Required for fleet-wide / high-blast-radius mutations.
- `--json`: Machine-readable output.
- `--target <name>`: Select a docker deployment target (e.g. `local` | `staging`); reads that stack's database emulator registry instead of cloud database.
- `--env <name>`: Select environment (reuses the global flag + `BITBRAT_ENV`).

> Commands fail closed: without a resolvable `MCP_AUTH_TOKEN` they refuse to run.

### Tool Registry

#### `brat tool import`
Import, refresh or remove the tools of an external (third-party) MCP server into tool-orchestrator
(Sprint 72). Sends `mcp.import.requested.v1` as a plain api-gateway frame to the context's gateway and
prints tool-orchestrator's result. Requires a token with the `mcp:import` permission and
`tool.external.import.enabled` on tool-orchestrator. See the
[External MCP Server Import guide](../guides/external-mcp-import.md).

```bash
npm run brat -- tool import <ext-name> --url <https://...> [--filter a,b] [--required-roles r1,r2] \
  [--secret-ref EXTERNAL_MCP_<NAME>] [--transport streamable-http|sse] [--no-wait] [--timeout <ms>] \
  [--token <token>] [--gateway-url <ws://...>] [--json] [--context <ctx>]
npm run brat -- tool import <ext-name> --remove [--context <ctx>]
```
- `<ext-name>`: `^ext-[a-z0-9][a-z0-9-]{0,40}$`; tools are exposed as `external.<ext-name>.<tool>`.
- `--url`: required unless `--remove`; the host must be in `EXTERNAL_MCP_ALLOWED_HOSTS`.
- `--secret-ref`: name (never value) of an `EXTERNAL_MCP_*` env var in tool-orchestrator holding the bearer token.
- Token order: `--token` > `BITBRAT_API_TOKEN` > `.bitbrat.json` > `DEV_MCP_AUTH_TOKEN` / `BITBRAT_AUTH_TOKEN`.
- Gateway: the context's api-gateway (`--context`), or `--gateway-url` (e.g. an SSH tunnel `ws://127.0.0.1:13003/ws/v1`).
- Output: per-tool status (`registered`, `updated`, `skipped` with reason, `removed`), a summary and the
  correlationId; `--json` prints the outcome payload. Exit code 1 on failure (error code shown) or timeout.

### Versioning & Releases

#### `brat release`
Cut a platform version. `architecture.yaml` `project.version` is the **single source of truth**;
`package.json` and `package-lock.json` mirror it. `brat release` bumps all three in lockstep, asserts they
agree, and rolls `CHANGELOG.md` `## [Unreleased]` into a dated block. The bump type is always an explicit
argument (never guessed; pre-1.0 SemVer).

```bash
npm run brat -- release <patch|minor|major|x.y.z> [--dry-run] [--tag] [--yes]
```
- `patch|minor|major|x.y.z`: Explicit bump (`major` is an explicit `0.x -> 1.0.0`).
- `--dry-run`: Compute and report the planned changes; write **nothing** (CI-safe).
- `--tag`: Also create a local `git tag v<version>` (never pushes). Off by default.
- `--yes`: Skip the interactive confirmation prompt (non-interactive / CI use).

**npm aliases** (note the `--` to pass args through npm):
```bash
npm run release -- <bump>        # e.g. npm run release -- patch
npm run release:dry -- <bump>    # idempotent, CI-safe; wired into validate_deliverable.sh
```
