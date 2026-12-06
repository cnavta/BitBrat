# External MCP Server Import

Import the tools of a third-party (non-Bit) MCP server into tool-orchestrator, so llm-bot and every MCP client can call them like any platform tool. Send an import request with `brat tool import` or the dev MCP `mcp.import` tool; it travels api-gateway → event-router → tool-orchestrator. tool-orchestrator checks the request against a deny-by-default security policy, connects over Streamable HTTP, registers the selected tools as `external.<server>.<tool>`, and replies with the result. Imported tools follow the Sprint 71 status, lifecycle-event and metrics rules, survive restarts, are degraded while their server is unreachable, and can be refreshed or removed.

**Status**: Sprint 72. Off by default (`tool.external.import.enabled`). Decisions: `planning/sprint-72-5vrcoa/execution-plan.md` (D1–D19).

## Contents

- [How it works](#how-it-works)
- [Enabling import](#enabling-import)
- [Granting mcp:import to a token](#granting-mcpimport-to-a-token)
- [Importing a server](#importing-a-server)
- [Names and exposed names](#names-and-exposed-names)
- [Filters, roles and credentials](#filters-roles-and-credentials)
- [Re-import and removal](#re-import-and-removal)
- [Liveness and statuses](#liveness-and-statuses)
- [Error codes](#error-codes)
- [Building a compatible server](#building-a-compatible-server)
- [Rollback](#rollback)
- [Known limitations](#known-limitations)
- [Reference](#reference)

## How it works

```
brat tool import / dev MCP mcp.import
   │  plain frame {type: mcp.import.requested.v1, payload, metadata.id = correlationId}
   ▼
api-gateway /ws/v1 ──► internal.ingress.v1   (stamps ingress.principal from the bearer token)
   ▼
event-router rule mcp-import-request (priority 5) ──► internal.mcp.import.requested.v1
   ▼
tool-orchestrator import handler
   guard → expiry → authorization (mcp:import) → dedupe → per-server queue → policy
   → connect + list tools (≤ MCP_IMPORT_TIMEOUT_MS) → validate tools → registry rows → service_registry record
   ▼
mcp.import.completed.v1 / mcp.import.failed.v1  (InternalEventV2, same correlationId)
   ├─► next() → egress → api-gateway → the requesting WebSocket (frame metadata.id = correlationId)
   └─► notification on internal.mcp.import.{completed,failed}.v1
```

| Step | What happens | Failure |
|------|--------------|---------|
| Guard | Envelope and payload shape; `command`, `args`, `env`, `headers`, literal secrets and unknown fields rejected | `INVALID_REQUEST` |
| Expiry | `ingress.ingressAt` older than `MCP_IMPORT_REQUEST_MAX_AGE_MS` (default 5 min) | `EXPIRED` |
| Authorization | `ingress.principal` authenticated, not injected (`event.inject.v2`), has `mcp:import` | `FORBIDDEN` |
| Dedupe / queue | A redelivered correlationId is not processed twice; one request per server at a time | — |
| Policy | Transport, server name, credentials, network (see below) | various |
| Connect + list | One-shot connection, redirects refused, bounded by `MCP_IMPORT_TIMEOUT_MS` (30 s) | `CONNECTION_FAILED`, `TIMEOUT`, `URL_NOT_ALLOWED` |
| Tools | Filter, per-tool validation, caps | `NO_TOOLS_MATCHED`, `TOO_MANY_TOOLS` |
| Commit | Rows first, then the record; a failure rolls back new rows | `INTERNAL_ERROR` |

A failed request writes nothing (new server) or leaves the existing server unchanged. `FORBIDDEN` and `EXPIRED` never contact the server.

## Enabling import

All settings are optional tool-orchestrator env vars (env overlay, e.g. `env/<context>/tool-orchestrator.yaml`). None is an `architecture.yaml` `env:` key.

| Setting | Default | Meaning |
|---------|---------|---------|
| `ENABLE_EXTERNAL_MCP_IMPORT` (flag `tool.external.import.enabled`) | `false` | Handle import requests and probe imported servers |
| `EXTERNAL_MCP_ALLOWED_HOSTS` | empty | Comma list of `host`, `*.domain` or `host:port`. **Empty = every import is denied** |
| `MCP_IMPORT_TIMEOUT_MS` | `30000` | Connect + list bound per import |
| `MCP_IMPORT_MAX_TOOLS` | `25` | Most tools one server may contribute (after filtering) |
| `MCP_IMPORT_REQUEST_MAX_AGE_MS` | `300000` | Older requests are rejected as `EXPIRED` |
| `EXTERNAL_MCP_PROBE_INTERVAL_MS` | `60000` | Liveness probe period; `0` disables |
| `EXTERNAL_MCP_PROBE_FAILURES` | `3` | Consecutive failed probes before tools are degraded |
| `EXTERNAL_MCP_<NAME>` | — | Bearer tokens referenced by `auth.secretRef` (put them in `.secure.<env>/.env`) |

The routing rule `mcp-import-request` is seeded for new environments. **For an existing environment, add only this rule** — never run a full `brat seed` there, it overwrites every seeded rule. The SQL comes from `mcpImportRuleUpsertSql()` in `tools/brat/src/seeding/seed-data-definitions.ts`:

```bash
# print the single-row upsert (and the matching DELETE) after `npm run build`
node -e "const s=require('./dist/tools/brat/src/seeding/seed-data-definitions');const q=s.mcpImportRuleUpsertSql();console.log(q.upsert);console.log('-- remove:', q.remove)"
```

Run the upsert with `psql` against the environment's database. event-router polls `routing_rules`, so no restart is needed.

## Granting mcp:import to a token

Permissions come **only** from the token row (`api_tokens.permissions`), see [api-gateway permissions](../services/api-gateway.md). There is no MCP tool that grants `mcp:import` (it must never be reachable by the chat LLM); use SQL.

```sql
-- id is the SHA-256 hex of the raw token; never store or log the raw token.
-- New token (owner in data.uid):
INSERT INTO api_tokens (id, data, permissions, created_at, updated_at)
VALUES ('<sha256-hex>', '{"uid": "importer-ops", "description": "external MCP import"}'::jsonb,
        '["mcp:import"]'::jsonb, NOW(), NOW());

-- Add mcp:import to an existing token:
UPDATE api_tokens
SET permissions = (SELECT COALESCE(jsonb_agg(DISTINCT p), '[]'::jsonb)
                   FROM jsonb_array_elements_text(permissions || '["mcp:import"]'::jsonb) AS p),
    updated_at = NOW()
WHERE id = '<sha256-hex>';

-- Revoke:
UPDATE api_tokens SET permissions = permissions - 'mcp:import', updated_at = NOW() WHERE id = '<sha256-hex>';
```

`printf %s "$TOKEN" | shasum -a 256` computes the id. api-gateway caches a validated token for up to 5 minutes; reconnect after that to pick up a changed permission.

## Importing a server

```bash
# import two tools; the token comes from --token, BITBRAT_API_TOKEN, .bitbrat.json, DEV_MCP_AUTH_TOKEN or BITBRAT_AUTH_TOKEN
npm run brat -- tool import ext-weather --url https://mcp.example.com/mcp --filter forecast,alerts --context staging

# with a bearer credential (by reference) and a role requirement
npm run brat -- tool import ext-weather --url https://mcp.example.com/mcp \
  --secret-ref EXTERNAL_MCP_WEATHER_TOKEN --required-roles admin --json
```

```typescript
// dev MCP (coding agents)
mcp.import({ context: 'staging', serverName: 'ext-weather', url: 'https://mcp.example.com/mcp', toolFilter: ['forecast'] })
```

Output: one line per tool (`registered`, `updated`, `skipped` with a reason, `removed`), a summary, and the correlationId (trace with `fleet.trace`). `brat tool import` exits 1 on `failed`, timeout or rejection. A timeout means no reply arrived: check the flag, the routing rule, and tool-orchestrator's `mcp_import.received` log for the correlationId.

## Names and exposed names

| Item | Rule | Example |
|------|------|---------|
| Server name | `^ext-[a-z0-9][a-z0-9-]{0,40}$` | `ext-weather` |
| Registry id | `mcp:<server>/<tool>` | `mcp:ext-weather/forecast` |
| Canonical name | `<server>.<tool>` | `ext-weather.forecast` |
| Exposed name (LLM, MCP clients) | `external.<server>.<tool>` (namespace `external`) | `external.ext-weather.forecast` |
| Origin | `sourceMetadata.mcpServer.name = <server>` (status gate, metrics, tool events) | `ext-weather` |

A name held by a Bit or manual record (for example `llm-bot`, `Tavily`) or tool-orchestrator's own name fails with `NAME_CONFLICT`. The import never adopts or overwrites a registry row of another origin; such tools are reported `skipped (CONFLICT)`.

## Filters, roles and credentials

- **`toolFilter`**: only these tool names are imported; the others are reported `skipped (FILTERED)`, unknown names `skipped (NOT_FOUND)`. The record stores exactly the imported names, so a reconnect never picks up new server tools; changes come only through a re-import (`autoUpdate: true` is not supported).
- **`requiredRoles`**: written to every imported row as `rbac.userRoles.required`.
- **Credentials by reference only**: `auth: {type: 'bearer', secretRef: 'EXTERNAL_MCP_<NAME>'}`. The name must match `^EXTERNAL_MCP_[A-Z0-9_]+$` and be set in tool-orchestrator's environment (`SECRET_NOT_FOUND` otherwise). The record stores `env: {Authorization: 'Bearer ${EXTERNAL_MCP_<NAME>}'}`, resolved at connect time. Secret values never appear in requests, events, records or logs; `env`, `headers` and tokens in the URL are rejected.
- **Calls to the server** use the tool's name on that server and carry no internal metadata (no user ids, roles, correlation or session ids).

## Re-import and removal

| Action | Result |
|--------|--------|
| Import an existing external server | Record refreshed; changed description, schema or roles → `updated` (`tool.updated.v2`); tools the server no longer offers or the new filter excludes → `removed` (`tool.removed.v2`); unchanged → `skipped (UNCHANGED)` |
| `--remove` / `action: 'remove'` | All of the server's rows deleted (`tool.removed.v2` each), client disconnected, record kept `inactive` with `removedAt` |
| Remove a Bit or manual record | `NOT_EXTERNAL`, nothing changes |
| Remove an unknown name | `NOT_FOUND` |
| Import after removal | Record reactivated |

Removal needs the same `mcp:import` permission. Bit rows are never modified by import or removal.

## Liveness and statuses

External servers send no heartbeats, so tool-orchestrator probes them: an MCP `ping` every `EXTERNAL_MCP_PROBE_INTERVAL_MS` (5 s timeout), with one reconnect (address checks included) when the ping fails.

| Event | Tool status | Trigger (`tool.updated.v2`) |
|-------|-------------|------------------------------|
| `EXTERNAL_MCP_PROBE_FAILURES` consecutive failures | `active` → `degraded` (`lifecycle.degradedBy: external.unreachable`) | `external.unreachable` |
| First successful probe | exactly those tools → `active` | `external.recovered` |

Degraded tools stay listed and still execute, with a warning (Sprint 71 status gate). Deprecated and disabled tools never change. When tool lifecycle events are on, llm-bot re-lists tools after import, removal or status changes (debounced 5 s), so no restart is needed.

## Error codes

| Code | Meaning | Remedy |
|------|---------|--------|
| `INVALID_REQUEST` | Malformed request, forbidden field (`command`, `args`, `env`, `headers`), bad server name or secretRef pattern, credentials in the URL | Fix the request |
| `FORBIDDEN` | Anonymous connection, token without `mcp:import`, or sent as `event.inject.v2` | Use a token with `mcp:import` and a plain frame (`brat tool import` / `mcp.import`) |
| `EXPIRED` | Older than `MCP_IMPORT_REQUEST_MAX_AGE_MS` (e.g. queued while the flag was off) | Send a new request |
| `UNSUPPORTED_TRANSPORT` | `stdio` | Run the server behind Streamable HTTP |
| `URL_NOT_ALLOWED` | Scheme not http/https; host not in `EXTERNAL_MCP_ALLOWED_HOSTS`; loopback, link-local/metadata, unspecified or IPv4-mapped address (literal or after DNS); a platform host or address; a redirect | Allowlist the host (operators) or use the server's real endpoint |
| `NAME_CONFLICT` | Name held by a non-external record or tool-orchestrator; every tool conflicts with existing rows | Choose another `ext-` name |
| `SECRET_NOT_FOUND` | `secretRef` not set in tool-orchestrator | Add `EXTERNAL_MCP_<NAME>` to `.secure.<env>/.env` and redeploy |
| `CONNECTION_FAILED` | DNS failure, refused, HTTP error (e.g. 401), protocol error | Check the URL, the server, and the credential |
| `TIMEOUT` | No answer within `MCP_IMPORT_TIMEOUT_MS` | Check the server; raise the timeout if it is slow |
| `NO_TOOLS_MATCHED` | No valid tool left after filtering | Check `toolFilter` against the server's tool names |
| `TOO_MANY_TOOLS` | More than `MCP_IMPORT_MAX_TOOLS` valid tools | Use `toolFilter` |
| `NOT_FOUND` | Removal of an unknown server | — |
| `NOT_EXTERNAL` | Removal of a Bit or manual record | Only imported servers can be removed |
| `INTERNAL_ERROR` | Registry or record write failed (new rows rolled back) | See tool-orchestrator logs for the correlationId |

## Building a compatible server

- **Transport**: MCP Streamable HTTP (`POST` JSON-RPC; JSON or SSE responses). Legacy HTTP+SSE-only servers and stdio are not supported.
- **No redirects**: any 3xx answer fails the connection (`URL_NOT_ALLOWED`).
- **Methods**: `initialize`, `tools/list`, `tools/call`, `ping` (liveness).
- **Tool names**: `^[A-Za-z0-9_.-]{1,64}$`; otherwise `skipped (INVALID_NAME)`.
- **Input schemas**: a JSON Schema object with root `type: "object"`, no root `anyOf`/`oneOf`/`allOf`/`not`/`if`/`$ref`, at most 16 KB serialized; otherwise `skipped (INVALID_SCHEMA)`. One bad tool never blocks the others.
- **Descriptions**: cut at 1024 characters. Each imported tool adds tokens to every LLM request; import only what is needed.
- **Auth**: optional bearer token, checked by the server.
- Reference implementation: `tools/fixtures/external-mcp-server/server.ts` (dependency-free; `node server.js`).

## Rollback

1. Turn the flag off (`ENABLE_EXTERNAL_MCP_IMPORT=false`) and redeploy tool-orchestrator; new requests then wait on the stream and expire.
2. Remove imported servers with `brat tool import <server> --remove` (publishes `tool.removed.v2`), or in bulk with SQL (no events; restart llm-bot afterwards):

```sql
UPDATE service_registry SET data = data || '{"status": "inactive"}'::jsonb WHERE data->>'kind' = 'external';
DELETE FROM platform_tool_registry WHERE data->'sourceMetadata'->'external' IS NOT NULL;
DELETE FROM routing_rules WHERE id = 'mcp-import-request';
```

## Known limitations

- **No stdio** servers (they would run a command inside tool-orchestrator with all of its secrets).
- **The message bus is unauthenticated**: anyone who can publish to NATS could forge an event. The import policy (allowlist, always-denied addresses, credentials by reference) holds regardless; securing the bus is a separate follow-up.
- **llm-bot refresh** requires tool lifecycle events (`ENABLE_TOOL_LIFECYCLE_EVENTS`); otherwise imported tools reach llm-bot when it reconnects.
- Re-import replaces the tool set; there is no automatic update when the server adds tools.

## Reference

- Contracts: `src/types/events.ts` (`McpImport*`), `documentation/schemas/mcp-import-event.v1.json`, [topic catalog](../reference/topic-catalog.md#external-mcp-import-topics)
- tool-orchestrator: [External MCP Import](tool-orchestrator.md#external-mcp-import-sprint-72), `src/apps/tool-orchestrator-service/modules/import/`
- api-gateway: [permissions](../services/api-gateway.md)
- Tools: [`brat tool import`](../tools/brat.md#brat-tool-import), [dev MCP `mcp.import`](mcp-dev-tools-reference.md#mcpimport)
- Tool lifecycle for Bit authors: [migration guide](tool-lifecycle-migration.md)
