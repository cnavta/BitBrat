# Platform-Internal MCP Tools Reference

`agent.sendProgressUpdate` lets an agent tell the user what it is doing during a long request. The **utility** Bit provides it (Sprint 384), and agents reach it through tool-orchestrator in the `chat/progress` namespace.

## agent.sendProgressUpdate

| | |
|---|---|
| Service | `utility` (`src/services/utility/progress-update.ts`) |
| Registry ID | `mcp:agent.sendProgressUpdate` (use this in a composition's `call`) |
| Namespace | `chat/progress`: list it in the consumer's `TOOL_ORCHESTRATOR_NAMESPACES` |

### Input

| Parameter | Type | Required | Description |
|---|---|---|---|
| `message` | string, 1-200 characters | Yes | What the agent is doing now |
| `emoji` | string | No | Shown before the message |

The destination is not an input. The message always goes to the channel the request came from, so an agent cannot be talked into writing somewhere else. The former `egress` and `urgency` inputs are gone; `urgency` never had an effect.

### Result

| Result | Meaning |
|---|---|
| `{"sent": true}` | Published to the message bus. Delivery by the platform follows and is not confirmed |
| `{"sent": false, "reason": "..."}` | Nothing was sent. This is a normal result, not an error: the agent continues with its work |

| Reason | Cause |
|---|---|
| `no_correlation_id`, `no_user` | The caller sent no `correlationId` or `userId` in the MCP request's `_meta` (llm-bot sends both) |
| `request_not_found` | The request is not in claim check, or has expired (5 minutes by default) |
| `not_your_request` | The request belongs to another user |
| `already_sent` | The same message was sent for this request in the last 60 seconds, for example before a retry |
| `limit_reached` | 3 updates were already sent for this request |
| `unavailable` | Redis or the message bus failed |

### How it works

1. Reads `correlationId` and `userId` from the MCP request.
2. Loads the request's event from claim check in Redis and compares its user with the caller.
3. Publishes a `chat.message.v1` event to `internal.egress.v1` with the request's `ingress`, `identity` and `egress`, and the message as its only candidate.

The new event has its own correlation ID and a `derived_from` annotation naming the request. Reusing the request's ID would mark the request as finished.

The caller asserts `userId`. The check stops one user's agent run from writing to another user's request; it is not a defence against a client that holds the MCP token.

### Compared with FeedbackMiddleware

| | agent.sendProgressUpdate | FeedbackMiddleware |
|---|---|---|
| Trigger | The agent decides | Elapsed time (`FEEDBACK_*` thresholds) |
| Message | Written by the agent | Template |
| Use for | Work known to be slow | Work that turns out to be slow |

See [feedback middleware lifecycle](../concepts/feedback-middleware-lifecycle.md) and the [claim check guide](../guides/claim-check.md).

### The legacy tool-gateway version

`tool-gateway` still registers its own `agent.sendProgressUpdate` (Sprint 22), used only by an agent connected to tool-gateway instead of tool-orchestrator (`ENABLE_TOOL_ORCHESTRATOR=false`). It takes `egress` and `urgency`, and depends on session state in tool-gateway. It is unchanged.
