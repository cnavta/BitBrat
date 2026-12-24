### Added

- `agent.sendProgressUpdate` is provided by the utility Bit (namespace `chat/progress`): an agent can send up to 3 short updates per request to the user who made it, in the channel the request came from.
- Compositions can read their caller: `context` holds `userId`, `sessionId` and `timestamp`, and a reference pointer can contain `{{userId}}`.
- `composition.register` returns the composition's namespaces, and a warning when it cannot be called yet.
- `brat bit deploy` watches the containers it started and reports, per service, those that exit, restart or stay unhealthy; it also lists Compose variables that are not set.

### Changed

- **Tools in `unassigned/*` are refused for every caller**, not only hidden from MCP listings (REST 403). A newly registered composition cannot be called until `architecture.yaml` `toolNamespaces` maps it.
- `image.generate_with_notes` version 2 uses the notes of the calling user (`user.fact.<platform>:<userId>.notes`) instead of one fixed user's.
- image-gen-mcp's rate limit (one image per user per 5 minutes by default) now applies to the real user, and no user ID is stored with an image.
- `brat bit deploy --all` keeps the host port of every service that is already running.

### Removed

- The `agent.sendProgressUpdate` stub in tool-orchestrator, which reported success without sending anything.

### Fixed

- `composition.register`, version lookups and `composition.delete` work on PostgreSQL.
- Composition steps can use the tool names that `composition.list_tools` returns; before, they registered but failed when called. A new version takes effect at once instead of after up to 5 minutes.
- Tools, resources and prompts on every Bit receive the caller's user, roles and correlation ID.
- A namespace change made by the startup sync reaches connected MCP clients without restarting them.
- A deploy to a context syncs that context's secure directory, and scaffolding a context no longer overwrites the root `.env.brat`.
