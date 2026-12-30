# Dev MCP Messaging Tools

**Sprint 39**: Messaging tools for coding agents to test chat flows and inject events into BitBrat execution contexts.

## Overview

Dev MCP Messaging Tools provide MCP-based interfaces for sending chat messages and injecting events into BitBrat environments (local, staging, production). Enables coding agents to:

- **Test chat flows** without manual interaction
- **Emulate platforms** (Discord, Twitch, Slack, Twilio) for integration testing
- **Inject custom events** with full control over metadata
- **Verify message routing** through the agent flow pipeline
- **Debug platform-specific behavior** in isolation

**Core capabilities:**
- `message.send`: Simple chat message sending with platform emulation
- `event.send`: Full `InternalEventV2` event injection (requires `event:inject` permission)
- Platform presets for Discord, Twitch, Slack, Twilio, API
- WebSocket connection management with automatic reconnection
- Response correlation and timeout handling
- Audit logging for security and debugging

## Connecting an MCP Client

The dev MCP server speaks MCP over stdio. Start it with the launcher `tools/brat/bin/dev-mcp.js`, not with `npm run`.

```json
{
  "mcpServers": {
    "bitbrat-dev": {
      "type": "stdio",
      "command": "node",
      "args": ["tools/brat/bin/dev-mcp.js", "--context", "staging"],
      "env": {
        "MCP_DEV_TOKEN": "${MCP_DEV_TOKEN}",
        "DEV_MCP_AUTH_TOKEN": "${DEV_MCP_AUTH_TOKEN}"
      }
    }
  }
}
```

`brat mcp setup` writes this entry. `.mcp.json` is git-ignored: each developer keeps their own.

| Property | Behaviour |
|----------|-----------|
| Arguments | Everything after the launcher path goes to `brat dev-mcp start` (`--context`, `--log-level`, `--audit-log`) |
| Path | Relative to the directory the client starts the server in. Claude Code starts it in the session's project directory, which for a sprint is the worktree |
| Build used | This checkout's `dist/` when it exists |
| Fresh worktree (no `dist/`) | The main checkout's build. One stderr line names it: `[bitbrat-dev-mcp] No build in <worktree>; using the build in <main checkout>. …` The tools then run the main checkout's code. Run `npm run build` in the worktree and reconnect to use the worktree's code |
| No build anywhere | Exit status 1 and one stderr line: `[bitbrat-dev-mcp] No brat build found … Run "npm install && npm run build" in <dir>, then reconnect.` |
| stdout | MCP protocol messages only. Logs go to stderr, where the client records them. The launcher also moves any other stdout line of the server to stderr |
| `node` | Must be on the client's `PATH`. For a client started from an IDE, use the absolute path of `node` as `command` |

`npm run brat -- dev-mcp start` still works in a terminal, but is not suitable for a client: npm prints a banner on stdout, and in a worktree without `dist/` the script exits before the MCP handshake.

## Quick Start

### 1. Deploy api-gateway

```bash
# Deploy to local context
npm run brat -- bit deploy api-gateway

# OR deploy to agent-dev context
npm run brat -- agent-dev provision --name agent-dev-test
npm run brat -- bit deploy api-gateway --context agent-dev-test
```

### 2. Send a test message

```typescript
// From Claude Code MCP tools
message.send({
  context: 'local',           // or 'agent-dev-test', 'staging', etc.
  text: 'Hello, world!',
  platform: 'api',            // optional: discord, twitch, slack, twilio
  waitForResponse: true
})
```

### 3. Verify in logs

```bash
# Check api-gateway logs for message
npm run brat -- fleet logs api-gateway --limit 20

# Trace full message flow
npm run brat -- fleet trace <correlationId>
```

That's it! The message flows through the full agent pipeline (ingress → routing → LLM → egress).

## Tool Reference

### `message.send`

Send simple chat message with platform emulation.

**Parameters:**
- `context` (string, optional): Execution context (`local`, `staging`, `prod`). Defaults to server startup context.
- `text` (string, **required**): Message text to send
- `platform` (enum, optional): Platform to emulate (`api`, `discord`, `twitch`, `slack`, `twilio`). Default: `api`
- `userId` (string, optional): User ID for identity. Default: `brat-dev-mcp:chat`
- `waitForResponse` (boolean, optional): Wait for response from platform. Default: `true`
- `timeoutMs` (number, optional): Timeout in milliseconds. Default: `15000` (15s)

**Type Coercion (Sprint 40):**

The `waitForResponse` and `timeoutMs` parameters support automatic type coercion to ensure compatibility with both XML and JSON parameter serialization:

- **Boolean parameters** (`waitForResponse`):
  - Native boolean values work as expected: `true` → `true`, `false` → `false`
  - String values: `"true"` → `true`, `""` (empty string) → `false`
  - Number values: `1` → `true`, `0` → `false`
  - Note: ANY non-empty string coerces to `true` (JavaScript `Boolean()` constructor behavior)

- **Number parameters** (`timeoutMs`):
  - Native numbers work as expected: `15000` → `15000`
  - Numeric strings: `"15000"` → `15000`, `"3.14"` → `3.14`, `"-42"` → `-42`
  - Invalid strings are rejected: `"abc"` → validation error

**Returns:**
```json
{
  "status": "success",
  "correlationId": "abc123...",
  "trace": "Use fleet.trace({ correlationId: \"...\", context: \"...\" })",
  "context": "local",
  "platform": "api",
  "response": {
    "type": "chat.message.received",
    "message": { ... },
    "candidates": [ ... ]
  }
}
```

**Example - Simple chat:**
```typescript
message.send({
  text: 'What is the weather?',
  waitForResponse: true
})
```

**Example - Discord emulation:**
```typescript
message.send({
  text: '!help',
  platform: 'discord',
  userId: 'discord-user-123',
  waitForResponse: true
})
```

**Example - Fire-and-forget:**
```typescript
message.send({
  text: 'Background task trigger',
  waitForResponse: false
})
```

---

### `event.send`

Send full `InternalEventV2` event with complete control over metadata.

**Security**: Requires `event:inject` from the bearer token's own permissions (Sprint 72). Locally, `API_GATEWAY_DEV_AUTO_GRANT` gives `brat-dev-mcp:*` connections `event:inject`; on staging and production use a token that has it. See [api-gateway permissions](../services/api-gateway.md).

**Parameters:**
- `context` (string, optional): Execution context. Defaults to server startup context.
- `event` (object|string, **required**): Partial `InternalEventV2` structure (object or JSON string)
- `waitForResponse` (boolean, optional): Wait for response. Default: `true`
- `timeoutMs` (number, optional): Timeout in milliseconds. Default: `15000`

**Type Coercion (Sprint 40):**

The `waitForResponse` and `timeoutMs` parameters support automatic type coercion (see `message.send` above for details).

**Event structure** (all fields optional except `type`):
```typescript
{
  type: 'chat.message.v1',           // Event type
  message: {                          // Message content
    id: 'msg-1',
    role: 'user',
    text: 'Message text'
  },
  ingress: {                         // Ingress metadata
    connector: 'discord',            // Platform connector
    source: 'ingress.discord',       // Source service
    ingressAt: '2026-01-01T00:00:00Z'
  },
  identity: {                        // User identity
    external: {
      id: 'user-123',
      platform: 'discord',
      displayName: 'Test User'
    }
  },
  egress: {                          // Egress destination
    destination: 'channel-123',
    connector: 'discord',
    type: 'chat'
  },
  annotations: [ ... ],              // Event annotations
  candidates: [ ... ],               // Response candidates
  payload: { ... }                   // Custom payload
}
```

**Raw properties are retained (Sprint 385):** any other `InternalEventV2` or custom field, at any level, reaches the bus unchanged (for example `externalEvent.rawPayload`, `message.rawPlatformPayload`, `egress.metadata`, `qos`). The gateway overrides only `v`, `ingress.principal` and `routing`; see [field ownership](../services/api-gateway.md#injected-events-field-ownership-sprint-385).

**Returns:**
```json
{
  "status": "success",
  "context": "local",
  "eventType": "chat.message.v1",
  "response": {
    "type": "chat.message.received",
    "correlationId": "abc123...",
    "message": { ... },
    "candidates": [ ... ],
    "annotations": [ ... ]
  }
}
```

**Example - Minimal event:**
```typescript
event.send({
  event: {
    type: 'chat.message.v1',
    message: {
      id: 'msg-1',
      role: 'user',
      text: 'Test message'
    }
  },
  waitForResponse: true
})
```

**Example - Discord emulation:**
```typescript
event.send({
  event: {
    type: 'chat.message.v1',
    message: { id: 'msg-1', role: 'user', text: '!commands' },
    ingress: {
      connector: 'discord',
      source: 'ingress.discord'
    },
    identity: {
      external: {
        id: '123456789',
        platform: 'discord',
        displayName: 'TestUser#1234'
      }
    },
    egress: {
      destination: 'test-channel',
      connector: 'discord'
    }
  }
})
```

## Platform Emulation Guide

### Supported Platforms

| Platform | Connector | Source | Default User ID | Default Destination |
|----------|-----------|--------|-----------------|---------------------|
| Discord  | `discord` | `ingress.discord` | `dev-mcp-user` | `dev-test-channel` |
| Twitch   | `twitch`  | `ingress.twitch`  | `dev_mcp_user` | `bitbrat` (channel) |
| Slack    | `slack`   | `ingress.slack`   | `U12345DEV` | `C12345DEV` (channel) |
| Twilio   | `twilio`  | `ingress.twilio`  | `+15555551234` | `+15555551234` (phone) |
| API      | `api`     | `api-gateway`     | `brat-dev-mcp:chat` | `brat-dev-mcp:chat` |

### Discord Example

```typescript
// Method 1: Use message.send with platform parameter
message.send({
  text: '!help',
  platform: 'discord',
  userId: '987654321',
  waitForResponse: true
})

// Method 2: Use event.send for full control
event.send({
  event: {
    type: 'chat.message.v1',
    message: { id: 'msg-1', role: 'user', text: '!help' },
    ingress: {
      connector: 'discord',
      source: 'ingress.discord'
    },
    identity: {
      external: {
        id: '987654321',
        platform: 'discord',
        displayName: 'TestUser#1234'
      }
    },
    egress: {
      destination: 'test-channel-id',
      connector: 'discord'
    }
  }
})
```

### Twitch Example

```typescript
message.send({
  text: '!commands',
  platform: 'twitch',
  userId: 'streamer_name',
  waitForResponse: true
})
```

### Slack Example

```typescript
message.send({
  text: 'help',
  platform: 'slack',
  userId: 'U12345ABC',
  waitForResponse: true
})
```

### Twilio (SMS) Example

```typescript
message.send({
  text: 'sms test',
  platform: 'twilio',
  userId: '+15551234567',
  waitForResponse: true
})
```

## Authentication & Permissions

### Where Permissions Come From (Sprint 72)

Permissions come **only** from the bearer token's `api_tokens.permissions`. The connection id (`brat-dev-mcp:chat`) is for reply routing and display; it grants nothing. Details: [api-gateway permissions](../services/api-gateway.md).

| Context | How `event.send` gets `event:inject` |
|---------|------------------------------------------|
| local, agent-dev | `API_GATEWAY_DEV_AUTO_GRANT: true` (`env/local/api-gateway.yaml`) grants it to `brat-dev-mcp:*` connections, even without a token |
| staging, production | A token whose `api_tokens.permissions` contains `event:inject` (granted by SQL), in `DEV_MCP_AUTH_TOKEN` or `BITBRAT_AUTH_TOKEN` |

The dev grant never includes `mcp:import` (external MCP import); that always needs a token that has it.

### Token Acquisition

Dev MCP server handles token acquisition automatically:

1. **Check connection cache**: Reuses existing token if available
2. **Check environment**: `DEV_MCP_AUTH_TOKEN` or `BITBRAT_AUTH_TOKEN`
3. **Generate (agent-dev only)**: Secure random token for `agent-dev-*` contexts
4. **Error (production)**: Requires `BITBRAT_AUTH_TOKEN` for non-agent-dev contexts

```bash
# Set token manually (optional)
export DEV_MCP_AUTH_TOKEN=your-token-here

# OR let system generate for agent-dev contexts
# (automatic, no action required)
```

### Permission Errors

If you receive a permission error:

```
Permission denied: event.inject.v2 requires "event:inject" permission
```

**Solutions:**
1. Staging/production: use a token whose `api_tokens.permissions` contains `event:inject` (`DEV_MCP_AUTH_TOKEN` or `BITBRAT_AUTH_TOKEN`)
2. Local/agent-dev: check `API_GATEWAY_DEV_AUTO_GRANT: true` in `env/local/api-gateway.yaml`
3. Confirm api-gateway is running and accessible
4. Check api-gateway logs (`ingress.event_inject_denied`, `api_gateway.auth.connection_resolved`)

### Anonymous Users

Event injection is not available for anonymous (unauthenticated) connections, whatever `?userId=` they use:

```
Permission denied: event.inject.v2 is not available for anonymous connections
```

Authenticate with a Bearer token. The only exception is the local-only `API_GATEWAY_DEV_AUTO_GRANT`.

## Staging Validation: Tool-Argument Check

`tools/staging-check/tool-args-check.js` (Sprint 74) checks that a tool call made by the model reaches tool-orchestrator **with its arguments**. Run it after every deploy to a shared context.

- **What it does**: sends one `@BitBrat` chat through api-gateway (the same client and `api` preset as `message.send`) that needs the counter tool with a `name` argument (read-only), waits for the reply, prints the correlationId and the read-only log query for it.
- **Why a reply is not enough**: until Sprint 71 every relayed tool call arrived with `{}` and chat checks still passed. The proof is tool-orchestrator's `toolArgsKeys` for the request ([which event on which path](./tool-orchestrator.md#which-arguments-arrived-log-field-toolargskeys)).
- **Needs**: `npm run build`; a token in `DEV_MCP_AUTH_TOKEN` or `BITBRAT_AUTH_TOKEN`, or in the env of the `bitbrat-dev` server in `.mcp.json`. The token is never printed. tool-orchestrator must log at debug level, and run Sprint 74 code or later (older code logs no correlationId with the argument names).

| Option | Meaning |
|--------|---------|
| `--context <name>` | Execution context (default `staging`). The gateway URL and Docker host come from it (`ContextResolver`). |
| `--verify-logs` | Run the log query and fail unless a tool call for this correlationId logged argument names. |
| `--gateway-url <ws url>` | Skip the context lookup. Needed inside a container, or when the lookup gives a wrong address. |
| `--docker-host <ssh://user@host \| local>` | Docker host for the log query when `--gateway-url` is used. |
| `--text`, `--counter`, `--timeout-ms` | Another prompt (must contain `@BitBrat`), counter name, wait time (default 120000). |

| Exit code | Meaning |
|-----------|---------|
| 0 | A reply arrived (with `--verify-logs`: and a tool call logged argument names) |
| 1 | Cannot connect, the gateway rejected the message, or the log cannot be read |
| 2 | Bad option, no token, or no build |
| 3 | No reply within `--timeout-ms` |
| 4 | `--verify-logs`: reply arrived, but no logged tool call with arguments |

### From the Workstation

```bash
npm run build
node tools/staging-check/tool-args-check.js --context staging --verify-logs
```

Output (token never shown):

```
correlationId:  6d1b05d8-fd5c-4463-814a-558ff3e409dc
reply:          arrived after 6968 ms (type chat.message.received, source llm-bot, 101 characters)
reply names the counter "staging-check-probe": yes

Log query (read-only). It shows the argument names tool-orchestrator received:
  ssh root@<host> 'docker logs --since <time> bitbrat-staging-tool-orchestrator-1 2>&1' | grep <correlationId> | grep toolArgsKeys
  Loki: {service="tool-orchestrator"} |= "<correlationId>" |= "toolArgsKeys"
```

If the address from the context is wrong (`cannot connect to the gateway`), pass both overrides:

```bash
node tools/staging-check/tool-args-check.js --context staging --verify-logs \
  --gateway-url ws://<host>:<api-gateway host port>/ws/v1 --docker-host ssh://root@<host>
```

### Inside a Container on the Context's Network

Use this when the workstation cannot open a connection to the gateway. The Docker host needs no `node`: the script runs in a service image, unchanged, with the build mounted read-only. Copying files to the host is a write on a shared host: agree it first, and remove the directory afterwards.

```bash
# 1. Copy the build, the script and a 0600 env file with the token to the host
ssh root@<host> 'umask 077 && mkdir -p /tmp/staging-check'
rsync -a --delete dist/ root@<host>:/tmp/staging-check/dist/
scp tools/staging-check/tool-args-check.js root@<host>:/tmp/staging-check/
printf 'DEV_MCP_AUTH_TOKEN=%s\n' "$DEV_MCP_AUTH_TOKEN" | ssh root@<host> 'umask 077 && cat > /tmp/staging-check/env'

# 2. Run it on the context's network (service images have /workspace/node_modules)
ssh root@<host> 'docker run --rm --network bitbrat-staging-network \
  --env-file /tmp/staging-check/env -e STAGING_CHECK_ROOT=/workspace/staging-check \
  -v /tmp/staging-check/dist:/workspace/staging-check/dist:ro \
  -v /tmp/staging-check/tool-args-check.js:/workspace/staging-check/tool-args-check.js:ro \
  --entrypoint node bitbrat-staging-llm-bot:latest \
  /workspace/staging-check/tool-args-check.js --context staging --gateway-url ws://api-gateway:3000/ws/v1'

# 3. Run the printed "docker logs ... | grep ..." query on the host, then clean up
ssh root@<host> 'rm -rf /tmp/staging-check'
```

`--verify-logs` is not available inside the container (no Docker CLI there): run the printed query on the host.

---

## Troubleshooting

### MCP Client Reports `Connection closed`

The server process ended before it answered the MCP `initialize` request. The client's log of the server's stderr gives the reason (Claude Code: `~/Library/Caches/claude-cli-nodejs/<project>/mcp-logs-bitbrat-dev/` on macOS).

| stderr | Cause | Fix |
|--------|-------|-----|
| `Cannot find module '…/dist/tools/brat/src/oclif-entry.js'` | The entry in `.mcp.json` runs `npm run brat` in a worktree that has no build | Change the entry to the launcher: see [Connecting an MCP Client](#connecting-an-mcp-client) |
| `[bitbrat-dev-mcp] No brat build found …` | Neither the worktree nor the main checkout has a build | Run `npm install && npm run build` in the directory the line names, then reconnect |
| `Error: No authentication token found` | `MCP_DEV_TOKEN` (or `MCP_AUTH_TOKEN`) is not set for the server process | Set it in the entry's `env` |
| `Could not find repository root (architecture.yaml not found)` | The client started the server outside a BitBrat checkout | Start the client in the repository or a worktree of it |
| `node: command not found`, or no stderr at all | `node` is not on the client's `PATH` | Use the absolute path of `node` as `command` |

Check the launcher by hand. It must print one JSON line that contains `"serverInfo"`, and nothing else, on stdout:

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"check","version":"0"}}}' \
  | MCP_DEV_TOKEN=check node tools/brat/bin/dev-mcp.js --context local 2>/dev/null
```

### Connection Errors

**Error**: `Failed to connect to api-gateway`

**Solutions:**
1. Verify api-gateway is running:
   ```bash
   docker ps | grep api-gateway
   ```
2. Check gateway URL is correct:
   - Local: `ws://localhost:3008`
   - Agent-dev: `ws://localhost:3008`
   - Staging: Check execution context config
3. Check firewall/network accessibility

---

### Timeout Errors

**Error**: `Response timeout after 15000ms`

**Causes:**
- LLM inference taking >15 seconds
- Event routing misconfigured (no egress route)
- Service crash during processing
- Message bus connectivity issues

**Solutions:**
1. Increase timeout:
   ```typescript
   message.send({
     text: 'Complex query...',
     timeoutMs: 30000  // 30 seconds
   })
   ```
2. Check event-router logs for routing errors
3. Check LLM service logs for processing errors
4. Use fire-and-forget for background tasks:
   ```typescript
   message.send({ text: '...', waitForResponse: false })
   ```

---

### Invalid Connector Errors

**Error**: `Invalid connector: "xxx". Allowed connectors: api, discord, twitch, twilio, slack`

**Solution:** Use only supported connectors:
```typescript
// ❌ Bad
event.send({ event: { ingress: { connector: 'custom-platform' } } })

// ✅ Good
event.send({ event: { ingress: { connector: 'discord' } } })
```

---

### Malformed Event Errors

**Error**: `Invalid event.inject.v2 frame: payload.event is required`

**Solution:** Ensure `event` field is provided:
```typescript
// ❌ Bad
event.send({ type: 'chat.message.v1' })

// ✅ Good
event.send({
  event: {  // ← Required wrapper
    type: 'chat.message.v1',
    message: { id: 'msg-1', role: 'user', text: 'test' }
  }
})
```

**Error**: `Invalid event.inject.v2 frame: payload.event must be an object`

**Solution:** Send the event as an object, or as a string holding a JSON object. Arrays and other values are rejected.

---

### No Response Received

**Symptom**: Message sent but no response in result

**Causes:**
- `waitForResponse: false` (expected behavior)
- Egress destination unreachable
- WebSocket disconnected before response

**Solutions:**
1. Verify `waitForResponse: true`
2. Check api-gateway egress logs
3. Check connection status: `client.isClientConnected()`
4. Use fleet.trace to debug message flow

## Use Cases & Examples

### Testing Chat Commands

```typescript
// Test Discord bot command
message.send({
  text: '!weather San Francisco',
  platform: 'discord',
  userId: 'test-user-123',
  waitForResponse: true
})

// Verify response
fleet.trace({ correlationId: '<from-response>' })
```

### Debugging Platform-Specific Behavior

```typescript
// Emulate Twitch chat message
message.send({
  text: '!uptime',
  platform: 'twitch',
  userId: 'viewer_name',
  waitForResponse: true
})

// Check if Twitch-specific annotations applied
// (e.g., subscriber badge, moderator status)
```

### Integration Testing

```typescript
// Test full flow: ingress → routing → LLM → egress
message.send({
  text: 'integration test query',
  platform: 'api',
  waitForResponse: true,
  timeoutMs: 30000
})

// Verify:
// 1. Event routed correctly
// 2. LLM responded
// 3. Response formatted correctly
// 4. Egress delivered to correct destination
```

### Load Testing

```typescript
// Send concurrent messages
const messages = Array.from({ length: 10 }, (_, i) =>
  message.send({
    text: `Load test message ${i}`,
    waitForResponse: false
  })
);

await Promise.all(messages);
```

### EventSub-Style Event with a Raw Payload

```typescript
// Emulate a Twitch follow, with the original platform payload
event.send({
  event: {
    type: 'system.twitch.follow',
    ingress: { connector: 'twitch', source: 'ingress.twitch.eventsub', channel: '#bitbrat' },
    identity: { external: { id: '12345', platform: 'twitch', displayName: 'Viewer' } },
    egress: { destination: 'twitch', connector: 'twitch', type: 'event' },
    externalEvent: {
      id: 'evt-1',
      source: 'twitch.eventsub',
      kind: 'channel.follow',
      version: '2',
      createdAt: '2026-01-01T00:00:00Z',
      metadata: { userId: '12345', userLogin: 'viewer' },
      rawPayload: { user_id: '12345', user_login: 'viewer', followed_at: '2026-01-01T00:00:00Z' }
    }
  },
  waitForResponse: false
})
```

### Custom Event Injection

```typescript
// Inject custom event type for testing new features
event.send({
  event: {
    type: 'custom.feature.test.v1',
    payload: {
      featureName: 'new-feature',
      testData: { key: 'value' }
    },
    ingress: {
      connector: 'api',
      source: 'integration-test'
    }
  },
  waitForResponse: true
})
```

## Security Model

### Permission Enforcement

- **event.inject.v2** requires `event:inject` from the token, on an authenticated principal
- **chat.message.v1** requires no special permission
- `?userId=` sets only the routing/display id; it never grants permissions (Sprint 72)
- Local only: `API_GATEWAY_DEV_AUTO_GRANT` grants `event:inject` to `brat-dev-mcp:*` connections
- Every published event carries the gateway-stamped `ingress.principal` (`injected: true` for event.inject.v2)
- Connector validation prevents forgery
- Routing slip always initialized (prevents manipulation)

### Audit Logging

All event injections logged with **dual identity**:

```json
{
  "realUserId": "brat-dev-mcp:chat",        // Connection (routing/display) id
  "principal": "dev-user",                  // Token owner (Sprint 72)
  "emulatedIdentity": "discord-user-123",   // Emulated user in event
  "emulatedPlatform": "discord",            // Emulated platform
  "emulatedConnector": "discord",           // Emulated connector
  "permissions": ["event:inject"]
}
```

Enables security audits and debugging of platform emulation.

### Security Best Practices

1. **Never commit auth tokens** to version control
2. **Use environment variables** for `BITBRAT_AUTH_TOKEN`
3. **Rotate tokens periodically** in production
4. **Monitor audit logs** for suspicious activity
5. **Limit event:inject permission** to dev/admin users only
6. **Validate all inputs** when building custom events
7. **Test in agent-dev first** before production

## Advanced Topics

### Connection Caching

Dev MCP tools cache WebSocket connections per execution context:

```typescript
// First call: Creates new connection
message.send({ text: 'Message 1' })

// Second call: Reuses cached connection
message.send({ text: 'Message 2' })

// Reconnects automatically if connection lost
```

### Response Correlation

Messages correlated by `correlationId`:

```typescript
const result = await message.send({ text: 'Query' })

// Extract correlationId
const response = JSON.parse(result.content[0].text)
const correlationId = response.correlationId

// Trace full flow
fleet.trace({ correlationId, context: 'local' })
```

### Platform Preset Customization

Override platform presets for custom behavior:

```typescript
event.send({
  event: {
    type: 'chat.message.v1',
    message: { id: 'msg-1', role: 'user', text: 'custom' },

    // Custom Discord setup
    ingress: {
      connector: 'discord',
      source: 'ingress.discord',
      channel: 'custom-channel-id'  // ← Override default
    },
    identity: {
      external: {
        id: '123456789',
        platform: 'discord',
        displayName: 'CustomBot#0001',  // ← Custom display name
        avatarUrl: 'https://...'         // ← Additional metadata
      }
    }
  }
})
```

## API Reference

See also:
- [ApiGatewayClient API](../reference/api-gateway-client.md)
- [Platform Emulation Presets](../reference/platform-presets.md)
- [Event Injection Security](../reference/event-injection-security.md)
- [Troubleshooting Guide](./troubleshooting.md)

## Related Documentation

- **CLAUDE.md**: Pattern examples for coding agents
- **documentation/concepts/agent-dev-contexts.md**: Agent-dev provisioning
- **documentation/guides/brat-fleet.md**: Fleet administration
- **documentation/reference/topic-catalog.md**: Message bus topics
- **src/services/api-gateway/README.md**: API Gateway architecture
