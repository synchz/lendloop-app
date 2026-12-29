# TASK-NAV-CACHE: no full-page loading wait on every signed-in navigation

## Requirement

Moving between signed-in pages (Dashboard, Browse tools, My listings, My requests, Incoming requests, Admin) must not reload the whole app and wait for the Convex session again each time. A page the user has already seen in this session shows its last data straight away while the live data reconnects. No backend change.

## Use cases

- A signed-in user clicks from Dashboard to Browse tools and back: the header, the account menu and the Convex connection stay in place, and Dashboard does not reload the document.
- A user opens My listings, goes to My requests, then returns to My listings: the list they saw a moment ago appears at once instead of "Loading your listings…", and is replaced by the server's current list as soon as it arrives.
- A user adds a listing on My listings: the new row arrives through the normal Convex subscription, as before.
- A user signs out, or another user signs in on the same tab: nothing the earlier user saw is shown.

## Acceptance criteria

| ID | Wording | What was done | State |
| --- | --- | --- | --- |
| NAV-AC1 | In-app navigation in the signed-in area is client-side. | The top bar links, the brand link, the dashboard cards and the Admin link use `next/link`. The skip link is unchanged. The other internal links inside signed-in views already used `next/link`. | Met |
| NAV-AC2 | One Convex client and one session check for the signed-in area. | `SharedConvexSession` in `features/tools/connection.tsx` is mounted once by `app/(app)/layout.tsx` around the shell. The per-feature `AuthedConvex` wrappers are gone (tools board, My listings, My requests, Incoming requests, request form, admin page, admin link). | Met |
| NAV-AC3 | `tools:register` runs once per signed-in user per session, not once per page. | The session gate lives in the shared provider and remembers the registration result for the Clerk user id it was made for. | Met |
| NAV-AC4 | A revisited page shows its last data while the live query is loading; live data replaces it as soon as it arrives. | `useCachedQuery` keeps the last result of each query (name plus arguments) in memory and returns it only while the live `useQuery` result is still `undefined`. | Met |
| NAV-AC5 | No cached data when the session is signed out or failed; the cache is dropped on sign-out or user change. | The cache belongs to one Clerk user id; a different id, no id, or a signed-out gate gives a fresh cache. `selectQueryResult` returns nothing for a signed-out or failed gate. | Met |
| NAV-AC6 | The full loading state appears only on the first load of a query in a session; loading texts unchanged. | Pages keep their existing loading states and texts; they are shown only when neither a live nor a cached result exists. | Met |
| NAV-AC7 | "Convex not configured" notices keep working. | Without a valid `NEXT_PUBLIC_CONVEX_URL` the provider is not mounted and every page shows its existing notice. | Met |

## What was implemented

- `features/tools/query-cache.ts` (no React): `queryCacheKey` (function name plus arguments with sorted keys), `QueryCache` (a `Map`), `SessionQueryCache` (one cache per Clerk user id, replaced when the id changes or becomes empty), `selectQueryResult` (live first, then cached, nothing when signed out or failed) and `deriveSessionGate`.
- `features/tools/connection.tsx`:
  - `SharedConvexSession` creates one `ConvexReactClient` and one `ConvexProviderWithClerk`, plus a context with the session gate and the user's cache. With no Convex URL it renders its children only.
  - The session gate waits for Convex auth, then calls `tools:register` once for the current Clerk user id and keeps the result. A different user id registers again.
  - `useSessionGate()` reads the shared gate; `useHasSharedSession()` tells a page whether it is inside the shared session.
  - `useCachedQuery(query, args)` calls `useQuery` as before, so the live subscription is always open, writes each live result to the cache after render, and returns the live result or, while that is still loading, the cached one.
- `app/(app)/layout.tsx` wraps `AppShell` in `SharedConvexSession`. Next.js keeps this layout mounted across client-side navigation, so the client, the auth state, the registration and the cache survive page changes.
- The tools board, My listings, My requests, Incoming requests, the request form, the admin page, the delivery failures section and the admin link use `useCachedQuery` and the shared provider. The admin link is still decided only by `admin:isAdmin`.
- `components/layout/app-shell.tsx`, `app/(app)/dashboard/page.tsx` and `features/admin/admin-nav-link.tsx` use `next/link`; classes and text are unchanged.

## Out of scope and known limits

- The cache is in memory only. A full reload, a new tab or a page outside the signed-in area (for example the public page after sign-out) starts empty.
- A cached result can be out of date for the short time until the live subscription answers. No "updating" marker is shown.
- Results are kept for every query and argument set seen in the session (for example each category filter on Browse tools); there is no size limit, which is fine for the few small lists in this app.
- During a switch between two Clerk sessions in the same tab, Convex may briefly still hold the earlier token. The cache is cleared at once, and the server still decides every answer from the token it receives.
- No backend change: Convex functions, authorization and the data returned are unchanged.

## Tests and evidence

- `tests/unit/query-cache.test.ts`: the cache key, live value over cached value, cached value while loading, nothing when signed out or failed, the cache dropped on user change and on sign-out, the session gate, and `useCachedQuery` rendered with a mocked `useQuery` (cached value while loading, live value replaces it, the live subscription is still requested, nothing cached when signed out or failed). Source checks that the layout mounts the shared session once and that no feature creates its own Convex client.
- `tests/unit/ui-layout-styles.test.ts`: the brand link check now accepts either attribute order, because `next/link` writes `class` before `href`. What it checks (the link, its class, the visible name and the hidden icon) is unchanged.
- `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run test:convex` and `npm run build` pass.
- Local browser check, Dec 30, 2026, about 3:57 AM IST, production build (`next build` and `next start`) of this branch against a local Convex backend (copy of the local deployment data) and the Clerk development instance, headless Chrome via Playwright. Signed in as the owner test user.
  - Navigation: each top-bar click was checked for full document requests and for a marker set on `window` before the first click (a full reload would clear it). Across 10 navigations: 0 document requests, marker kept every time.
  - First visit to a page in the session showed its loading text briefly, for example `My listings (first visit) /my-listings: ... loading=Loading your listings…; samples with loading=12/103; last sample: ... list items=7`.
  - Every revisit showed the earlier data in the first sample after the URL changed (2 to 3 ms) with no loading text, for example `My listings (revisit) /my-listings: doc requests=0, marker=true, first sample after URL change at 2 ms: h1="My listings", list items=7, loading=none; samples with loading=0/108` and `Browse tools (revisit) /tools: ... list items=7, loading=none; samples with loading=0/108`. Same for Incoming requests (2 items) and My requests.
  - No new Convex WebSocket connection was opened while moving between pages (0 during 9 navigations).
  - Live updates, with the borrower in a second browser session:
    - The borrower stayed on My requests (`Status: Pending decision`). The owner approved the request in the other session; the borrower's row changed to `Status: Approved` 120 ms after the click, without reload (marker kept).
    - The owner marked the loan returned; the borrower's row changed to `Status: Returned` 90 ms later, without reload.
    - The borrower stayed on Browse tools while the owner added a listing; the new listing appeared for the borrower 55 ms later, without reload.
    - The owner adding a listing on My listings appeared in the owner's own list without reload.

## Follow-ups

- Count the `tools:register` calls per session directly (the browser check saw no new Convex WebSocket during navigation).
- Consider a small "updating" marker while a cached result is shown, if users find stale lists confusing.
