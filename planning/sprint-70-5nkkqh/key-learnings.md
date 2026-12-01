# Key Learnings – sprint-70-5nkkqh

## Learning Records

### LEARN-001 – Base-class hooks need a subclass guard

- Statement: A behavior added to `Bit.start()` or `Bit.close()` does not reach Bits that override those methods without calling `super`; base-class unit tests cannot detect this.
- Kind: technical
- Derived from: OBS-001; commit `59d71221`
- Applies when: adding startup or shutdown behavior to the Bit base class.
- Does not apply when: the behavior lives in a resource manager or profile hook that every Bit runs regardless of overrides.
- Recommended action: expose the behavior as a protected method, and add a source-guard test that every `src/apps` Bit overriding the method calls `super` or the protected method.
- Confidence: high
- Tags: [bit-base-class, lifecycle, testing]
- Supersedes: none

### LEARN-002 – Use `importedAt`, not `lastUpdatedAt`, to detect tool imports

- Statement: In `platform_tool_registry`, `lastUpdatedAt` changes on every row at orchestrator startup and every `HEALTH_UPDATE_INTERVAL_MS` because of the HealthUpdater; only `importedAt` marks an import.
- Kind: technical
- Derived from: OBS-002
- Applies when: verifying that no tools were (re)imported, e.g. self-import checks.
- Does not apply when: measuring health-check freshness.
- Recommended action: write pass conditions against `importedAt` (and row counts and ids).
- Confidence: high
- Tags: [tool-orchestrator, tool-registry, verification]
- Supersedes: none

### LEARN-003 – On docker contexts, env overlays are global

- Statement: `brat bit deploy` on docker-compose contexts merges all `env/<ctx>/*.yaml` into one `.env.brat` loaded by every container, so per-service overlay files do not scope values to a service.
- Kind: tooling
- Derived from: OBS-004
- Applies when: enabling a flag for a subset of Bits on local or staging docker contexts.
- Does not apply when: Cloud Run or other platforms resolve env per service (not verified this sprint).
- Recommended action: put cross-Bit flags in `global.yaml`, and control exposure by which containers are redeployed, or by flag logic keyed on service name.
- Confidence: high
- Tags: [brat, env-overlays, feature-flags, staging]
- Supersedes: none

### LEARN-004 – Staging deploys go through `bit deploy --all`

- Statement: Single-service `bit deploy <svc>` fails against remote ssh docker hosts; `bit deploy --all --context staging` works and recreates infrastructure whenever `.env.brat` changes.
- Kind: tooling
- Derived from: OBS-003; PART-003
- Applies when: planning staging validation until FOLLOW-001 is fixed.
- Does not apply when: deploying to the local docker context, or after the single-service remote path is fixed.
- Recommended action: plan staging E2E as a full-stack deploy, warn about infrastructure restarts, and confirm `gcloud auth print-access-token` works before starting (the staging pre-deploy hook needs it).
- Confidence: high
- Tags: [brat, staging, deployment]
- Supersedes: none

### LEARN-005 – Probe the live environment read-only before finalizing design

- Statement: Read-only inspection of staging (schema, persisted records, container env names) found three design-affecting facts before deployment: watcher-path self-import, the required MCP auth reference, and the real tool-registry schema.
- Kind: process
- Derived from: OBS-006; PART-002
- Applies when: a feature consumes or writes data and configuration that already exist in a shared environment.
- Does not apply when: the environment is empty or the feature is purely additive with no reads.
- Recommended action: schedule read-only probes (`PGOPTIONS=default_transaction_read_only=on`, env var names only, DDL dry runs in BEGIN/ROLLBACK) during planning.
- Confidence: medium
- Tags: [staging, verification, planning]
- Supersedes: none

### LEARN-006 – JetStream consumers without an ack are masked by dedupe

- Statement: A BitBrat `onMessage` handler defaults to `explicit` ack; one that never acks gets every message redelivered after `NATS_ACK_WAIT_SECONDS` (60), which the in-process dedupe silently drops until the consumer restarts.
- Kind: technical
- Derived from: OBS-007
- Applies when: adding or reviewing `onMessage` subscriptions without an `ack` option.
- Does not apply when: the subscription sets `ack: 'auto'` or the handler always calls `ctx.ack()`.
- Recommended action: always ack in a `finally` (as the lifecycle handlers do); `src/common/__tests__/on-message-ack-guard.test.ts` now enforces this. To check live, read the consumer (`nats consumer info BITBRAT <durable>`: Outstanding Acks, Redelivered Messages) or grep `message_consumer.dedupe.drop`.
- Confidence: high
- Tags: [nats, jetstream, message-bus, idempotency]
- Supersedes: none

### LEARN-007 – Serialize per entity when related events arrive on separate subscriptions

- Statement: BitBrat subscriptions deliver concurrently, so check-then-act guards (stale-instance, duplicate) on shared per-entity state race when two related topics (for example started/stopped) carry events for the same entity close together.
- Kind: architecture
- Derived from: OBS-008; verification-report.md §3.3; commit `82b8cba1`
- Applies when: a consumer handles several topics that mutate the same entity's state and relies on read-compare-write guards.
- Does not apply when: a single subscription handles all events for the entity in order, or writes are atomic compare-and-set in the store.
- Recommended action: serialize per entity key inside the consumer (a promise chain keyed by id, as in `BitLifecycleCoordinator.runExclusive`), and add a `Promise.all` test of the conflicting pair in both orders. Revisit if the consumer is scaled past one replica.
- Confidence: high
- Tags: [concurrency, message-bus, tool-orchestrator, lifecycle]
- Supersedes: none

### LEARN-008 – Include one user-visible round trip in every staging check

- Statement: A sprint can pass all of its own staging checks while the platform's main path (chat in, reply out) is broken; Sprint 70 was handed off twice with llm-bot failing every request.
- Kind: process
- Derived from: OBS-009; REQ-010
- Applies when: any staging validation, especially for sprints that change what feeds the LLM (tools, prompts, routing).
- Does not apply when: the environment has no LLM path deployed.
- Recommended action: end every staging validation with one `message.send` (platform `api`, `waitForResponse: true`) and a `fleet_trace` of its correlation id; also check Loki for the last successful `llm_bot.processed` before deploying, to separate pre-existing failures from new ones.
- Confidence: high
- Tags: [staging, verification, llm-bot]
- Supersedes: none

### LEARN-009 – Enforce provider limits where the provider request is built

- Statement: tool-orchestrator capped tool names at OpenAI's 128 characters, but llm-bot then added `mcp_`; a cap applied upstream cannot know what downstream hops add.
- Kind: technical
- Derived from: REQ-010; commit `20867e81`
- Applies when: names, sizes or counts must satisfy an external API limit after passing through several services.
- Does not apply when: the limiting service builds the final request itself.
- Recommended action: validate and bound at the last hop (llm-bot `ToolRegistry.getToolName`), with a stable hash suffix so names stay unique; treat upstream caps as best effort.
- Confidence: high
- Tags: [llm-bot, tools, openai, limits]
- Supersedes: none

### LEARN-010 – Verify a state change at the consumer, not at the row

- Statement: Sprint 70 deprecated tools correctly in the registry, but tool-orchestrator served every row regardless of status, so clients never noticed.
- Kind: technical
- Derived from: OBS-010; commit `a6046333`
- Applies when: a feature changes a status flag that is supposed to change what other services see.
- Does not apply when: the flag is only read by the service that writes it.
- Recommended action: put the consumer's view in the acceptance criteria (for tools: what `tools/list` returns to llm-bot), test the read path with mixed statuses, and check when the consumer reads (llm-bot lists tools only on connect, so a transient state at that moment sticks).
- Confidence: high
- Tags: [tool-orchestrator, tool-registry, verification]
- Supersedes: none
