# BL-023 – comparison view and configuration picker (code and tests done 2026-12-14; browser walk pending)

Files (`web/admin-ui/src/modules/tools/`): `comparison-view.tsx`, `configuration-picker.tsx`, `observation-status.tsx`, `notices.tsx` (the catalog's failure notice, now shared), `routes.tsx` (adds `/tools/compare` and a "Tool workbench views" navigation), styles in `src/styles.css`, tests `comparison-view.test.tsx` (18).

Behaviour: two pickers (a preset select and a multi-select of namespaces; the namespace choice is written as `ns:<path>[,<path>]`; controls are derived from the URL); nothing is read until both `a` and `b` are set; each side shows its configuration label and a captioned table of endpoints with capture time, state (Complete / Partial / Failed) and tool count; a failed endpoint shows `code: message` and a Retry that reads again with `refresh=1` while the earlier results stay; one table row per identity, cells `endpoint: name` per side (buttons that push `sel=adv:…`), the tool name pushes `sel=tool:…`, a text badge (Same, Different spelling, Only on A, Only on B, Indeterminate), evidence "registry ID asserted by endpoint" (or "(no registry record)") or "unresolved"; presence unknown reads "Unknown (capture incomplete)", absent reads "Absent"; "Differences only" (`diff=1`) and a row filter (`q`) work on the rows in the browser, the request is the same; Refresh keeps `a b diff q sel`, never writes `refresh` to the URL, and keeps the earlier table while it runs; a selection that is no longer advertised shows "The selected item is no longer advertised"; Catalog and Compare links carry `env`, `a` and `b`.

Verification: `npm run test:web` 13 files, 194 tests passed (176 after BL-022); `npm run lint:web` clean; `npm run build:web` exit 0. Mutation run: 27 mutants in the four files; 23 caught at once; 4 survivors (an ineffective mutant that hit a code comment, "absent" text, and the replace/push mode of the filter and of the selection) were closed with two new assertions and a history test, then re-run: all caught.

Known limits: the "registry ID asserted by endpoint" wording is per row, as the contract carries one identity per row; the "keeps the registry record" part of the no-longer-advertised case belongs to the inspector (BL-024). Two earlier tests changed again: the deep-link and login tests now also accept the heading "Compare configurations".

NOT done (BL-023 stays in progress): the browser walk of AC-4, AC-5, AC-6 and AC-8 on staging, which needs a deploy of this build. AC-6 cannot be seen in the current staging data (all 289 rows resolve to registry IDs); it stays a test-only check unless the data changes. AC-7 is the Vitest case "keeps the completed captures when an endpoint failed" (P-7).

## Browser walk 2026-12-14 (REQ-025), staging admin-ui `http://staging.bitbrat.lan:3028`

Redeployed by the human (container started 18:19:03 UTC; the served bundle contains "Why absent here"). Headless Chrome via the IDE's chrome-devtools CLI, throwaway profile (started and stopped by me), token sign-in through the page form; the deep link `/tools/compare?env=staging&a=root&b=consumer:llm-bot` went through `/login` and came back.

- **AC-4**: heading "Compare configurations"; side A "Root" with endpoint `root` (Complete, 289, capture 18:43:26 UTC); side B "llm-bot as deployed" with `ns:utility` 25, `ns:image-gen-mcp` 12, `ns:domain` 1, `ns:creative/image` 1, all Complete with capture times; 289 rows; badges Same 38, Only on A 251, none else, matching the API walk (BL-019).
- **AC-5**: the composition `grockle` is one row, advertised by `root`, `ns:creative/image` and `ns:domain` (badge Same, "registry ID asserted by endpoint").
- **AC-8**: with `q=grockle&sel=tool:grockle`, clicking Refresh left the URL unchanged, the `grockle` row still marked (`aria-current`), the inspector still open, no "no longer advertised" notice. (Also seen: with Differences only on, the `Same` row `grockle` is hidden, as designed.)
- **AC-6**: not seen in the browser: all 289 rows resolve to registry IDs on staging, so no unresolved name exists. Covered by tests only (deviation from the acceptance wording; the data cannot show it).
- **AC-7**: Vitest case with a failing endpoint (P-7).
- Console: no errors.

BL-023 is done with the AC-6 limitation above.
