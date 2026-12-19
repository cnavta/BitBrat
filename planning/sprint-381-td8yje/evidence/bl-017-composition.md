# BL-017: image.generate_with_notes Replaces grockle on Staging (2026-12-19)

Definition: `bl-017-image-generate-with-notes.yaml`, also published as `examples/compositions/image-generate-with-notes.yaml`. It is grockle v2 with `mcp:get_state` → `mcp:state.get`, `mcp:generate_image` → `mcp:image.generate`, and step `generate_image` → `image`.

## What Ran

| Step | Result |
|---|---|
| Backup | `compositions_backup_s381_grockle` (1 row, `grockle:1`); `platform_tool_registry_backup_s381_grockle` (1 row, `grockle`) |
| `composition.register` (tool-orchestrator root `/mcp`, from inside its container; helper `bl-017-mcp.sh`) | **Failed**: `Invalid composition data: missing required fields (name, version, contentHash, metadata, spec)`. Nothing was written. |
| Fallback: insert in grockle's stored shape | `compositions` row `image.generate_with_notes:1`, version 1, `content_hash` = compiler hash `a0003fb6…77ea`, `definition` = the raw definition (`apiVersion, kind, metadata, spec`), the same keys as `grockle:1` |
| `composition.delete {name: grockle, version: 1}` | `success: true`; the `compositions` row and the registry row `grockle` were removed |
| `docker restart bitbrat-staging-tool-orchestrator-1` | `compositions.loaded {count: 1, names: [image.generate_with_notes]}`; registry row `image.generate_with_notes`: namespaces `["chat/creative"]`, status active, toolIds `mcp:state.get`, `mcp:image.generate` |
| `tools/list` on `/mcp/chat/creative` | `image.generate`, `image.generate_with_notes` |
| Test call through `/mcp/chat/creative` | **isError**: `Sequential composition failed at step 1/2 (tool: mcp:state.get): … keys: expected array, received undefined`. No image URL. |

## Findings (Both Predate This Sprint)

1. **`composition.register` cannot store anything on Postgres.** `CompositionRegistry.register` (`src/common/composition/registry.ts:275`) stores `{id, name, version, contentHash, definition, compiled, …}`. `PostgresCompositionStore.put` (`src/common/composition/postgres-composition-store.ts:89`) requires top-level `metadata` and `spec`, so it always throws. The only stored composition (`grockle:1`, content hash `grockle-v1-fixed-…`, 2026-09-04) was inserted by hand.
2. **tool-orchestrator does not run composition steps.** `ToolGateway.executeComposition` → `executeSequential` (`src/apps/tool-orchestrator-service/modules/gateway/tool-gateway.ts:1150`; unchanged since Sprint 60) calls each ID in `sourceMetadata.composition.toolIds` with the composition's own input. It ignores `steps[].with`, `$ref`, `if` and `return`, so `state.get` receives `{description}`. grockle took the same path, and this sprint did not touch `tool-gateway.ts` (`git diff b146af01..HEAD` has no hunks). The invocation metric still records `status: success` because the error is returned as an `isError` result, not thrown.

Effect on chat: in the BL-018 image check the model called `image.generate_with_notes`, got the error, then called `state.get` and `image.generate` itself and returned an image URL. That one chat generated two images.
