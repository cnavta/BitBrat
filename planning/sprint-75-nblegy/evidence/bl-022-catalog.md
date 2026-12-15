# BL-022 – catalog view (code and tests done 2026-12-14; browser walk pending)

Files: `web/admin-ui/src/modules/tools/{catalog-view.tsx,use-inquiry.ts,format.ts,routes.tsx}`, styles in `src/styles.css`, tests `catalog-view.test.tsx` (16). `/tools` now redirects to `/tools/catalog` keeping the query string.

Behaviour: a captioned table (Registry ID, Canonical name, Description, Source, Status, Namespaces, header cells with `scope="col"`); search box plus Namespace, Source and Status selects from the facets write `q`, `ns`, `source`, `status` to the URL with replace navigation, other parameters (`a`, `b`, `sel`) are carried along and `env` is always written; a row's name button pushes `sel=tool:<id>`; with `a`/`b` and `q` the "Observed names" table lists name, endpoint, capture time and identity (`registry ID asserted by endpoint` or `unresolved`) and choosing one pushes `sel=adv:<endpoint>|<name>`; "No tools match" and "Catalog unavailable" (with Retry and the registry code) are different elements; an environment mismatch reads "This link is for environment <x>; you are on <y>."; earlier results stay while a new search runs (`keepPreviousData`).

Design notes: the loading text and "No tools match" carry no `role="status"`, because the shell has the one polite live region (its test asserts exactly one); announcements through it come with BL-025. The refresh button is not on the catalog (the comparison has it, BL-023).

Verification: `npm run test:web` 12 files, 176 tests passed (173 before the 3 added history/API tests; 160 at BL-031); `npm run lint:web` clean; `npm run build:web` exit 0. Three existing tests changed: the heading they wait for is now "Tool catalog" (deep-link/login tests accept "Tool catalog" or "Tool workbench" because `/tools/compare` and `/tools/inspect` are still placeholders). Mutation run: 12 mutants in the view (history mode of filters and selection, dropping `a`/`b` from the request, both state texts, Retry, caption, header scope, `keepPreviousData`, `adv:` prefix, `aria-current`, mismatch text) all caught after adding three tests for the first survivors (history push/replace and the `a`/`b` request parameters); one mutant (identity wording in `format.ts`) was not applied because its text was in another file; that wording is asserted exactly by the observed-names test.

NOT done (so BL-022 stays in progress): the real-browser walk of AC-1/AC-2 and the live "No tools match" state against staging, and a deploy that carries this web build (the human's step; BL-042 standing-approval question is still open). Keyboard focus order is tested with Testing Library, not in a browser.

## Browser walk 2026-12-14 (REQ-022), staging admin-ui `http://staging.bitbrat.lan:3028`

The human rebuilt and redeployed; `bitbrat-staging-admin-ui-1` started 17:02:53 UTC, healthy, and the served bundle contains "Catalog unavailable" and "No tools match". Driven with the IDE's chrome-devtools CLI in a throwaway headless profile (started and stopped by me); sign-in through the page's own token form with the sprint-75-check token (not printed).

- Deep link `/tools/catalog` while signed out went to `/login?return_to=%2Ftools%2Fcatalog`; after token sign-in it returned to `/tools/catalog`. Header showed environment staging and "sprint-75-check (api-token)".
- **AC-1**: typing `tavily` and Enter set `?env=staging&q=tavily`; the table listed `mcp:tavily-extract` and `mcp:tavily-search` with description, source `mcp`, status `active`, namespace `tavily-web-search`; "2 tools, registry read 2026-12-14 17:04:10 UTC". The three facet selects were populated from the registry (289 active; sources composition 1, internal 30, mcp 258).
- **"No tools match"** seen live for `q=zzzqq`, without "Catalog unavailable" or Retry.
- **AC-2**: `?q=grockle&a=root&b=consumer:llm-bot` showed "Observed names" with three advertisements of the advertised name (`ns:creative/image`, `ns:domain`, `root`), each with capture time 17:04:28 UTC and identity "grockle (registry ID asserted by endpoint)", above the registry table row for `grockle`. Clicking an observed name pushed `sel=adv:ns:creative/image|domain.domain/creative…grockle`; the browser's Back returned to the URL without `sel`.
- Console: no error messages.
- Not shown in a browser: the visible focus ring and the keyboard order (tested in Testing Library only); the light/dark contrast is covered by the stylesheet test. "Catalog unavailable" stays a Vitest case (P-7).

BL-022 is done.
