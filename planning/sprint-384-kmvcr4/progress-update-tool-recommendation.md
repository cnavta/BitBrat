# Recommendation: `agent.sendProgressUpdate`

**Sprint**: sprint-384-kmvcr4 | **Requests**: REQ-005 to REQ-007 | **Date**: 2026-12-22 | **Status**: approved (REQ-007)

## 1. Recommendation

Move `agent.sendProgressUpdate` to the **utility** Bit, with a handler that really delivers the message, and delete the stub in tool-orchestrator.

- The tool keeps its name and becomes an ordinary discovered tool, `mcp:agent.sendProgressUpdate`, in a new namespace, `chat/progress`.
- The handler looks up the original event by correlation ID and publishes the message to that event's own channel.
- When it cannot deliver, it says so. It never claims a message was sent when it was not.

The backlog items are in §7 and the decisions in §8.

## 2. Current State

| Finding | Evidence |
|---|---|
| The LLM cannot see the tool: staging has 0 registry rows for it | Read-only query, 2026-12-22 |
| The row was lost in Sprint 68's registry truncate, and nothing recreates it | Investigation during sprint-380, 2026-12-20 |
| tool-orchestrator's handler is a stub: it returns "Progress update acknowledged" and sends nothing | `modules/gateway/tool-gateway.ts:843` |
| The only delivering handler is in the inactive tool-gateway Bit | `src/apps/tool-gateway.ts:363` |
| That handler has two bugs, so it should not be copied as it is (below) | Code reading |
| No stored composition on staging uses the tool; two example YAML files do | Same query; `examples/compositions/` |

**Restoring the registry row alone would make things worse**: the LLM would tell users about updates that never arrive.

Bugs in the old handler:

1. **Wrong lookup result.** `claim.event.retrieve` returns a snapshot that contains the event (since Sprint 24). The old code treats the snapshot as the event, finds no `egress`, and falls back to channel `unknown`.
2. **Reused correlation ID.** It sends the update under the original request's ID. Delivery writes a `final` snapshot for that ID (api-gateway does this in `publishFinalize`), so the request would be recorded as finished while still running. FeedbackMiddleware avoids this by using a new ID for each message.

## 3. Where Should It Live?

| Location | For | Against | Verdict |
|---|---|---|---|
| **utility** | Already the home of shared platform tools; has the message bus and Redis; its tools are rediscovered automatically, so a registry truncate cannot lose the tool again | Must read the caller's correlation ID itself (§4) | **Recommended** |
| tool-orchestrator | Already receives the correlation ID; smallest change | Puts chat delivery in the service that routes all tool calls; needs its own code to create the registry row | Fallback |
| claim-check | Holds the original event | Its job is storage; it should not send messages | No |
| ingress-egress | Owns delivery to platforms | Large, critical service; api-gateway delivers separately, so it would not cover every platform | No |
| Inside llm-bot | Already has the event; no lookup needed | Not in the registry, so no RBAC, tracing or Tool Workbench; compositions cannot use it | No |
| New Bit | Clean separation | A whole service for one tool | No |

## 4. The Main Technical Risk

**Bits built on the base class do not receive the caller's correlation ID or user ID.** Callers send them in the MCP request's `_meta`. `base-server.ts` (about line 2008) looks in `args._meta`, which is empty; the values are in `ctx.mcpReq._meta`. A throwaway test against the real base class and MCP client confirmed it: the handler got neither value, while `extra.mcpReq._meta` held both.

**Decision (REQ-007): fix the base class.** A review of every tool handler found one active Bit that uses these details, image-gen-mcp. tool-orchestrator has its own version of this code and already works. For the other Bits, only the logs change: they show the real user and correlation IDs.

What changes in image-gen-mcp once it sees real users:

- **Rate limit**: the documented limit of one image per 5 minutes per user starts to apply. It is skipped today because every caller looks `anonymous`. Staging overrides the limit to 100 ms.
- **Stored images**: the user ID would be written to the file metadata of images that have public URLs. It is removed from that metadata.
- **Prompt logs**: they record the real user, when prompt logging is on.

The caller supplies these details, so they suit logging, rate limits and event lookup. They are not proof of identity and must not be used for permissions.

## 5. Design

```
llm-bot -> tool-orchestrator (/mcp/chat/progress) -> utility: agent.sendProgressUpdate
                                                       1. read correlationId, userId from _meta
                                                       2. load the original event (claim check, Redis)
                                                       3. check that it belongs to this user
                                                       4. publish the message -> internal.egress.v1
```

| Topic | Design |
|---|---|
| Input | `message` (1-200 characters, enforced), optional `emoji`. Drops `egress`, so a caller cannot choose a channel, and `urgency`, which never affected delivery |
| Event lookup | Reuse `ClaimCheckService` read-only on utility's Redis connection. No extra network call and no dependency on the tool registry |
| Ownership check | The event's user must match the calling user; otherwise refuse |
| Outgoing event | New correlation ID, linked by a `derived_from` annotation; one text candidate; the original `ingress`, `identity` and `egress`. Same shape and topic as FeedbackMiddleware's messages |
| Duplicates | tool-orchestrator retries timeouts up to 3 times. An identical message for the same request is sent once (Redis key with a 60 s expiry) |
| Flood limit | At most 3 updates per request (Redis counter with an expiry) |
| Failure | Returns `{sent: false, reason}` as a normal result, so a failed update never breaks the request |
| Success | Returns `{sent: true}`, meaning published to the bus; platform delivery is asynchronous |

The lookup fails if the original event has expired (default 5 minutes) or has no correlation ID. Both return `sent: false`.

## 6. Limits and Side Effects

- **Two kinds of progress message.** llm-bot's automatic timer messages ("Still working on it...") continue, so a user may see both. I suggest observing this on staging before changing it.
- **Tool steps.** llm-bot allows 5 steps per request; a progress update made on its own uses one.
- **The LLM decides when to call it.** The tool description will say to use it only before slow work. Automatic messages remain the safety net.
- **`architecture.yaml` changes.** The new namespace goes there. sprint-380 has an uncommitted edit to the same `toolNamespaces` block. The 0.58.0 release already contains every pattern in that edit, so it looks obsolete; sprint-380 should drop it.
- **Staging setting.** `chat/progress` must be added to `TOOL_ORCHESTRATOR_NAMESPACES` in the git-ignored `env/staging/llm-bot.yaml`.

## 7. Backlog Items

All P1, placed directly after BL-001. Acceptance criteria are in `backlog.yaml`.

| Item | Outcome | Depends on |
|---|---|---|
| BL-022 | Base Bit class passes the caller's details to handlers | - |
| BL-023 | image-gen-mcp handles real caller identities | BL-022 |
| BL-024 | utility delivers `agent.sendProgressUpdate` | BL-022 |
| BL-025 | `chat/progress` namespace | BL-024 |
| BL-026 | Stub removed; docs and examples corrected | BL-024 |
| BL-027 | Proven end to end on staging | BL-023, BL-025, BL-026 |

**Follow-up, not in this sprint**: consider pausing llm-bot's timer messages after an explicit update.

## 8. Decisions (REQ-007)

| Question | Decision |
|---|---|
| Move the tool to utility? | Yes |
| Helper only, or fix the base class? | Fix the base class |
| May this sprint change `architecture.yaml`? | Yes |
| Limit of 3 updates per request? | Yes |
