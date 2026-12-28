# TASK-QUALITY: Browser journeys, accessibility checks and carry-forward fixes

## Requirement

- REQ-044: the critical browser journeys, responsive layout, keyboard use, focus, labels, contrast and live status messages are checked, with axe, and the checks that need real Clerk users are run only with real keys and test users, with no test bypass in the app.

This task adds the browser tests for what works without a session, the accessibility checks, fixes found by them, and a set of fixes carried forward from earlier reviews. **It covers only part of REQ-044.** The journeys that need a signed-in session (a real user and a real admin) cannot be run until the owner supplies Clerk test keys and test users; they are written, wired to a script that refuses to start without them, and have **not been run**. Nothing in this task was run by its author: the author had no shell, and the coordinator runs the checks.

## Use cases

- A visitor opens the public page with no deployment behind it. They see the product name, what "available" means, a clear "the list cannot be shown right now" message and a sign-in link. Nothing about tools, accounts or admin appears.
- A visitor opens any protected address (`/dashboard`, `/tools`, `/my-listings`, `/my-requests`, `/incoming-requests`, `/admin`, or a path below one, in any letter case) and is sent to the sign-in page, which says in an alert that sign-in is not available when no Clerk keys are set. None of the protected page is sent.
- A keyboard user tabs through the public page and the sign-in page. The first stop is a skip link that appears when focused; every focused element shows an outline; the order is the reading order.
- A visitor on a phone (360 px) or at 320 px wide sees the page without scrolling sideways.
- A screen reader user hears the status of the public list as a polite status and the sign-in notice as an alert, both present when the page loads.
- An allowlisted admin whose profile row does not exist yet opens `/admin` and is told, in words, to open Browse tools once to set it up. They get no admin data and no admin controls.
- An admin sees "N loans shown." without it being announced again on every live refresh; the result of a remove or a trusted-mark change is still announced. A list cut short at 200 rows says so and says there is no paging.

## Acceptance criteria

- REQ-044-AC1: Critical browser journeys are complete and run against the built app.
- REQ-044-AC2: The layout works at narrow widths, with no horizontal scrolling.
- REQ-044-AC3: Everything can be used from the keyboard, focus is visible, and form controls have labels.
- REQ-044-AC4: Colour contrast and live status messages meet WCAG 2.1 AA, checked with axe.
- REQ-044-AC5: Real Clerk user and admin journeys run only with real keys and test users, and there is no production test bypass.

What this task covers, honestly. "Run" below means the coordinator runs it; the author had no shell.

| Criterion | In this task | Still open |
| --- | --- | --- |
| REQ-044-AC1 | Browser tests (`tests/e2e`) for the public page, the sign-in notice, every protected route's redirect, titles and headings, keyboard and focus, and 360 and 320 px widths, against `next build` and `next start` on a free port with every Clerk and Convex setting forced empty. | The signed-in journeys (sign in, dashboard, listings, requests, admin) are written in `tests/e2e/clerk` and **not run**: no keys or test users exist. The public list's loading, list, empty and error states are covered by the view unit tests, not in a browser (see limits). |
| REQ-044-AC2 | CSS: narrower padding under 30rem, long words wrap, form controls never wider than the page. Tests at 360 and 320 px for both public routes and a bounding box check; a 1280 px check that the column stays readable. | The signed-in pages at 360 px are in the Clerk journeys (not run). Manual: forms and lists with long real data. |
| REQ-044-AC3 | A skip link (hidden until focused) on the public page, the sign-in page and the signed-in frame; tab order, outline width and style checked in the browser; `Mark returned` now has an accessible name that starts with its visible label (WCAG 2.5.3); every control and link on the public routes has a name (checked; there are no form controls there). | Labels of the signed-in forms (listing form, request form) are covered by their view unit tests, not by axe in a browser. Manual: keyboard and screen reader pass on the signed-in pages. |
| REQ-044-AC4 | `npm run test:a11y`: axe with the WCAG 2.0 and 2.1 A and AA tags on `/`, `/sign-in`, each protected route (scanned where it ends), with the skip link and the link focused, in the dark scheme, at 360 px and with reduced motion. Status checks: the public list is a polite status and the sign-in notice an alert, both in the HTML the server sends; the loan, request and tool counts that sit in lists are no longer live regions where a live refresh would repeat them (admin, My requests, Incoming requests). | Axe on the signed-in pages (needs real sessions). Manual: a screen reader pass, and contrast of any colour a later change adds. |
| REQ-044-AC5 | `npm run test:e2e:clerk` exits with 1 and names the missing settings (names only) unless the Clerk keys, a Convex deployment and four test credentials are in the environment. It never skips and never passes without running. The journeys sign in through the real form. No bypass: no testing token, no stored session, no cookie or header trick, and a test pins that. | **Not run:** needs a Clerk development instance, a Convex deployment with the admin's Clerk user ID in `LENDLOOP_ADMIN_CLERK_IDS`, and two test users, supplied by the owner. |

## What was implemented

### Browser tests (`playwright.config.ts`, `tests/e2e/**`, `tests/accessibility/**`)

- `playwright.config.ts`: Playwright with the installed Google Chrome (`channel: "chrome"`, headless, one worker, no browser download). `webServer` runs `npx next build && npx next start -H 127.0.0.1 -p <port>`, with the port asked from the operating system when the config is first loaded (and kept in `LENDLOOP_E2E_PORT` for the workers), and `reuseExistingServer: false`. Every Clerk and Convex variable is forced to an empty string for the server, so the tests see the keyless app whatever the developer's local environment holds. Projects: `e2e` (`tests/e2e`, without `clerk/`), `accessibility` (`tests/accessibility`) and, only when `LENDLOOP_E2E_MODE=clerk`, `clerk`.
- Scripts: `test:e2e` (`playwright test --project=e2e`), `test:a11y` (`playwright test --project=accessibility`), `test:e2e:clerk` (`node scripts/e2e-clerk.mjs`). Spec files are `*.spec.ts`, so Vitest (which lists only named `.test.ts` folders) never picks them up; a unit test pins that.
- `tests/e2e/public-page.spec.ts`: heading, tagline, the "cannot be shown right now" status (no pretend loading state), sign-in link and navigation, nothing private, the sign-in notice and its way back.
- `tests/e2e/protected-routes.spec.ts`: each protected route ends on the sign-in page and, asked without following redirects, answers a 3xx to `/sign-in` with no page body; nested paths, other letter case, an encoded letter and a query string do not get round it; the public routes answer 200; an unknown address is a 404, not a redirect.
- `tests/e2e/keyboard-and-focus.spec.ts`: tab order (skip link, then the one link), skip link off screen until focus and in view with an outline after, the skip link moves to `#main-content`, Enter on the links, hover is not focus.
- `tests/e2e/responsive.spec.ts`: no horizontal scrolling at 360 and 320 px on both public routes, content inside the window, the skip link fits when focused, the column stays readable at 1280 px.
- `tests/e2e/titles-and-headings.spec.ts`: a distinct title per page, one `h1`, a language, one `main`, no skipped heading level, zoom not blocked, a protected route takes the sign-in title.
- `tests/accessibility/axe.spec.ts` and `tests/accessibility/labels-and-status.spec.ts`: see the table above.
- `tests/e2e/clerk/journeys.spec.ts`: sign in as an ordinary user (dashboard, primary navigation, no Admin link, `/admin` refused in words, the four pages and their skip links, 360 px) and as the admin (the Admin link and the three lists). Credentials only from the environment. **Not run.**
- `scripts/e2e-clerk.mjs`: checks `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `NEXT_PUBLIC_CONVEX_URL`, `LENDLOOP_E2E_USER_EMAIL`, `LENDLOOP_E2E_USER_PASSWORD`, `LENDLOOP_E2E_ADMIN_EMAIL` and `LENDLOOP_E2E_ADMIN_PASSWORD` in the environment (it reads no `.env` file). Missing or blank: prints the names, exits 1. All present: runs the `clerk` project.
- The Clerk mode is a switch (`LENDLOOP_E2E_MODE=clerk`) inside `playwright.config.ts`, not a second config file, because that file name is the only config path this task may change.

### Accessibility and UX fixes

- A shared skip link (`components/layout/skip-link.tsx`) and `id="main-content"` on the public page, the sign-in page and the signed-in frame; styles in `app/globals.css` (hidden until focused, system colours so it keeps its contrast in the dark scheme).
- **Colours in the light and the dark scheme** (`app/globals.css`). The first axe run in the dark scheme found one serious colour contrast violation on `/` and on `/sign-in` (contrast 2.38): the browser used its dark-scheme link colour (`#9e9eff`) but the page background stayed white, because no background was set. The page now sets its background, text and link colours itself, for the light scheme and, under `prefers-color-scheme: dark`, for the dark scheme, through custom properties on `:root`. Light: background `#ffffff`, text `#1a1a1a`, link `#0645ad`, visited `#551a8b`. Dark: background `#121212`, text `#ececec`, link `#9ec1ff`, visited `#d0b3ff`. Calculated contrast on the page background: light, text about 17:1, link about 8.5:1, visited about 11:1; dark, text about 16:1, link and visited about 10:1; all at least 4.5:1. Link, visited, hover and active colours are set (active: `#b00020` light, `#ffb3b8` dark). The focus outline is unchanged (3px, `currentColor`), so it takes the colour of the focused element and stays visible in both schemes; the skip link keeps the system colours. The dark-scheme axe tests are unchanged.
- Titles: the root layout gets a template (`%s · LendLoop`) and each page its own title (Dashboard, Browse tools, My listings, My requests, Incoming requests, Request to borrow, Admin, Sign in). The public page keeps `LendLoop`.
- Responsive CSS: padding narrows under 30rem, long words wrap (`overflow-wrap: anywhere`), images and form controls never exceed the page, buttons have a minimum height.
- `features/loans/return-loan-button.tsx`: the accessible name is `Mark returned: <tool>`, which starts with the visible label (WCAG 2.5.3). It was `Mark <tool> as returned`.
- `features/admin/admin-view.tsx`: "N loans shown." is plain text, not inside `role="status"`, so a live refresh does not announce it again; the single status region for action results stays. The same change in My requests and Incoming requests. The tools count stays a status (it answers a filter the person just used).
- Admin lists cut at 200 rows: the note now reads "Only the most recent entries are shown. This list stops at 200 entries, and older ones are not shown here." It is plain text, and the limit has a test that ties the number to the server's `ADMIN_LIST_LIMIT`.
- Admin without a profile row: `admin:isAdmin` answers an allowlisted caller who has no `users` row `{ isAdmin: false, setupRequired: true }` (new helper `isAdminWithoutProfile` in `convex/lib/identity.ts`). The page shows a setup message with a link to Browse tools. Access is not widened: `isAdmin` stays false, every other admin function still gives `USER_NOT_FOUND`, a non-admin without a row still gets `USER_NOT_FOUND`, and nothing is created.

### Convex fixes carried forward

- **Expired pending requests.** A pending request whose start date is before today (UTC) can no longer be approved. It now counts toward neither the cap of 10 nor the duplicate check. `checkPendingRequestLimits` takes an optional `today`; `requests:create` reads the caller's pending requests through `by_borrower_status`, which now covers `borrowerId`, `status` and `startDate` (a schema change this fix needs), with `startDate >= today` in the index range so expired rows cannot hide live ones behind the cap. The expired request stays in the borrower's list as `pending`.
- **Replay of an overdue query.** A replayed query keeps an item only while its reminder row is still reserved by that query (`isStillReservedBy` in `convex/domain/overdue.ts`): still `reserved`, last reserved at the time the page was answered, with the expiry that reservation had, and not over at the time of the replay. A late replay therefore returns no loan whose reservation ended, that has an outcome, that has no row or that a later query took over. It still writes nothing.
- **Wording.** The neighbour and lender hash labels are no longer described as irreversible: they are short, unsalted hashes that hold no id or contact detail but could be recomputed by someone who holds the ids (`convex/admin.ts`, `convex/requests.ts`, README, security note, TASK-BORROW, TASK-ADMIN).

### Validator and documents

- `scripts/validate-workflows.mjs` now fails on an exported `meta` block and on any `instanceId` key, with tests.
- It also checks the source of every Code node (`jsCode`) for two more things, with tests:
  - **A long high-entropy string literal.** A string literal (single, double or backtick quotes) of 32 or more characters, made only of letters, digits and `+ / _ = -`, with at least one letter and one digit, not starting with `/` (an API path) and with at least 4.2 bits of entropy per character, is a problem. The message names the file and the node, never the value.
  - **The signing secret read only through `readEnv`.** Outside the body of the function `readEnv`, `$env` and `process.env` (also `process[...]`) are refused, and so is every mention of the secret's environment variable name that is not a `readEnv('<name>')` call. The name is also refused anywhere in a node outside its Code source (parameters, expressions, notes). If the body of `readEnv` cannot be matched, the whole source is checked, so the rule fails closed.
- The committed exports pass both rules: their long literals are API paths (which start with `/`) and one upper-case code with no digit, and the only `$env` is inside `readEnv`.
- Stale documents corrected where the recorded results contradict them (and only there): `TASK-WORKFLOWS.md` (rows that said deferred for checks that passed, manual check 5, the CHANGELOG probe count), `n8n/README.md` (manual check 5, the export step, a known limits section), `security-and-data-minimization.md` (overdue answer fields, query receipts, the contact lookup that does not exist, the secret held in the n8n environment), `automation-contract.md` (the query has a receipt, the replay rules, the window for re-signed retries, the contact lookup), `TASK-CONTRACT.md`, `TASK-OVERDUE.md`, `TASK-DISPATCH.md`, `TASK-OUTBOX.md`, `.env.example` and the README (https for `N8N_WEBHOOK_URL`, 32 bytes for the secret). No result was invented.

## Out of scope and known limits

- **The two Code node validator rules are text checks, not a parser.** The literal scan finds quoted strings with a regular expression, so a quote inside a regular expression or a comment can pair with another quote on the same line; that can only hide a literal next to it, and a mispaired span is not made of key characters, so it never gives a false alarm. A secret written as several shorter pieces, or built at run time, is not found by the literal rule. The `readEnv` rule takes the body of the first `function readEnv` out by counting braces and quotes; other ways to define it (an arrow function) are not exempt, so they fail closed. These rules reduce the chance of a leak into an export; they do not replace review. The author checked the exports by hand against them; the validator itself has not been run since the rules were added.
- **The loading, list, empty and error states of the public list are not exercised in a browser.** Without a deployment the page shows the "unavailable" state only. Putting it in the other states from a browser would mean mocking the Convex sync WebSocket protocol; that was not attempted blind, and no production code was changed for it. Those states are covered by `tests/unit/public-tools-view.test.ts`.
- **The signed-in pages have no axe run and no browser test** until real Clerk users exist. Their views are covered by unit tests of the rendered markup.
- **Not yet checked:** a screen reader pass, a keyboard pass on the signed-in pages, and focus handling after an action (after "Confirm remove" the confirmation disappears and focus falls back to the page; no focus is moved on purpose). These are listed in the follow-ups.
- **Admin lists stop at 200 rows** (`ADMIN_LIST_LIMIT`), newest first, with a flag. No paging is added in this task. The page says when a list is cut short, and a lender beyond the newest 200 users cannot be reached from the page.
- **Known limits, documented with no code change:**
  - The static data de-duplication in n8n is for the mock channel only.
  - n8n answers `200` before the mock delivery.
  - There is one 09:00 UTC trigger and no catch-up run.
  - `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` lets Code nodes read the environment.
  - `Date.now()` inside a Convex query can be cached, so the overdue flag of the request lists can lag until the list is read again (the overdue selection avoids this by taking the time as an argument).
  - The callback is still not bound to an attempt (an open owner decision since TASK-DISPATCH).
- **The index change** on `borrowRequests` (`by_borrower_status` gains `startDate`) is a schema change. Existing rows are indexed by Convex on deploy.
- **The pending cap and expiry use the server's UTC date** at the moment of the call. A request created at 23:59 UTC for today expires at 00:00 UTC.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run test:integration`
- `npm run test:e2e` (needs Google Chrome; builds the app)
- `npm run test:a11y` (needs Google Chrome; builds the app)
- `npm run test:e2e:clerk` (**expected to exit 1 with the missing setting names** until the owner supplies keys and users)
- `npm run validate:workflows`
- `npm run build`

Tests added or changed (what each should show):

- `tests/domain/pending-limits-expired.test.ts`: expired requests count toward neither limit; a request starting today does; month, year and leap-day edges; no date given means nothing left out; the input list is not changed.
- `tests/requests/requests-expired-pending.test.ts` (Convex runtime, fixed clock 2026-12-28T12:00Z): ten expired pending requests leave room for a new one; twelve expired rows do not hide ten live ones (the eleventh is refused); nine live plus many expired still allow exactly one more; ten starting today refuse; another borrower's expired rows never count; an overlap with an expired request is not a duplicate; an overlap with a live one still is; an expired request stays pending in `listMine`.
- `tests/domain/schema.test.ts`: the new index fields.
- `tests/overdue/overdue-query.test.ts` and `tests/integration/overdue/overdue-http.test.ts`: a replay while the reservation holds is unchanged; a late replay (at the expiry instant, after it, after midnight) returns no items but keeps the date and cursor and writes nothing; an outcome (sent, failed) removes that loan from a replay and keeps the others; a later query that reserved the loans again removes them from the older replay; a missing row removes the loan. Two existing tests were changed on purpose because they asserted the old behaviour (a replay after the reservation returned the stored items): "answers the same event id and hash with the stored page, whatever the passed time" and "a replay does not extend or renew a reservation, inside the reservation time or after it". No assertion was weakened to make code pass; the old expectation was the behaviour this task replaces.
- `tests/overdue/overdue-source.test.ts`: the route passes the time to the replay, and the replay checks the reservation and writes nothing.
- `tests/admin/admin-setup.test.ts`: an allowlisted admin without a row gets `{ isAdmin: false, setupRequired: true }`, nothing is created, every other admin function still gives `USER_NOT_FOUND`, a user without a row still gets `USER_NOT_FOUND`, an anonymous caller `UNAUTHENTICATED`, forged arguments are rejected.
- `tests/unit/admin-view-quality.test.ts`: the count is plain text; one status region for results; the cut-short note names the limit (tied to `ADMIN_LIST_LIMIT`); the setup message, as an alert, with a link and no controls; it is chosen only from the server's `setupRequired`. `tests/unit/admin-views-states.test.ts` gains the `setup-required` state in its list.
- `tests/unit/requests-views.test.ts` and `requests-views-negative.test.ts`: the accessible name of Mark returned starts with its visible label (changed on purpose from `Mark <tool> as returned`).
- `tests/unit/page-quality.test.ts`: the skip link is the first element of the public page, the sign-in notice and the signed-in frame, with exactly one `main#main-content`; the CSS hides it until focus, keeps the outline, never removes it, narrows on small screens and wraps long words; every page has its own title and the root template; the pages still render.
- `tests/unit/browser-tests-config.test.ts`: the three scripts; Vitest never picks up a spec; the config uses the installed Chrome, headless, one worker, a free port, no reused server, every Clerk and Convex setting forced empty, the Clerk project kept apart, and no bypass; `test:e2e:clerk` without settings exits 1 and names every missing setting, prints no value, treats blank as missing, never says passed or skipped.
- `tests/integration/workflows/validate-workflows.test.ts`: the validator fails on an exported `meta` block and on an `instanceId`, and never prints it. It also fails on a long high-entropy literal (single and double quotes), on `process.env` or `$env` outside `readEnv`, on the secret read through `$env` in place of `readEnv`, on the secret's name in a string that is not a `readEnv` call and in an expression of another node, and never prints the literal. It passes for the committed exports (which read the secret only through `readEnv`), for a long literal that is an API path, has no digit or has low entropy, for other settings and the secret read through `readEnv`, and for words that only look like an environment read. The variable name is written in parts in the tests; it is a name, not a value, and no secret is written anywhere.
- `tests/unit/page-quality.test.ts` is unchanged and still pins the skip link colours, the focus outline and the narrow screen rules; the colour fix keeps all of them. The dark-scheme tests in `tests/accessibility/axe.spec.ts` are unchanged and are the check for the colour fix.
- Browser tests (`tests/e2e`, `tests/accessibility`): see the implementation list above. They run only in Playwright.

Results: **none recorded by the author.** The coordinator runs the checks on the head under review and reports them. Reported by the coordinator on the worktree before the last change set (not on the final head, and not evidence): lint, typecheck, unit (5606), Convex (3033), integration (2023), workflow validation and build passed; `npm run test:e2e` passed 48; `npm run test:a11y` passed 23 and failed 2, both in the dark scheme (`/` and `/sign-in`, one serious colour contrast violation each, contrast 2.38). The colour fix and the two validator rules were written after that run and have **not** been run. The Clerk journeys have not been run (no keys).

Manual evidence still to be recorded (REQ-044): a keyboard and screen reader pass on the signed-in pages; the real Clerk journeys with a real user and a real admin; the exact commit.

Not run, and why:

- All checks: the author had no shell. After the colour fix and the validator rules, none was run again.
- `npm run test:e2e:clerk`: it fails by design without keys, test users and a deployment, none of which exist.

## Follow-ups

- Coordinator: run the checks on the head, in this order, one heavy command at a time (each browser script builds the app). Read the output of `test:e2e` and `test:a11y` first: they were never run, so selector or timing problems are possible and are to be fixed in the specs, not by weakening an assertion.
- Owner: supply a Clerk development instance, a Convex deployment, an admin test user (its Clerk user ID in `LENDLOOP_ADMIN_CLERK_IDS`) and an ordinary test user, then run `npm run test:e2e:clerk` and adjust the sign-in field selectors to the instance's sign-in options.
- Coordinator: run `npm run test:integration`, `npm run validate:workflows`, `npm run test:unit`, `npm run lint` and `npm run test:a11y` again on the head, since the validator rules, their tests and the colours were changed after the last full run. These were written without a shell; if a committed export is flagged by mistake, fix the rule, not the test.
- A later task: move focus on purpose after "Confirm remove" and after a result, add paging to the admin lists, add axe runs of the signed-in pages once real sessions exist, and decide whether a mock of the Convex sync protocol is worth having for the public list states.
- Owner decisions still open: binding the event write-back to an attempt, replay of exhausted events, a log line for the mock notification, a signed destination lookup for a real channel, and approval of contract version 1.
