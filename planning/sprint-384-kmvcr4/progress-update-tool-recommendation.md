# Recommendation: `agent.sendProgressUpdate`

**Sprint**: sprint-384-kmvcr4 | **Request**: REQ-005 | **Date**: 2026-12-22 | **Status**: awaiting human approval

## 1. Recommendation

Move `agent.sendProgressUpdate` to the **utility** Bit, with a handler that really delivers the message, and delete the stub in tool-orchestrator.

- The tool keeps its name and becomes an ordinary discovered tool, `mcp:agent.sendProgressUpdate`, in a new namespace, `chat/progress`.
- The handler looks up the original event by correlation ID and publishes the message to that event's own channel.
- When it cannot deliver, it says so. It never claims a message was sent when it was not.

Five backlog items are proposed in §7. Four decisions are needed in §8.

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

| Option | Effect |
|---|---|
| **A. Small shared helper, used by this tool only (recommended)** | Reads `extra.mcpReq._meta`. No other Bit changes behavior |
| B. Fix the base class now | Correct for every Bit, but image-gen-mcp would start enforcing its per-user rate limit. It is skipped today because every caller looks `anonymous`. The default is one image per 5 minutes; staging overrides it to 100 ms |

I recommend A in this sprint and B as a recorded follow-up.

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
- **`architecture.yaml` changes.** The new namespace goes there. sprint-380 has an uncommitted edit to the same `toolNamespaces` block, and only one active sprint may change that file. The 0.58.0 release already contains every pattern in sprint-380's edit, so that edit looks obsolete.
- **Staging setting.** `chat/progress` must be added to `TOOL_ORCHESTRATOR_NAMESPACES` in the git-ignored `env/staging/llm-bot.yaml`.

## 7. Proposed Backlog Items

All P1, placed directly after BL-001. IDs are assigned when they are added.

| # | Item | Done when |
|---|---|---|
| 1 | Caller-context helper | A handler reads correlation ID and user ID sent by a real MCP client; the test fails without the helper |
| 2 | Tool in utility | Tests cover delivery to the original channel, new correlation ID, wrong user, expired event, duplicate, flood limit and publish failure |
| 3 | `chat/progress` namespace | The tool resolves to `chat/progress`, not `unassigned/utility`; the `architecture.yaml` and namespace guide entries agree |
| 4 | Remove the stub, update docs and examples | No code path reports success without sending; `platform-internal-tools.md`, `tool-orchestrator.md` and the composition examples match the new tool |
| 5 | Staging rollout and proof | A chat request that triggers the tool shows the update before the final answer, in the same channel; the original request is not marked final early; the tool is still listed after a tool-orchestrator restart |

Item 2 depends on 1. Item 3 depends on 2. Item 4 depends on 2. Item 5 depends on 3 and 4 and needs your confirmation before any staging write.

**Follow-ups, not proposed for this sprint**: fix caller context in the base class (option B); consider pausing timer messages after an explicit update.

## 8. Decisions Needed

| # | Question | Recommendation |
|---|---|---|
| 1 | Move the tool to utility? | Yes |
| 2 | Helper only (A), or fix the base class now (B)? | A |
| 3 | May this sprint change `architecture.yaml`, with sprint-380 dropping its edit? | Yes |
| 4 | Limit of 3 updates per request? | Yes |
