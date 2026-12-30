# Execution Plan – sprint-385-934upo

## Objective

Events sent through the api-gateway inject mechanism (`event.inject.v2`) keep every property the client sent, except the fields the gateway owns for security.

## Findings (reproduced 2026-12-29, before any change)

A full `InternalEventV2` was passed through each layer and compared with the result. Properties are lost in two places:

| # | Where | Lost | Cause |
|---|---|---|---|
| 1 | api-gateway, `handleEventInject` (`src/services/api-gateway/ingress.ts`) | `externalEvent` (including `rawPayload`), `qos`, `metadata`, `errors`, unknown top-level fields, unknown `ingress` fields | The event is rebuilt from a fixed field list |
| 2 | dev MCP `event.send` (`tools/brat/src/dev-mcp/tools/messaging.ts`) | `message.rawPlatformPayload`, `message.language`, `ingress.channel`, `identity.external.roles` and `.metadata`, `egress.type`, `.channel` and `.metadata` | Only the outer Zod object is `passthrough()`; nested objects strip unknown keys |

- Loss 2 also affects events passed as JSON strings: `tool-router.ts` parses such strings into objects before validation.
- The initial persistence snapshot is built from the same gateway event, so loss 1 also reaches persistence and claim check.
- By code reading, the event-router and auth enrichment copy the event whole and do not add a third loss.

## Scope

### In scope

1. **Gateway**: start from the client's event and then override the gateway-owned fields.
2. **dev MCP `event.send`**: keep unknown keys in nested objects. Validation of known fields does not change.
3. Regression tests for both, and documentation.

### Field ownership after the change

| Field | Rule |
|---|---|
| `v` | Always `'2'` |
| `ingress.principal` | Always the gateway's; a client value is ignored (Sprint 72, D15) |
| `routing` | Always reset to initial and empty |
| `ingress.connector` | Allowlist check unchanged |
| `type`, `correlationId`, `traceId`, `ingress.*`, `identity`, `egress`, `annotations` | Client value, otherwise the current default |
| Everything else | Client value, unchanged |

### Behavior that changes for injected events

- `qos` takes effect: `tracer` (verbose logging), `maxResponseMs`, `persistenceTtlSec`.
- `metadata.debug` with `qos.tracer` sends debug feedback to the channel named in the event.
- Auth enrichment prefers `externalEvent.metadata.userId` over `identity.external.id`, as it does for real EventSub events.

- `event.send` now forwards `egress.metadata`, including `webhookUrl` and `headers`, which the gateway uses for webhook delivery. Raw WebSocket clients with `event:inject` can already send these.
- `externalEvent.rawPayload` is stored in snapshots even with `PERSISTENCE_INCLUDE_RAW_PAYLOADS=false`, which removes only `event.payload`. This is documented, not changed.
- A `payload.event` that is not an object (string, array) is rejected. Today it silently becomes a default event.

Except for the rejection, these match real platform events. All of them still require `event:inject`.

### Out of scope

- Plain frames (`chat.message.v1` and others): they already keep the raw frame in `payload` and, for chat, in `message.rawPlatformPayload`.
- `mapTwitchEnrichment` in `src/services/auth/enrichment.ts` reads `externalEvent.payload`, which is not in the `ExternalEventV1` type (`metadata`, `rawPayload`). Follow-up candidate.
- Changes to permissions or the connector allowlist.

## Deliverables

- `src/services/api-gateway/ingress.ts` and tests in `src/services/api-gateway/__tests__/`
- `tools/brat/src/dev-mcp/tools/messaging.ts` and tests
- `documentation/services/api-gateway.md`, `documentation/guides/dev-mcp-messaging.md`

## Acceptance Criteria

- A full event injected at the gateway is published with every client property intact, except the gateway-owned fields above.
- The initial snapshot contains the same event, subject to the existing snapshot size and raw-payload settings.
- A client-supplied `ingress.principal`, `routing` or `v` never reaches the bus.
- Minimal events get the same defaults as before.
- A non-object `payload.event` is rejected and nothing is published.
- `event.send` passes nested raw properties to the client, for object and JSON-string input.

## Testing and Validation Strategy

- Unit tests written first and seen to fail on the current code.
- Build, lint, full Jest suite through `validate_deliverable.sh`.
- Runtime check: deploy api-gateway to an agent-dev context, inject an EventSub-style event with `event.send`, and compare the event on the bus. If agent-dev does not work, use the local stack and record that. Staging only with the human's confirmation.

## Deployment Approach

No `architecture.yaml`, environment or schema change. Redeploy api-gateway; restart the dev MCP server to load the new `event.send` schema.

## Concurrent Sprints

sprint-380-b9gt37 is active (planning) and changes `architecture.yaml`. This sprint does not touch it.

Protocol files: the human updated `AGENTS.md` on this branch (`4a97b69e`). It is byte-identical to the version on sprint-384-kmvcr4's branch (complete, not yet in main), so the two should merge without a content conflict. No backlog item changes `AGENTS.md` further. Because sprint-380 changes `architecture.yaml`, two active sprints now change protocol files; approving this plan accepts that exception.

## Completion Handoff and PR Policy

- Push behavior: default, one push of the verified branch
- PR desired: yes
- PR owner and timing: human, after handoff

## Release Decision

- Release guidance defined: no. Human decision.

## Dependencies

- Docker for the runtime check.

## Definition of Done

Project-wide DoD (AGENTS.md §3), no overrides.
