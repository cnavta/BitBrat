# Environment Variables Reference

Complete reference for environment variables used in the BitBrat Platform. This document covers common variables, service-specific variables, and auto-injected variables.

**Status**: Current (Sprint 8+)
**Last Updated**: 2026-08-10
**Replaces**: `architecture.yaml` → `conventions.env` (partial)

---

## Overview

BitBrat services are configured via environment variables loaded from multiple sources. Variables are resolved in priority order, allowing environment-specific overrides while maintaining sensible defaults.

### Variable Sources

| Source | Priority | Use Case | Example |
|--------|----------|----------|---------|
| **Environment Variables** | 1 (Highest) | Runtime overrides, CI/CD | `export LOG_LEVEL=debug` |
| **`.secure.{ENV}/.env`** | 2 | Secrets and sensitive config | `.secure.local/.env` |
| **`env/{context}/global.yaml`** | 3 | Context-wide defaults | `env/local/global.yaml` |
| **`env/{context}/{service}.yaml`** | 4 | Service-specific config | `env/local/llm-bot.yaml` |
| **`architecture.yaml` defaults** | 5 (Lowest) | Platform defaults | `defaults.services.env` |

**Resolution Example**:
```
LOG_LEVEL value resolution:
1. Check environment variable: LOG_LEVEL=debug ✓ (use this)
2. Check .secure.local/.env: LOG_LEVEL=info (skipped)
3. Check env/local/global.yaml: LOG_LEVEL=info (skipped)
4. Check architecture.yaml: (not defined) (skipped)
5. Result: LOG_LEVEL=debug
```

---

## Quick Reference

### Common Variables (All Services)

| Variable | Default | Required | Description |
|----------|---------|----------|-------------|
| `LOG_LEVEL` | `info` | ✅ | Logging verbosity (error/warn/info/debug/trace) |
| `MESSAGE_BUS_DRIVER` | `nats` | ✅ | Message bus type (nats/pubsub) |
| `NATS_URL` | `nats://nats:4222` | ⚠️ | NATS server URL (if MESSAGE_BUS_DRIVER=nats) |
| `BUS_PREFIX` | ` ` (empty) | ❌ | Topic prefix for multi-tenancy |
| `NATS_STREAM_MAX_AGE_SECONDS` | `604800` (7 days) | ❌ | How long the NATS stream keeps messages (Sprint 71) |
| `BIT_SHUTDOWN_TIMEOUT_MS` | `8000` | ❌ | Longest time a Bit spends shutting down after SIGTERM/SIGINT before it exits with code 1 (Sprint 74) |
| `NODE_ENV` | `development` | ✅ | Node.js environment (development/production) |
| `PORT` | `3000` | ✅ | HTTP server port |
| `PERSISTENCE_DRIVER` | `postgres` | ✅ | Persistence backend (postgres/firestore) |
| `DATABASE_URL` | (constructed) | ⚠️ | PostgreSQL connection string |

### Infrastructure Variables

| Variable | Default | Required | Description |
|----------|---------|----------|-------------|
| `REDIS_URL` | `redis://redis:6379` | ⚠️ | Redis connection URL |
| `REDIS_IDEMPOTENCY_ENABLED` | `true` | ❌ | Enable idempotency middleware (Sprint 1+) |
| `REDIS_IDEMPOTENCY_DEFAULT_TTL_SECONDS` | `300` | ❌ | Idempotency key TTL (5 minutes) |
| `POSTGRES_HOST` | `localhost` | ⚠️ | PostgreSQL host |
| `POSTGRES_PORT` | `5432` | ⚠️ | PostgreSQL port |
| `POSTGRES_USER` | `bitbrat` | ⚠️ | PostgreSQL username |
| `POSTGRES_PASSWORD` | (required) | ✅ | PostgreSQL password |
| `POSTGRES_DB` | `bitbrat` | ⚠️ | PostgreSQL database name |

### Auto-Injected Variables (Cloud Run)

| Variable | Source | Description |
|----------|--------|-------------|
| `K_REVISION` | Cloud Run | Revision name (e.g., `llm-bot-00001-abc`) |
| `K_SERVICE` | Cloud Run | Service name (e.g., `llm-bot`) |
| `K_CONFIGURATION` | Cloud Run | Configuration name |
| `PORT` | Cloud Run | HTTP port (overrides default) |

---

## Common Variables

### LOG_LEVEL

**Description**: Controls logging verbosity for all services.

**Values**:
- `error`: Only errors (production)
- `warn`: Warnings and errors
- `info`: Informational messages, warnings, and errors (default)
- `debug`: Detailed debugging information
- `trace`: Extremely verbose tracing (all internal operations)

**Default**: `info`

**Required**: ✅ Yes

**Example**:
```bash
# Local development - verbose logging
LOG_LEVEL=debug

# Staging - moderate logging
LOG_LEVEL=info

# Production - minimal logging
LOG_LEVEL=warn
```

**Performance Impact**: `trace` and `debug` modes significantly increase I/O and may impact performance.

**Precedence**: Can be overridden per-service via `env/{context}/{service}.yaml`

---

### MESSAGE_BUS_DRIVER

**Description**: Selects the message bus implementation for service-to-service communication.

**Values**:
- `nats`: NATS JetStream (default, local/self-hosted)
- `pubsub`: Google Cloud Pub/Sub (production GCP)

**Default**: `nats`

**Required**: ✅ Yes

**Context Usage**:
| Context | Value | Rationale |
|---------|-------|-----------|
| `local` | `nats` | Docker Compose local stack |
| `staging` | `nats` | Self-hosted on bitbrat.lan |
| `prod` | `pubsub` | GCP Cloud Run with Pub/Sub |

**Example**:
```bash
# Local/Staging (NATS)
MESSAGE_BUS_DRIVER=nats
NATS_URL=nats://nats:4222

# Production (Pub/Sub)
MESSAGE_BUS_DRIVER=pubsub
# No NATS_URL needed (Pub/Sub uses GCP client libraries)
```

**Related Variables**:
- `NATS_URL` (required if `MESSAGE_BUS_DRIVER=nats`)
- `PUBSUB_MAX_ACK_EXTENSION_SECONDS` (Pub/Sub configuration)
- `PUBSUB_ACK_DEADLINE_SECONDS` (Pub/Sub configuration)

---

### NATS_URL

**Description**: Connection URL for NATS JetStream server.

**Format**: `nats://<host>:<port>`

**Default**: `nats://nats:4222`

**Required**: ⚠️ Yes (if `MESSAGE_BUS_DRIVER=nats`)

**Examples**:
```bash
# Local Docker Compose
NATS_URL=nats://nats:4222

# Remote NATS server
NATS_URL=nats://nats.bitbrat.lan:4222

# NATS with authentication
NATS_URL=nats://user:pass@nats.bitbrat.lan:4222

# NATS cluster (multiple servers)
NATS_URL=nats://nats1:4222,nats://nats2:4222
```

**Security**:
- Use TLS in production: `nats://nats:4222?tls=true`
- Use authentication tokens: `nats://token@nats:4222`

**Health Check**: Services will fail startup if NATS is unreachable.

---

### NATS_STREAM_MAX_AGE_SECONDS

**Description**: How long the `BITBRAT` JetStream stream keeps each message (its `max_age`). Sprint 71 (BL-019). Used only with `MESSAGE_BUS_DRIVER=nats` and `BUS_PREFIX` set.

**Format**: Whole number of seconds, 120 to 31536000 (365 days)

**Default**: `604800` (7 days, the `retention` declared in `architecture.yaml`)

**Required**: ❌ No

**Behavior**:
- Each Bit sets this `max_age` on the stream when it starts if the stream has a different one. NATS then deletes older messages at once.
- Any other value (empty, 0, out of range, not a whole number) falls back to 7 days and logs `nats.stream.max_age_invalid`. There is no setting that keeps messages forever.
- Set it the same for every Bit in a context (for example in `env/<context>/global.yaml`); otherwise Bits keep resetting each other's value.
- Heartbeats expire sooner through a per-message TTL. Pub/Sub ignores this variable; its subscriptions keep unacknowledged messages for the default 7 days.

**Details**: [NATS technical architecture §1.1](../architecture/nats-technical-architecture.md#11-infrastructure-configuration)

---

### BIT_SHUTDOWN_TIMEOUT_MS

**Description**: The deadline for a Bit's shutdown after `SIGTERM` or `SIGINT` (for example `docker stop`). Sprint 74 (BL-003). Read by the `Bit` base class, so it applies to every service.

**Format**: Whole number of milliseconds, 100 or more

**Default**: `8000` (below Docker's 10-second stop grace period)

**Required**: ❌ No. It is not listed under any `architecture.yaml` `env:` list.

**Behavior**:
- On the signal a Bit runs `close()`: it stops heartbeats, publishes `bit.stopped`, stops accepting HTTP connections, runs shutdown hooks, unsubscribes and releases resources. It then logs `base_server.shutdown.complete` and exits with code **0**.
- If `close()` is still running at the deadline, the Bit logs `base_server.shutdown.timeout` at `error` and exits with code **1**. If `close()` throws, it logs `base_server.shutdown.error` and exits with code 1.
- Open HTTP requests get up to 1.5 seconds to finish at the end of `close()`; connections still open after that are destroyed (`base_server.http.closed` reports `graceful: false`).
- A second signal during shutdown is ignored (`base_server.shutdown.signal_ignored`).
- Any other value (empty, 0, negative, not a whole number) falls back to the default and logs `config.numeric_setting.invalid`.
- Keep it below the platform's stop grace period (Docker 10 s, Cloud Run 10 s). A larger value brings back the unlogged `SIGKILL` (exit code 137) for a hung shutdown.

**Details**: [Bit model, Shutdown](../concepts/bit-model.md#shutdown)

---

### BUS_PREFIX

**Description**: Prefix for all topic names, enabling multi-tenancy or environment isolation.

**Format**: String (alphanumeric + hyphens)

**Default**: ` ` (empty string, no prefix)

**Required**: ❌ No

**Use Cases**:
1. **Multi-Tenancy**: Isolate topics per customer
   ```bash
   BUS_PREFIX=customer-123-
   # Topics: customer-123-internal.ingress.v1
   ```

2. **Environment Isolation**: Separate staging/prod on shared bus
   ```bash
   BUS_PREFIX=staging-
   # Topics: staging-internal.ingress.v1
   ```

3. **Testing**: Isolate test runs
   ```bash
   BUS_PREFIX=test-${CI_JOB_ID}-
   # Topics: test-42-internal.ingress.v1
   ```

**Example**:
```bash
# No prefix (default)
BUS_PREFIX=
# Topic: internal.ingress.v1

# With prefix
BUS_PREFIX=staging-
# Topic: staging-internal.ingress.v1
```

**Warning**: Changing `BUS_PREFIX` breaks message routing. All services must use the same prefix.

---

### NODE_ENV

**Description**: Node.js environment mode, affects library behavior and optimizations.

**Values**:
- `development`: Development mode (verbose errors, no caching)
- `production`: Production mode (optimized, minimal errors)
- `test`: Test mode (used in CI/CD)

**Default**: `development`

**Required**: ✅ Yes

**Impact**:
- **Development**: Hot reload, detailed stack traces, no caching
- **Production**: Optimized builds, minified errors, caching enabled
- **Test**: Minimal logging, mock external services

**Example**:
```bash
# Local development
NODE_ENV=development

# Production
NODE_ENV=production
```

**Related**: Often paired with `LOG_LEVEL` (e.g., `NODE_ENV=production` + `LOG_LEVEL=warn`)

---

### PORT

**Description**: HTTP server port for the service.

**Default**: `3000`

**Required**: ✅ Yes (auto-injected by Cloud Run, default otherwise)

**Per-Service Overrides**:
Services can specify custom ports in `architecture.yaml`:
```yaml
services:
  stream-analyst-service:
    port: 3010  # Override default 3000
```

**Example**:
```bash
# Default
PORT=3000

# Custom per service
PORT=3010

# Cloud Run (auto-injected)
# PORT=8080 (set by Cloud Run)
```

**Conflict Resolution**: Use `PortManager` for automatic port assignment in local deployments.

---

### PERSISTENCE_DRIVER

**Description**: Selects the persistence backend for event storage and application state.

**Values**:
- `postgres`: PostgreSQL (default, platform-agnostic)
- `firestore`: Google Cloud Firestore (legacy, deprecated)

**Default**: `postgres`

**Required**: ✅ Yes

**Migration**: Firestore is deprecated as of Sprint 344. Migrate to PostgreSQL.

**Example**:
```bash
# Modern (PostgreSQL)
PERSISTENCE_DRIVER=postgres
DATABASE_URL=postgresql://bitbrat:password@localhost:5432/bitbrat

# Legacy (Firestore, deprecated)
PERSISTENCE_DRIVER=firestore
# (Uses GOOGLE_APPLICATION_CREDENTIALS for authentication)
```

**Related Variables**:
- `DATABASE_URL` (PostgreSQL)
- `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`
- `GOOGLE_APPLICATION_CREDENTIALS` (Firestore)

---

### DATABASE_URL

**Description**: PostgreSQL connection string (libpq format).

**Format**: `postgresql://[user[:password]@][host][:port][/dbname][?param=value]`

**Default**: Constructed from individual variables if not provided

**Required**: ⚠️ Yes (if `PERSISTENCE_DRIVER=postgres`)

**Examples**:
```bash
# Local development
DATABASE_URL=postgresql://bitbrat:bitbrat_dev_password@localhost:5432/bitbrat

# Production (SSL required)
DATABASE_URL=postgresql://bitbrat:$POSTGRES_PASSWORD@db.example.com:5432/bitbrat?sslmode=require

# Connection pooling
DATABASE_URL=postgresql://bitbrat:pass@localhost:5432/bitbrat?pool_min=10&pool_max=100
```

**Security**:
- Store password in `.secure.{env}/.env` or Secret Manager
- Use SSL in production (`sslmode=require`)
- Rotate credentials regularly

**Construction** (if `DATABASE_URL` not provided):
```javascript
DATABASE_URL = `postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}`
```

---

## Infrastructure Variables

### Redis (Idempotency Layer - Sprint 1+)

#### REDIS_URL

**Description**: Redis connection URL for idempotency tracking and caching.

**Format**: `redis://[user[:password]@]host[:port][/db]`

**Default**: `redis://redis:6379`

**Required**: ⚠️ Yes (if Redis idempotency enabled)

**Examples**:
```bash
# Local Docker Compose
REDIS_URL=redis://redis:6379

# Remote Redis with authentication
REDIS_URL=redis://:mypassword@redis.bitbrat.lan:6379

# Redis with database selection
REDIS_URL=redis://redis:6379/0

# Redis Sentinel (high availability)
REDIS_URL=redis-sentinel://sentinel1:26379,sentinel2:26379/mymaster
```

**Security**:
- Use authentication in production
- Use TLS for remote connections: `rediss://` (note the 's')

---

#### REDIS_IDEMPOTENCY_ENABLED

**Description**: Enable/disable the idempotency middleware for duplicate message detection.

**Values**: `true` | `false`

**Default**: `true`

**Required**: ❌ No

**Purpose**: Prevents duplicate message processing during platform re-deployments (Sprint 1).

**Example**:
```bash
# Enable idempotency (default)
REDIS_IDEMPOTENCY_ENABLED=true

# Disable idempotency (testing only)
REDIS_IDEMPOTENCY_ENABLED=false
```

**Impact**:
- **Enabled**: All messages checked against Redis before processing (adds ~5-10ms latency)
- **Disabled**: Messages may be processed multiple times (not recommended)

**Services Using Idempotency**:
- `ingress-egress` (egress handlers, 60s TTL)
- `auth` (auth enrichment, 300s TTL)
- `llm-bot` (LLM processing, 300s TTL)

---

#### REDIS_IDEMPOTENCY_DEFAULT_TTL_SECONDS

**Description**: Time-to-live for idempotency keys in Redis (in seconds).

**Default**: `300` (5 minutes)

**Required**: ❌ No

**Example**:
```bash
# Default (5 minutes)
REDIS_IDEMPOTENCY_DEFAULT_TTL_SECONDS=300

# Longer TTL for critical operations (1 hour)
REDIS_IDEMPOTENCY_DEFAULT_TTL_SECONDS=3600

# Shorter TTL for high-throughput (1 minute)
REDIS_IDEMPOTENCY_DEFAULT_TTL_SECONDS=60
```

**Tuning**:
- **Too short**: Messages may be processed twice if delayed
- **Too long**: Higher memory usage in Redis
- **Recommended**: 300s (5 minutes) for most use cases

**Per-Service Overrides**: Services can override TTL via message metadata.

---

### PostgreSQL

#### POSTGRES_HOST

**Description**: PostgreSQL server hostname or IP address.

**Default**: `localhost`

**Required**: ⚠️ Yes (if `PERSISTENCE_DRIVER=postgres` and `DATABASE_URL` not provided)

**Examples**:
```bash
# Local development
POSTGRES_HOST=localhost

# Docker Compose
POSTGRES_HOST=postgres

# Remote server
POSTGRES_HOST=db.bitbrat.lan

# Cloud SQL (GCP)
POSTGRES_HOST=/cloudsql/project:region:instance  # Unix socket
```

---

#### POSTGRES_PORT

**Description**: PostgreSQL server port.

**Default**: `5432`

**Required**: ⚠️ Yes (if `PERSISTENCE_DRIVER=postgres` and `DATABASE_URL` not provided)

**Example**:
```bash
# Default PostgreSQL port
POSTGRES_PORT=5432

# Custom port
POSTGRES_PORT=5433
```

---

#### POSTGRES_USER

**Description**: PostgreSQL username for authentication.

**Default**: `bitbrat`

**Required**: ⚠️ Yes (if `PERSISTENCE_DRIVER=postgres` and `DATABASE_URL` not provided)

**Security**: Use dedicated user with minimal privileges (not `postgres` superuser).

---

#### POSTGRES_PASSWORD

**Description**: PostgreSQL password for authentication.

**Default**: (none)

**Required**: ✅ Yes (if `PERSISTENCE_DRIVER=postgres`)

**Security**:
- Store in `.secure.{env}/.env` or Secret Manager
- Use strong passwords (64+ characters)
- Rotate every 90 days

**Example**:
```bash
# Development (weak password OK)
POSTGRES_PASSWORD=bitbrat_dev_password

# Production (strong password required)
POSTGRES_PASSWORD=$(openssl rand -base64 48)
```

---

#### POSTGRES_DB

**Description**: PostgreSQL database name.

**Default**: `bitbrat`

**Required**: ⚠️ Yes (if `PERSISTENCE_DRIVER=postgres` and `DATABASE_URL` not provided)

**Example**:
```bash
# Default
POSTGRES_DB=bitbrat

# Multi-tenancy
POSTGRES_DB=bitbrat_customer_123

# Environment-specific
POSTGRES_DB=bitbrat_staging
```

---

## Auto-Injected Variables

### Cloud Run Auto-Injection

When deployed to Google Cloud Run, the following variables are automatically injected and CANNOT be overridden:

#### K_REVISION

**Description**: Cloud Run revision name, used as the default per-instance egress `{instanceId}`.

**Source**: Cloud Run

**Format**: `{service}-{revision}-{hash}` (e.g., `llm-bot-00042-abc`)

**Usage**: Used for routing egress messages to specific instances.

**Example**:
```typescript
// In service code
const instanceId = process.env.K_REVISION ||
                   process.env.EGRESS_INSTANCE_ID ||
                   process.env.SERVICE_INSTANCE_ID ||
                   os.hostname();
```

**Related**: See `messaging.conventions.per_instance` in architecture.yaml

---

#### K_SERVICE

**Description**: Cloud Run service name.

**Source**: Cloud Run

**Example**: `llm-bot`, `ingress-egress`, etc.

**Usage**: Logging, monitoring, service discovery.

---

#### K_CONFIGURATION

**Description**: Cloud Run configuration name.

**Source**: Cloud Run

**Usage**: Internal Cloud Run metadata (rarely used by services).

---

#### PORT

**Description**: HTTP port assigned by Cloud Run.

**Source**: Cloud Run

**Default**: `8080` (Cloud Run standard)

**Override**: ❌ Cannot override (Cloud Run requirement)

**Note**: Cloud Run always listens on the assigned `PORT`. Services MUST use `process.env.PORT`.

---

## Service-Specific Variables

### LLM Services (llm-bot, query-analyzer)

#### OPENAI_MODEL

**Description**: OpenAI model to use for completions.

**Default**: `gpt-4o-mini`

**Values**: `gpt-4o`, `gpt-4o-mini`, `gpt-4-turbo`, `gpt-3.5-turbo`

**Example**:
```bash
# Fast, cheap model (default)
OPENAI_MODEL=gpt-4o-mini

# More capable model
OPENAI_MODEL=gpt-4o
```

---

#### OPENAI_TIMEOUT_MS

**Description**: Timeout for OpenAI API calls (milliseconds).

**Default**: `30000` (30 seconds)

**Example**:
```bash
# Faster timeout
OPENAI_TIMEOUT_MS=15000

# Longer timeout for complex prompts
OPENAI_TIMEOUT_MS=60000
```

---

#### OPENAI_MAX_RETRIES

**Description**: Maximum retry attempts for failed OpenAI API calls.

**Default**: `3`

**Example**:
```bash
# More retries (higher reliability, higher cost)
OPENAI_MAX_RETRIES=5

# Fewer retries (fail fast)
OPENAI_MAX_RETRIES=1
```

---

#### TOOL_ORCHESTRATOR_NAMESPACES

**Description**: (llm-bot, Sprint 73) Comma-delimited tool-orchestrator namespaces. When set and `ENABLE_TOOL_ORCHESTRATOR=true`, llm-bot opens one MCP connection per namespace (`<TOOL_ORCHESTRATOR_URL base>/mcp/<namespace>`) instead of root `/mcp`. Entries are trimmed, lowercased and de-duplicated; invalid entries are dropped with an error log; a namespace covered by a listed parent is skipped. If no valid entry remains, llm-bot opens no tool-orchestrator connection (fail closed). Namespace endpoints have no tool cap.

**Default**: unset (one connection to root `/mcp`)

**Example**:
```bash
TOOL_ORCHESTRATOR_NAMESPACES=platform,domain/creative
```

**Details**: [llm-bot tool provider connections](../services/llm-bot.md#tool-provider-connections)

---

#### LLM_TOOL_COUNT_WARN

**Description**: (llm-bot, Sprint 74) llm-bot logs a warning when it offers more tools than this to the model in one request. Warning only: every tool is still offered, in the same order.

**Format**: Whole number, 1 or more; `0` switches the warning off

**Default**: `100`

**Required**: ❌ No. It is not listed under any `architecture.yaml` `env:` list.

**Behavior**:
- Log event `llm_bot.tool_count_above_threshold` (warn) with `toolCount`, `threshold` and `correlationId`.
- The count is taken after role, scope and behavioral filtering: it is what the model receives, not the registry size.
- Logged once for each distinct tool list, so again when a tool is added or removed. Users with different roles have different lists; each list is reported once.
- Nothing is logged at the threshold or below it.
- An invalid value (not a whole number, negative) means the default and one `config.numeric_setting.invalid` warning at startup.

**Example**:
```bash
# Warn above 60 tools
LLM_TOOL_COUNT_WARN=60
```

**What to do about the warning**: give llm-bot fewer namespaces ([`TOOL_ORCHESTRATOR_NAMESPACES`](#tool_orchestrator_namespaces)), or raise the threshold when the model handles the list well.

---

### Tool Orchestrator

#### MCP_MAX_TOOLS_LIST

**Description**: (tool-orchestrator) How many registry tools root `/mcp` advertises on `tools/list`. Root orders the servable tools admin (`tool.*`, `model.*`, `composition.*`), then domain (everything else), then platform (`bit`, `bit.*`), ascending by registry ID inside a group, and advertises the first `MCP_MAX_TOOLS_LIST` (Sprint 75; before, the order was admin, platform, domain and admin and platform tools were never dropped). tool-orchestrator's own tools are outside the cap. `/mcp/<namespace>` endpoints have no cap.

**Format**: Whole number

**Default**: `200` (`env/staging/global.yaml` sets `1000`)

**Required**: ❌ No

**Behavior**:
- When the cap leaves tools out: log event `mcp_server.root_cap_applied` (warn) with `servable`, `advertised`, `omitted`, `omittedByGroup`, `cap`, at most once every 10 minutes.
- A value that is not a number, or is negative, advertises no registry tool (only the own tools) and the same warning is logged. It is not replaced by the default.
- See [tool-orchestrator: MCP endpoints](../guides/tool-orchestrator.md#mcp-endpoints-root-and-namespaces-sprint-73).

#### TOOL_NAMESPACE_SYNC

**Description**: (tool-orchestrator, Sprint 381) What tool-orchestrator does with existing registry rows whose namespaces or advertised name differ from what architecture.yaml `toolNamespaces` gives them. New rows always get the mapping's namespaces; this setting only concerns rows that already exist. See the [tool namespaces guide](../guides/tool-namespaces.md).

**Format**: `off` | `report` | `apply` (case-insensitive)

**Default**: `report`

**Required**: ❌ No. It is not listed under any `architecture.yaml` `env:` list; the code default applies.

**Behavior**:
- `off`: nothing is checked.
- `report`: at startup every row is compared; each difference is logged as `tool_registry.namespace_drift` (info) with `toolId`, `actual` and `expected`. Nothing is written.
- `apply`: at startup, and when a row is rediscovered, each drifted row is rewritten (`tool_registry.namespace_synced`, info, with `from` and `to`). A row whose namespaces a person set (`namespaceAssignment: 'manual'`) is only reported. A failed write is logged as `tool_registry.namespace_sync_failed` and the sync continues.
- Every run ends with `tool_registry.namespace_sync_complete` (`checked`, `drifted`, `applied`, `skippedManual`, `failed`).
- An unknown value means `report` and one `tool_orchestrator.namespace_sync_mode_invalid` warning at startup.

#### MCP_NAMESPACE_TOOL_COUNT_WARN

**Description**: (tool-orchestrator, Sprint 74) tool-orchestrator logs a warning when one `/mcp/<namespace>` endpoint serves more tools than this. Warning only: the endpoint serves every tool, in the same order. Namespace endpoints have no cap; root `/mcp` is capped by `MCP_MAX_TOOLS_LIST` (default 200) and is not covered by this setting.

**Format**: Whole number, 1 or more; `0` switches the warning off

**Default**: `100`

**Required**: ❌ No. It is not listed under any `architecture.yaml` `env:` list.

**Behavior**:
- Log event `mcp_server.namespace_tool_count_above_threshold` (warn) with `namespaces`, `toolCount`, `threshold` and `repeatsAfterMs`.
- At most one warning per namespace every 10 minutes (fixed). The endpoint builds its tool list on every request, so a busy endpoint would otherwise warn on every request.
- The count includes sub-namespaces, as the endpoint does (`/mcp/platform` includes `platform/admin`).
- Nothing is logged at the threshold or below it.
- An invalid value means the default and one `config.numeric_setting.invalid` warning at startup.

**Example**:
```bash
# Warn above 150 tools per namespace endpoint
MCP_NAMESPACE_TOOL_COUNT_WARN=150
```

**Details**: [MCP endpoints: root and namespaces](../guides/tool-orchestrator.md#mcp-endpoints-root-and-namespaces-sprint-73)

---

### admin-ui (Sprint 75)

Read once at startup by `src/services/admin-ui/config.ts` ([admin-ui](../services/admin-ui.md#settings)). A missing required key stops startup and is named. Empty strings count as unset; a bad optional number falls back to its default with a warning. Secrets (`MCP_AUTH_TOKEN`, `ADMIN_UI_SESSION_SECRET`, `OPERATOR_LOGIN_SECRET`): [secrets catalog](./secrets-catalog.md#admin-ui-and-operator-sign-in-secrets-sprint-75).

| Variable | Required | Default | Description |
|---|---|---|---|
| `TOOL_ORCHESTRATOR_URL` | ✅ | — | tool-orchestrator base, with or without `/mcp` (the platform defines it once, in `env/local/llm-bot.yaml` locally) |
| `LLM_BOT_URL` | ✅ | — | llm-bot base URL; admin-ui reads `GET /_debug/mcp` for the `consumer:llm-bot` configuration |
| `DATABASE_URL` | ✅ | — | Reads `api_tokens` and `auth_users` (never writes) |
| `ADMIN_UI_ENVIRONMENT` | ✅ | — | Environment name; a request's `env` must equal it (409 otherwise). Use the execution context name (`local`, `staging`) |
| `ADMIN_UI_PUBLIC_URL` | ✅ | — | Browser-facing base URL, absolute http(s); used for share links and the OAuth callback. Update it if PortManager moves the port |
| `OAUTH_FLOW_PUBLIC_URL` | ❌ | unset = OAuth sign-in off | Browser-facing base URL of oauth-flow (absolute http(s)). OAuth sign-in needs this **and** `OPERATOR_LOGIN_SECRET` |
| `ADMIN_UI_LOGIN_PROVIDERS` | ❌ | `twitch,discord` | Comma list of providers offered; unknown names are ignored with `admin_ui.config.unknown_login_providers` |
| `ADMIN_UI_OPERATORS` | ❌ | empty | Comma list of platform IDs (`twitch:<id>`, `discord:<id>`) that get every module permission |
| `ADMIN_UI_ROLE_PERMISSIONS` | ❌ | `{"admin":["tool:inspect"]}` | JSON map of `auth_users` role → permissions; invalid JSON keeps the default and logs `admin_ui.config.invalid_role_permissions` |
| `ADMIN_UI_DEV_AUTO_GRANT` | ❌ | `false` | **Local only.** `true`: a request with no credentials acts as `dev:local` with every permission. Never set in staging or production |
| `ADMIN_UI_SESSION_TTL_HOURS` | ❌ | `12` (min 1) | Session cookie lifetime |
| `ADMIN_UI_OBSERVE_TIMEOUT_MS` | ❌ | `10000` (min 1000) | Timeout of one endpoint's `tools/list` capture; a timed-out side is shown as unknown |
| `ADMIN_UI_OBSERVATION_TTL_MS` | ❌ | `15000` (`0` = off) | Cache of endpoint observations |
| `ADMIN_UI_REGISTRY_TTL_MS` | ❌ | `15000` (`0` = off) | Cache of the registry snapshot |
| `ADMIN_UI_STATIC_DIR` | ❌ | `web/admin-ui/dist` | Directory of the built web application |
| `ADMIN_UI_HOST_PORT` | ❌ | auto (PortManager) | Host port of the admin-ui container (deploy tooling) |

### oauth-flow: Operator Sign-in (Sprint 75)

oauth-flow brokers admin-ui's Twitch/Discord sign-in at `/oauth/login/<provider>/start|callback` ([admin-ui sign-in](../services/admin-ui.md#sign-in-and-permissions)). With `OPERATOR_LOGIN_SECRET` unset these routes answer 503 (`operator_login_disabled`); with it set but either setting below missing or unusable they answer 503 (`operator_login_misconfigured`, log `oauth.login.misconfigured`). Read in `src/common/config.ts`.

| Variable | Required | Default | Description |
|---|---|---|---|
| `OPERATOR_LOGIN_REDIRECT_BASE` | with `OPERATOR_LOGIN_SECRET` | — | Browser-facing base of oauth-flow (absolute http(s)); provider redirect URIs are `<base>/oauth/login/<provider>/callback` and must be registered with the provider |
| `OPERATOR_LOGIN_CLIENTS` | with `OPERATOR_LOGIN_SECRET` | — | Comma list `name=<callback URL>` of clients oauth-flow may hand an assertion to, e.g. `admin-ui=http://staging.bitbrat.lan:<port>/auth/callback`. Bad entries are dropped and logged (`oauth.login.clients_invalid`) |

---

### Ingress-Egress Service

#### DISCORD_ENABLED

**Description**: Enable/disable Discord connector.

**Values**: `true` | `false`

**Default**: `false`

**Required**: ❌ No

---

#### TWILIO_ENABLED

**Description**: Enable/disable Twilio connector.

**Values**: `true` | `false`

**Default**: `false`

**Required**: ❌ No

---

#### DEBUG_USERS_SLACK

**Description**: Comma-separated list of Slack user IDs for debug mode.

**Format**: `U0123456789,U9876543210`

**Required**: ❌ No

**Purpose**: Enable verbose logging for specific users.

---

## Environment Configuration Files

### Structure

```
env/
├── local/
│   ├── global.yaml           # All services (local context)
│   ├── infra.yaml            # Infrastructure config (NATS, Redis, Postgres)
│   ├── llm-bot.yaml          # llm-bot service overrides
│   └── ingress-egress.yaml   # ingress-egress overrides
├── staging/
│   ├── global.yaml
│   ├── infra.yaml
│   └── {service}.yaml
└── prod/
    ├── global.yaml
    ├── infra.yaml
    └── {service}.yaml
```

### global.yaml Example

```yaml
# env/local/global.yaml
LOG_LEVEL: debug
MESSAGE_BUS_DRIVER: nats
NATS_URL: nats://nats:4222
BUS_PREFIX: ""
NODE_ENV: development
PERSISTENCE_DRIVER: postgres
DATABASE_URL: postgresql://bitbrat:bitbrat_dev_password@localhost:5432/bitbrat

# Redis configuration (Sprint 1+)
REDIS_URL: redis://redis:6379
REDIS_IDEMPOTENCY_ENABLED: "true"
REDIS_IDEMPOTENCY_DEFAULT_TTL_SECONDS: "300"
```

### infra.yaml Example

```yaml
# env/local/infra.yaml
# Infrastructure-specific configuration
POSTGRES_HOST: localhost
POSTGRES_PORT: "5432"
POSTGRES_USER: bitbrat
POSTGRES_DB: bitbrat
# POSTGRES_PASSWORD loaded from .secure.local/.env

NATS_JETSTREAM_MAX_MEM: "-1"
NATS_JETSTREAM_MAX_FILE: 10Gi

REDIS_MAXMEMORY: 256mb
REDIS_APPENDONLY: "yes"
```

### Service Override Example

```yaml
# env/local/llm-bot.yaml
# llm-bot service-specific overrides
LOG_LEVEL: debug  # Override global LOG_LEVEL for this service
OPENAI_MODEL: gpt-4o-mini
OPENAI_TIMEOUT_MS: "30000"
OPENAI_MAX_RETRIES: "3"
LLM_BOT_MEMORY_MAX_MESSAGES: "50"
LLM_BOT_MEMORY_MAX_CHARS: "10000"
```

---

## Validation

### Startup Validation

Services validate required environment variables on startup:

```typescript
// Example validation in Bit class
constructor() {
  const required = ['LOG_LEVEL', 'MESSAGE_BUS_DRIVER', 'PORT'];
  for (const key of required) {
    if (!process.env[key]) {
      throw new Error(`Missing required environment variable: ${key}`);
    }
  }
}
```

### Configuration Inspection

```bash
# Show all resolved configuration
npm run brat -- config show

# Show specific service configuration
npm run brat -- config show --filter services.llm-bot

# Show environment variables only
npm run brat -- config show --filter env
```

---

## Troubleshooting

### Variable Not Found

**Symptoms**: Service fails to start with `Missing required environment variable: X`

**Diagnosis**:
```bash
# Check if variable is defined
echo $VARIABLE_NAME

# Check environment file
cat env/local/global.yaml | grep VARIABLE_NAME

# Check secure env
cat .secure.local/.env | grep VARIABLE_NAME
```

**Solutions**:
1. Add variable to appropriate config file (`env/{context}/global.yaml`)
2. For secrets, add to `.secure.{context}/.env`
3. For service-specific vars, add to `env/{context}/{service}.yaml`

---

### Wrong Variable Value

**Symptoms**: Service behaves unexpectedly, wrong database/message bus, etc.

**Diagnosis**:
```bash
# Show resolved configuration
npm run brat -- config show --context local

# Check precedence
# 1. Environment variable
echo $LOG_LEVEL

# 2. Secure env
cat .secure.local/.env | grep LOG_LEVEL

# 3. Global yaml
cat env/local/global.yaml | grep LOG_LEVEL
```

**Solutions**:
1. Check precedence order (env var > .env > yaml > defaults)
2. Unset environment variable if override is unintended: `unset LOG_LEVEL`
3. Update correct configuration file

---

### Cloud Run Port Mismatch

**Symptoms**: Cloud Run service fails health checks, shows "Bad Gateway"

**Cause**: Service not listening on `process.env.PORT`

**Solution**:
```typescript
// Correct (uses PORT from environment)
const port = process.env.PORT || 3000;
server.listen(port);

// Incorrect (hardcoded port)
server.listen(3000);  // ❌ Will fail on Cloud Run
```

---

## Best Practices

### DO

✅ Use `env/{context}/global.yaml` for common variables
✅ Use `env/{context}/{service}.yaml` for service-specific overrides
✅ Use `.secure.{context}/.env` for secrets only
✅ Document all custom variables in this file
✅ Validate required variables on service startup
✅ Use strong typing for boolean/number variables
✅ Provide sensible defaults where possible

### DON'T

❌ Hardcode configuration values in code
❌ Commit `.secure.*/` to git (git-ignored)
❌ Mix secrets with non-secret variables
❌ Override `PORT` on Cloud Run (auto-injected)
❌ Use environment variables for large data (use config files)
❌ Store binary data in environment variables
❌ Assume environment variables are always set (validate!)

---

## See Also

- [Secrets Catalog](./secrets-catalog.md) — Complete secrets reference
- [Execution Contexts Guide](../guides/execution-contexts.md) — Context-specific configuration
- [Architecture YAML](../../architecture.yaml) — Platform configuration
- [Environment Scaffolding](../guides/execution-contexts.md#environment-scaffolding) — Auto-generated env files

---

**Document Status**: ✅ Current
**Sprint**: 8 (sprint-8-uhh8fj)
**Last Reviewed**: 2026-08-10
