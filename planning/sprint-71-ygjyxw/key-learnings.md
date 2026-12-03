# Key Learnings – sprint-71-ygjyxw

## Learning Records

### LEARN-001 – Validate LLM tool use by the arguments a tool receives, not by the reply

- Statement: A chat reply proves that the LLM path runs, not that tools get their arguments; validation of LLM tool use must check the arguments that reach the tool for at least one argument-taking tool.
- Kind: process
- Derived from: OBS-005, OBS-006, FOLLOW-005; REQ-024, REQ-026, REQ-028
- Applies when: validating llm-bot, tool-orchestrator, MCP bridges or tool schemas on any environment.
- Does not apply when: the change cannot affect tool invocation.
- Recommended action: send a chat that requires a specific tool argument and check `mcp_server.tool_call.raw_params` `toolArgsKeys` (tool-orchestrator) and the tool's own validation, in addition to `llm_bot.processed`.
- Confidence: high
- Tags: [llm-bot, mcp, staging-validation, tool-calls]
- Supersedes: none

### LEARN-002 – @modelcontextprotocol/server 2.0.0 passes arguments only to tools registered with a schema

- Statement: In `@modelcontextprotocol/server` 2.0.0 a tool registered without `inputSchema` is called as `(ctx)` and `ctx` carries no arguments; a tool registered with a schema is called as `(args, ctx)`.
- Kind: technical
- Derived from: OBS-005, OBS-007; `createToolExecutor` in the SDK; `2dcff5b9`
- Applies when: registering MCP tools whose arguments are validated elsewhere (aggregators, proxies) or whose schema is JSON Schema rather than Zod.
- Does not apply when: a different SDK version changes the calling convention (re-check `createToolExecutor`).
- Recommended action: always pass an `inputSchema` (Zod, `fromJsonSchema()`, or a Standard Schema with `~standard.jsonSchema` and a pass-through `validate`), and test tool calls through a real `Client` over `InMemoryTransport.createLinkedPair()` rather than by mocking `registerTool`.
- Confidence: high
- Tags: [mcp, mcp-sdk, tool-orchestrator, testing]
- Supersedes: none

### LEARN-003 – Bound message-bus retention when a stream is created by code

- Statement: A JetStream stream created by application code with server defaults keeps every message forever; retention must be set by the code that creates the stream and checked against declared configuration.
- Kind: architecture
- Derived from: OBS-002, PART-001; REQ-018, REQ-020
- Applies when: adding a publisher, a periodic event, or a stream; reviewing `architecture.yaml` infrastructure declarations that no runtime code reads.
- Does not apply when: retention is managed outside the application and verified there.
- Recommended action: give high-frequency messages a per-message TTL, keep a stream-wide `max_age` (7 days here, `NATS_STREAM_MAX_AGE_SECONDS`), and keep a test that compares code defaults with `architecture.yaml`.
- Confidence: high
- Tags: [nats, jetstream, retention, configuration-drift]
- Supersedes: none

### LEARN-004 – Treat nats.js stream updates as read-modify-write

- Statement: `jsm.streams.update()` in nats.js 2.x re-reads the stream and writes back the whole config, so concurrent processes that each manage one setting can undo each other.
- Kind: technical
- Derived from: OBS-003; `405673ba`
- Applies when: several Bits or processes adjust the same JetStream stream at startup.
- Does not apply when: a single process owns all stream configuration.
- Recommended action: write every managed field in each update and retry once on failure; rely on the server refusing irreversible downgrades (such as turning `allow_msg_ttl` off) to turn stale writes into errors rather than silent reverts.
- Confidence: high
- Tags: [nats, concurrency, stream-config]
- Supersedes: none

### LEARN-005 – Check git-ignored deploy inputs in a sprint worktree before the first remote deploy

- Statement: A new git worktree contains only tracked files, so git-ignored deploy inputs such as `.secure.<context>/.env` and credential files are missing until copied.
- Kind: tooling
- Derived from: OBS-004, FOLLOW-004; REQ-023
- Applies when: deploying from a sprint worktree to any remote context.
- Does not apply when: deploying from the main checkout that holds the files.
- Recommended action: before the first deploy, list the git-ignored files the deploy reads (`.secure.<context>/`, `env/<context>/`) and compare names with the main checkout; copy without reading contents, and verify with `cmp`.
- Confidence: high
- Tags: [worktree, deploy, secrets, staging]
- Supersedes: none

### LEARN-006 – State and quantify irreversible effects before asking to deploy

- Statement: When a deploy makes permanent or destructive changes on a shared environment, the confirmation request should name each one and its measured size.
- Kind: collaboration
- Derived from: PART-002; REQ-021, REQ-022, REQ-023
- Applies when: a deploy changes stream settings, deletes data, or applies migrations on shared environments.
- Does not apply when: the change is fully reversible and isolated.
- Recommended action: measure read-only first (here: 7,812 messages older than 7 days, 8,464 actually deleted) and list "cannot be undone" items explicitly in the question.
- Confidence: medium
- Tags: [staging, human-approval, destructive-change]
- Supersedes: none

### LEARN-007 – Read container logs for evidence in the first minutes after a deploy

- Statement: On staging, Loki can miss several minutes of logs right after a deploy because promtail is recreated with the other containers.
- Kind: tooling
- Derived from: OBS-008; REQ-026
- Applies when: collecting post-deploy evidence on the staging docker context.
- Does not apply when: promtail was not restarted.
- Recommended action: use `docker logs --since <deploy end>` on the container for immediate checks; use Loki for older history.
- Confidence: medium
- Tags: [loki, observability, staging-validation]
- Supersedes: none

### LEARN-008 – `importedAt` is not an import signal for compositions

- Statement: tool-orchestrator re-registers compositions on every start, which rewrites their `importedAt`; only MCP-imported rows keep `importedAt` as an import marker.
- Kind: technical
- Derived from: FOLLOW-010; REQ-024 finding 3
- Applies when: checking for re-imports or self-imports in `platform_tool_registry`.
- Does not apply when: rows have `source: mcp`.
- Recommended action: exclude `source = 'composition'` from `importedAt`-based import checks.
- Confidence: medium
- Tags: [tool-registry, verification]
- Supersedes: refines Sprint 70 LEARN-002 (use `importedAt` to detect imports)
