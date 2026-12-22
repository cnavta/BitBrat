# Key Learnings – sprint-382-p20ryw

## Learning Records

### LEARN-001 – Verify the running digest, not the tag, after deploying a prebuilt image

- Statement: A deploy of a prebuilt registry image can report success while the container still runs an old build under the same tag; only the container's image digest proves which build runs.
- Kind: tooling
- Derived from: OBS-001; REQ-003; BL-002
- Applies when: A Bit uses `image:` (no `entry`) with a floating tag such as `:latest`, on any Docker host.
- Does not apply when: The service is built by `brat` from source, or the image is pinned by digest.
- Recommended action: After such a deploy, compare `docker inspect <container> --format '{{.Image}}'` with the registry digest for the tag. Since 6f5686e6, `brat bit deploy` pulls these images; confirm the log shows `Pulling prebuilt image(s)`.
- Confidence: high
- Tags: [deploy, docker-compose, prebuilt-image, staging]
- Supersedes: none

### LEARN-002 – A health check must fail when its probe route is missing

- Statement: A health check that treats every non-401/non-5xx response as healthy passes on a server that lacks the probed route (404), so it cannot distinguish a stale image.
- Kind: technical
- Derived from: OBS-002; BL-006
- Applies when: The health probe hits a protocol endpoint (e.g. MCP `/mcp`) that legitimately answers 4xx to a plain GET.
- Does not apply when: A dedicated health route returning 200 exists.
- Recommended action: Accept the specific 4xx the endpoint returns without a session (400/405) and treat 404 as unhealthy; test the command against both the new and the previous image.
- Confidence: high
- Tags: [healthcheck, mcp, docker-compose]
- Supersedes: none

### LEARN-003 – Tool namespaces hide tools but do not block execution

- Statement: In tool-orchestrator, namespace membership (including `unassigned/<origin>`) controls MCP tool listings only; `POST /v1/tools/:tool` and `ToolGateway.execute` run any registered tool by ID.
- Kind: architecture
- Derived from: OBS-005; FOLLOW-001
- Applies when: Deciding whether narrowing `toolNamespaces` patterns makes a tool unusable.
- Does not apply when: An execution-time namespace gate has been added (not the case as of 2026-12-22).
- Recommended action: Do not rely on `unassigned` as a security control; use RBAC or tool status, or implement FOLLOW-001.
- Confidence: high
- Tags: [tool-namespaces, tool-orchestrator, rbac, reflex]
- Supersedes: none

### LEARN-004 – Test exact-match reflexes with the bare command

- Statement: Reflexes with `match.type: exact` on `message.text` only fire for the exact command text; adding `@BitBrat` prevents the match, and `!` commands reach the reflex Bit without the mention.
- Kind: process
- Derived from: OBS-006; REQ-007
- Applies when: Verifying a reflex through `message_send` on staging.
- Does not apply when: Verifying an llm-bot reply, which still needs `@BitBrat` to avoid the router DLQ.
- Recommended action: Read the reflex's `match` before choosing the test text; trace by correlation ID through reflex and tool-orchestrator logs.
- Confidence: high
- Tags: [reflex, staging, chat-check]
- Supersedes: none
