# TASK-PUBLIC: Public page and available tool list

## Requirement

REQ-001: The public page introduces LendLoop. REQ-002: The public page lists the tools that can be borrowed today, showing only the tool name and category.

## Use cases

- A visitor opens the root page without signing in and sees the name "LendLoop" and the tagline.
- The visitor sees the tools that are free to borrow today, each with its name and category only.
- While the list loads, the page says so. When no tool is free, the page says that. When the list cannot be loaded, the page says that too.
- The page still opens when the Convex deployment URL is not configured. It then shows the name, the tagline and a notice that the list can't be shown.

## Acceptance criteria

- REQ-001-AC1: Page displays the fictional company name "LendLoop".
- REQ-001-AC2: Page displays a short lending tagline.
- REQ-001-AC3: Page is usable at the public root route without authentication.
- REQ-002-AC1: Data is fetched from Convex.
- REQ-002-AC2: Each row/card exposes only tool name and category.
- REQ-002-AC3: Owner identity/contact, description, condition, user IDs and internal fields are absent from the response and rendered output.
- REQ-002-AC4: Only tools meeting the public availability/listability rule are returned.
- REQ-002-AC5: Empty and loading states are accessible.

## What was implemented

- `convex/publicTools.ts`: the public query `publicTools:list`. Policy: anyone may call it, signed in or not. It takes no arguments, so a client cannot send a date, owner or status. It returns an array of objects with exactly `name` and `category`. No `_id`, `_creationTime`, owner, description, condition or status is returned. Rows are built from the two named fields and sorted by name, then category.
- Public availability is current availability only. A tool is listed when it is active, no approved loan covers today and no approved unreturned loan is overdue. The query reuses `isToolCurrentlyAvailable` from `convex/domain/availability.ts` and derives today (UTC) from the server clock with `todayUtc`. A tool with only a future approved loan is listed. Removed tools never appear.
- `features/tools/public/public-tools-view.tsx`: the display. It shows a "Currently available tools" heading and a sentence saying that current availability does not reserve a tool for a future date. States: loading (`role="status"`, `aria-busy`), empty (`role="status"`), unavailable (`role="status"`) and error (`role="alert"`, fixed text with no technical detail). Rows are a list that shows the name and category only.
- `features/tools/public/public-tools.tsx`: a client component that reads `NEXT_PUBLIC_CONVEX_URL`, subscribes to the query and passes the result to the view. Without a valid URL it shows the unavailable notice. A failed query shows the error state through an error boundary.
- `lib/convex-config.ts`: accepts only an http or https URL.
- `app/(public)/page.tsx`: name, tagline, the tool list and the sign-in link. It uses no sign-in components, so it works without sign-in keys, and the production build works without keys.
- Test wiring: `vitest.config.mts` and the `test:convex` script include `tests/public`.

## Out of scope and known limits

- No way to create tools yet. Until the listing task adds it, the list is empty in a real deployment.
- Availability is for today only. Searching for a future period is not part of this task.
- The query reads all active tools and their approved loans on each run. That is fine for a neighbourhood board. Add paging if the list grows large.
- The generated Convex API files are not committed. The page refers to the query by name.
- If the Convex URL is set at build time it is built into the page. Without it the notice is shown until the app is built again with the URL.
- End-to-end tests are not part of this task.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run build`

Results are recorded by the checks run on the commit. Tests added:

- `tests/public/public-tools.test.ts` (Convex test runtime, fixed clock 2026-12-28 UTC, synthetic rows, no identity): the real query returns exactly `name` and `category`, with no id, owner, description, condition, status or time field in the JSON; returns an empty array when there are no tools; rejects client-supplied arguments; sorts rows deterministically; hides removed tools; hides a tool whose approved loan starts today, ends today or spans today; hides an overdue unreturned loan, also when a future loan exists; lists a tool with only a future approved loan, a returned loan, or pending and declined requests; ignores loans of other tools; and checks the UTC boundary at 23:59:59.999Z and 00:00:00.000Z.
- `tests/unit/public-tools-view.test.ts`: rendered output shows the name and category and not ids, owner, description, condition or status even when the rows carry them; escapes markup; renders loading, empty, unavailable and error text with the right roles; shows the "Currently available" label in every state; checks the URL check; and renders the root page without keys.

Manual evidence still to be recorded: keyboard use and screen reader announcement of the states, and inspection of the live response in a browser.

## Follow-ups

- Listing task: create tools so that the list has content.
- Add an end-to-end check of the root page once the end-to-end setup exists.
- Consider paging or a stored count if the number of tools grows.
