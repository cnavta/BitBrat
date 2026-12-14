# BL-019 – admin-ui API walk on staging (partial, 2026-12-14)

Target `http://staging.bitbrat.lan:3028` (admin-ui from the human's deploy of this branch). Staging write approved by the human in REQ-017: one new `api_tokens` row, id prefix `1cbffb64`, `userId` `sprint-75-check`, permissions `["tool:inspect"]` only, `expires_at` 2026-12-21. The token is in `/tmp/s75/admin-token.txt` (mode 0600), never printed or committed. Earlier candidates the human offered (a row hash and two UUIDs) were not tokens (401 / hash mismatch).

| AC | Result |
|---|---|
| Sign-in | `POST /auth/token` 200; `/api/v1/session` shows uid `sprint-75-check`, permissions `["tool:inspect"]`, tools module permitted |
| AC-14 (401 part) | Without credentials `catalog`, `configurations`, `comparison`, `inspection`, `explanation` all 401. The 403 part (token without the permission) was NOT walked: every other row holds `tool:inspect` and making a permissionless token is another staging write; covered by unit tests only |
| AC-1 | `catalog?q=tavily` lists `mcp:tavily-extract`, `mcp:tavily-search` with ID, canonical name, source, status, namespaces `["tavily-web-search"]` (also shows migration 036 result). `q=zzzzqq` total 0 |
| AC-4 | `comparison?a=root&b=consumer:llm-bot` 200: 289 rows, summary same 38 / spelling 0 / only-root 251 / only-llm-bot 0 / indeterminate 0; side a one endpoint (`root`, complete), side b four (`ns:utility`, `ns:image-gen-mcp`, `ns:domain`, `ns:creative/image`, all complete), each with a capture time |
| AC-5 | One row (`tool:grockle`) carries several advertisements on one side and appears once (the exact "two endpoints" wording was not isolated) |
| AC-6 | All 289 rows have identity kind `registry`; no unasserted name existed in this data, so AC-6 was NOT exercised |
| AC-2 | `inspection?sel=adv:ns:ai/generation|<advertised name>` resolves to registry tool `grockle` |
| AC-9 | **Partly failed.** `inspection?sel=tool:grockle` returns the registry record, advertisements, observations, but `fields.composition = "unavailable"`, `missing = ["composition-definition"]`: no steps, condition, calls or bindings. Cause found: tool-orchestrator `composition.get` finds `grockle` (log `registry_get_succeeded`, version 1) but returns `latest.compiled`; the staging `compositions` row (id `grockle:1`) holds a bare definition (keys kind, spec, metadata, apiVersion; metadata version 2) with no compiled record, so the tool returns an empty body and admin-ui reports the composition as unavailable. This is stored-data/orchestrator behaviour that predates admin-ui; admin-ui degrades as designed. Fix would be re-registering grockle (a staging write, not done) |
| AC-10 | `fields`: accessRequirements present, outputSchema `not-recorded`. The fixed note text was not checked in this walk |
| Explanation | `explanation?tool=grockle&endpoint=ns:ai/generation` 200 outcome `advertised`, derivation `namespaced` |

Not walked: AC-3 (needs orchestrator stopped), AC-7 (needs a failing endpoint), AC-8 (browser behaviour), AC-11 to AC-13 (browser/dev MCP). Remaining BL-042 items: llm-bot `/_debug/mcp` comparison and `_meta` baseline.

## Correction 2026-12-14 (REQ-018): the AC-9 cause above was incomplete; re-registering will not fix it

Reading `src/common/composition/registry.ts` before re-registering `grockle`: `get()` without a version calls `listVersions()`, which returns the raw `store.query` rows, and returns `latest.compiled`. The Postgres `compositions` table has no `compiled` column (columns: id, name, version, content_hash, definition, created_at, updated_at), so `compiled` is undefined for every stored composition and `composition.get` answers with an empty body. Only `list()` compiles the definition on load. So the staging row is not malformed: any composition read through `composition.get` on Postgres behaves this way, and a fresh `register` would be deduplicated by content hash (returns the existing row) or store the same shape. Re-registration was therefore NOT done (no staging write). The real fix is a code change in `CompositionRegistry.get` (compile `definition` when `compiled` is missing, as `list()` does); it is outside the admin-ui files and has not been made.

## Fix 2026-12-14 (REQ-019): `CompositionRegistry` compiles stored definitions

`src/common/composition/registry.ts`: new private `compiledOf(record)` used by `get()` (latest and by version), `getById()` and the deduplicated path of `register()`. It returns `record.compiled` when present; otherwise it compiles the row's `definition` and sets the row's `id` and `version` (the stored definition's own metadata version can differ, as with staging `grockle`: row 1, definition 2); a row with neither throws a `RegistryError` instead of answering `undefined`.

Verification: 5 new tests in `registry.test.ts` (26 in the file; 149 in `src/common/composition`); 2 mutants (revert the latest path; drop the version override) each failed 3 of the tests, then the file was restored; `tsc` clean; eslint clean on both files; `npm run build` exit 0. Full `npx jest --forceExit --silent`: first run 1 test failed (I did not capture its name), the next two runs passed, last: 579 suites passed (38 skipped), 6998 tests passed (+5 vs 6993), 317 skipped, 42 todo. The one-off failure is therefore unexplained (earlier sprint notes list flaky wall-clock thresholds as a known risk).

Not deployed. AC-9 on staging needs tool-orchestrator rebuilt and redeployed (the human's step), then `inspection?sel=tool:grockle` re-walked.

## AC-9 re-walk 2026-12-14 (REQ-020), after the human rebuilt and redeployed staging

Both `bitbrat-staging-tool-orchestrator-1` and `bitbrat-staging-admin-ui-1` were recreated at 15:43 UTC. admin-ui is now on host port **3027** (it was 3028); the overlay's `ADMIN_UI_PUBLIC_URL` (3027) is correct again. The existing session cookie still worked (same session secret, token row unchanged). I did not find the fix text inside the orchestrator container (my grep path was wrong), so deployment of the fix is shown by behaviour, not by file.

`GET /api/v1/tools/inspection?sel=tool:grockle` -> 200: `fields.composition = "present"`, `missing = []`; composition `grockle` version 1 (the row's version), strategy sequential, `relationship: "declared"`, returns `imageUrl`; three steps: `retrieve_notes` (call `mcp:get_state`, found), `prepare_prompt` (value step with an `exists` condition and bindings), `generate_image` (call `mcp:generate_image`, found, binding from `prepare_prompt`). That is the AC-9 content: steps, the condition, the two calls resolved to registry tools, bindings, labelled as declared. **AC-9 passes.**
Note: the refresh query parameter takes `1`, not `true` (`refresh=true` returns 400 invalid_request).

## Close-out 2026-12-14 (REQ-028)
The backlog names the evidence file `bl-019-staging-api.md`; the record is this file. Shown on staging through the API: AC-1, AC-2, AC-4, AC-5, AC-9 (after the CompositionRegistry fix), AC-10 (fields, and the fixed note in the browser, BL-024), AC-14 (401 part), the explanation route; AC-8 was walked in the browser (BL-023) and AC-12 through the dev MCP tools (BL-026).
Not shown live, with reasons, assigned to BL-038 where something can still be done:
- AC-3 "Catalog unavailable" and AC-7 (a failing endpoint): automated tests only (plan decision P-7, would need a stopped staging container). "No tools match" was shown live.
- AC-6 (an unasserted name stays its own row): staging has no such name (289 of 289 rows carry registry identity); automated tests only. Assigned to BL-038 in case data with an unasserted name exists then.
- AC-14 403 part (a token without the permission): every token row holds `tool:inspect`; making one without it is a staging write. Automated tests only; assigned to BL-038 (a second person signing in without access would show the 403 path through OAuth, BL-039).
Deviation from "this item makes no staging write": the token row `1cbffb64` was created for this walk with the human's approval (REQ-017); the grockle re-registration (REQ-018) was not done.

BL-019 is done.
