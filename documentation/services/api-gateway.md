# api-gateway: Connections and Permissions

api-gateway accepts WebSocket clients on `/ws/v1` (brat chat, dev MCP, web UIs), publishes their frames to `internal.ingress.v1`, and delivers replies back to the right socket. Since Sprint 72 (D15) **permissions come only from the validated bearer token**, and every published event carries a gateway-owned `ingress.principal`, so downstream services (for example tool-orchestrator's import authorization) can trust who sent it.

## Principal and connection id

| Concept | Source | Used for |
|---------|--------|----------|
| **Principal** `{uid, authenticated, permissions, injected}` | The `Authorization: Bearer <token>` header: the token row's owner and its `api_tokens.permissions` | Every authorization decision; stamped on every published event as `ingress.principal` |
| **Connection id** | The token owner, or `?userId=brat-chat:*` / `?userId=brat-dev-mcp:*` | Reply routing (`identity.external.id` of plain frames) and display names only |

- No token, or an unknown, expired or ownerless token: the principal is `{uid: 'anonymous', authenticated: false, permissions: []}`. Anonymous connections are accepted only when `API_GATEWAY_ALLOW_ANONYMOUS_WS=true`; otherwise the upgrade gets 401.
- `?userId=` **never** changes the principal or its permissions (before Sprint 72, `?userId=brat-dev-mcp:x` granted `event:inject` even to anonymous clients).
- The token owner is read from `data.uid`, `data.user_id` or `data.userId` (the `brat seed` shape). A validated token is cached for 5 minutes.
- Clients cannot set `ingress.principal`: plain frames build the envelope on the gateway, and `event.inject.v2` frames have any client-supplied principal replaced.

## Frame types

| Frame | Permission | Principal stamped |
|-------|------------|-------------------|
| Plain frame `{type, payload, metadata.id}` (chat, `mcp.import.requested.v1`, …) | none | `injected: false` |
| `event.inject.v2` (client-built identity, dev MCP `event.send`) | `event:inject` **from the token**, on an authenticated principal | `injected: true` |

Errors are answered with `{type: 'chat.error', payload: {message}, metadata: {id}}`. When the inbound frame parsed, `metadata.id` echoes its id, so `ApiGatewayClient` fails the matching request at once instead of timing out.

## Injected events: field ownership (Sprint 385)

`event.inject.v2` publishes `payload.event` as the client sent it, including `externalEvent.rawPayload`, `message.rawPlatformPayload`, `qos`, `metadata`, `errors` and unknown fields. Only these fields differ:

| Field | Rule |
|-------|------|
| `v` | Always `'2'` |
| `ingress.principal` | Always the gateway's; a client value is ignored |
| `routing` | Always reset to `{stage: 'initial', slip: [], history: []}` |
| `ingress.connector` | Must be `api`, `discord`, `twitch`, `twilio` or `slack`, otherwise the frame is rejected; default `api` |
| `type`, `correlationId`, `traceId`, `ingress.ingressAt`, `ingress.source`, `identity`, `egress`, `annotations` | Client value, otherwise a default |

- `payload.event` must be an object; a string or array is rejected.
- Retained fields take effect downstream, as on real platform events: `qos` (`tracer`, `maxResponseMs`, `persistenceTtlSec`), `metadata.debug` with `qos.tracer` (debug feedback to the named channel), and `externalEvent.metadata.userId` (auth enrichment prefers it over `identity.external.id`).
- The initial persistence snapshot carries the same event. `PERSISTENCE_INCLUDE_RAW_PAYLOADS=false` removes only the top-level `payload`; `externalEvent.rawPayload` and `message.rawPlatformPayload` are still stored. `PERSISTENCE_MAX_SNAPSHOT_BYTES` may trim fields from the snapshot, never from the published event.

## Permissions

| Permission | Allows | Granted by |
|------------|--------|------------|
| `event:inject` | `event.inject.v2` (dev MCP `event.send`) | `api_tokens.permissions` (SQL) |
| `mcp:import` | External MCP import and removal ([guide](../guides/external-mcp-import.md#granting-mcpimport-to-a-token)) | `api_tokens.permissions` (SQL) |
| `tool:inspect` | admin-ui's tool workbench reads (`/api/v1/tools/*`) and the dev MCP `tools.*` tools; checked by admin-ui, not by api-gateway (Sprint 75) | `api_tokens.permissions` (SQL); for OAuth sign-ins also `ADMIN_UI_OPERATORS` or an `auth_users` role ([admin-ui](./admin-ui.md#sign-in-and-permissions)) |

Grant any of them with the same SQL as in the import guide, replacing the permission name. The token id is the SHA-256 hex of the raw token.

## Local development: `API_GATEWAY_DEV_AUTO_GRANT`

`env/local/api-gateway.yaml` sets `API_GATEWAY_DEV_AUTO_GRANT: true`. It restores the Sprint 39 dev grant for local and agent-dev only: connection ids `brat-dev-mcp:*` and `dev-tools:*` get `event:inject`, also without a valid token, so dev MCP `event.send` works locally. It **never** grants `mcp:import`. Staging and production leave it unset (`false`); there, `event.send` needs a token with `event:inject`.

## Reference

- Code: `src/apps/api-gateway.ts`, `src/services/api-gateway/{auth,principal,ingress,egress,error-frame}.ts`
- Types: `IngressPrincipal` in `src/types/events.ts`
- Dev MCP usage: [dev MCP messaging](../guides/dev-mcp-messaging.md#authentication--permissions)
- Decisions: `planning/sprint-72-5vrcoa/execution-plan.md` D15, D16
