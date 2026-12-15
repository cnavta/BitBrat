# BL-025 – share menu, link states and the keyboard path (code and tests done 2026-12-14; browser check pending)

Files: `web/admin-ui/src/lib/agent-call.ts` (+test), `modules/tools/{share-menu.tsx,announce.ts,routes.tsx}`, view wiring in `catalog-view.tsx`, `comparison-view.tsx`, `inspector-panel.tsx`, styles; tests `share-and-links.test.tsx` (13), `agent-call.test.ts` (4), `styles.test.ts` (+1 pair).

- **Copy link**: this page's address with `env` (added when the address had none) and never `refresh` (a test puts `refresh=1` in the address). The outcome is announced ("Link copied") through the shell's one live region; when the clipboard refuses, the text appears in a read-only box and "Link could not be copied; it is shown below" is announced.
- **Copy for agent**: `tools.catalog` (`query`, `namespace`, `source`, `status`, `a`, `b`), `tools.compare` (`a`, `b`, `differencesOnly` always written out because the tool defaults to true) and `tools.inspect` (`selection`, `a`, `b`), each with `context` set to the environment; tested for a catalog, a comparison and an inspection. The tools themselves are BL-026.
- **AC-11 (automated)**: two different principals open the same URL; the comparison requests are identical, each page shows its own capture times, and the filter and Differences-only state are restored from the URL. The two-person walk on staging is BL-038.
- **AC-13**: a person without `tool:inspect` opening a link sees "No access" with their own platform ID and how access is granted, and no tool read is made; a link for another environment shows "This link is for environment production; you are on staging." before any read, with a link to the same inquiry on this environment (new `WrongEnvironment` guard in `routes.tsx`; the server's `environment_mismatch` stays as a second line); a gone selection says "The selected item is no longer advertised"; a selection the recipient may not read shows only "Not accessible or no longer present".
- **Live region**: a finished comparison capture is announced ("Comparison captured", or "...; 1 endpoint failed"); a test asserts exactly one `aria-live` element and one `status` role in the page.
- **Keyboard only**: a Testing Library test opens the comparison, Tabs to a tool, Enter opens the inspector (focus on its heading), Tabs to a referenced call, Enter follows it, Tabs to "Back to grockle", Enter returns, never using a pointer.
- **Contrast** (WCAG ratio, from `styles.css`; the test requires at least 4.5 and now also checks danger on the page background): light: text/bg 16.91, text/surface 15.49, muted/bg 7.87, muted/surface 7.21, link/bg 7.21, link/surface 6.60, danger/surface 7.19, danger/bg 7.85, accent-text/accent 7.21; dark: text/bg 15.18, text/surface 13.56, muted/bg 8.56, muted/surface 7.65, link/bg 8.68, link/surface 7.75, danger/surface 8.10, danger/bg 9.07, accent-text/accent 8.24.

Verification: `npm run test:web` 17 files, 236 tests passed; `npm run lint:web` clean; `npm run build:web` exit 0. Mutation run: 17 mutants in the share menu, the agent mapping, the environment guard, the announcements; 16 caught at once; the survivor (empty values in the agent mapping) was closed with a unit test and re-run: caught.

NOT done (BL-025 stays in progress): a browser check of the share menu and the wrong-environment page on a deployed build (the clipboard behaviour in a real browser, the live-region text), planned for the next deploy together with BL-026 and BL-032 work; the two-person AC-11 walk is BL-038.

## Staging browser walk (2026-12-14, REQ-029)

The human redeployed (admin-ui container started 19:24:09 UTC, healthy, published on **3027** again; it was 3028 before). The served bundle contains "Copy for agent" and "Open the same inquiry on". Headless Chrome through the IDE's chrome-devtools CLI with a throwaway profile, started and stopped by me (status afterwards: not running). Signed in through the token form with the sprint-75-check token (never printed).

- **Deep link through sign-in**: `/tools/compare?env=staging&a=root&b=consumer:llm-bot&q=grockle&sel=tool:grockle` went to `/login?return_to=…` and came back to the same address after sign-in. The inspector was open with focus on its "Inspector" heading.
- **Copy link** (comparison): headless Chrome refuses clipboard access, so the fallback path ran. The status region read "Link could not be copied; it is shown below", and a read-only box labelled "Copy this text" held `http://staging.bitbrat.lan:3027/tools/compare?env=staging&q=grockle&a=root&b=consumer%3Allm-bot&sel=tool%3Agrockle`: it has `env`, uses the URL key order, and has no `refresh`. The successful-copy path is covered by Vitest only.
- **Copy for agent** (comparison): "Agent call could not be copied; it is shown below"; the box held `tools.compare {"context":"staging","a":"root","b":"consumer:llm-bot","differencesOnly":false}`.
- **Copy for agent** (inspector): `tools.inspect {"context":"staging","selection":"tool:grockle","a":"root","b":"consumer:llm-bot"}`.
- **Wrong environment**: the same link with `env=local` showed the "Wrong environment" page, an assertive alert "This link is for environment local; you are on staging." and the link "Open the same inquiry on staging". Only `GET /api/v1/session` was requested; no tools API request went out.
- **Keyboard**: focused that link and pressed Enter. It opened `/tools/compare?env=staging&a=root&b=consumer%3Allm-bot&sel=tool%3Agrockle` ("Compare configurations") with the inspector open and focus on its heading.
- **Why absent here?** for `ns:utility` in the inspector: "Omitted: it is not in this endpoint's namespace. tool-orchestrator's explanation, evaluated 2026-12-14 19:25:52 UTC".
- No console errors.

Not walked here: AC-11's two-person walk (BL-038). AC-13's no-access page and "no longer present" are covered by tests (all staging tokens hold `tool:inspect`, D-27).
