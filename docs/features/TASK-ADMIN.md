# TASK-ADMIN: Admin removal, all loans and trusted lenders

## Requirement

REQ-021: An admin can remove any listing, view all loans and mark a lender trusted, and a normal user cannot escalate their role or call admin functions.

This task covers all of REQ-021 in code and automated tests. The live signed-in checks with a real admin and a real ordinary user are deferred (see Tests and evidence), so the requirement is not claimed as fully verified.

## Use cases

- An admin opens the Admin page from the navigation. It lists active listings with the lender's short label, every loan with its status, and the lenders with their trusted mark.
- An admin removes a listing that breaks the board's rules, even while it has pending or approved requests. The listing disappears from browsing, My listings and the public list. Its requests and loans stay exactly as they were.
- An admin looks at all loans in every status to see what is going on across the board.
- An admin marks a reliable lender trusted. The admin sees a "Trusted lender" badge next to that person; nobody gains any right from it.
- A normal user who types `/admin` sees a "not allowed" message. If they call an admin function directly, it is refused.

## Acceptance criteria

- REQ-021-AC1: Admin identity is established from trusted server-side configuration/claims.
- REQ-021-AC2: Admin can remove any listing.
- REQ-021-AC3: Admin can view all loans.
- REQ-021-AC4: Admin can mark a lender trusted.
- REQ-021-AC5: A normal user cannot escalate their role or invoke admin functions.

## What was implemented

### Decisions this task applies (Decisions 0001 and 0004)

- **Admin powers are limited** to removing any listing, viewing all loans and marking a lender trusted. An admin does not approve or decline requests on tools they do not own and does not mark loans returned. No such function was added; an admin who is not a party to a request still gets the generic `REQUEST_NOT_FOUND` from the borrow functions.
- **Admin identity comes only from the server allowlist** `LENDLOOP_ADMIN_CLERK_IDS`, read on every call through the existing role helpers. No role is stored, no role, admin or trusted flag is accepted as an argument, and nothing is read from token claims. This is how REQ-021-AC1 is met: the "trusted server-side configuration" is the allowlist; claims are deliberately not used.

### Convex functions (`convex/admin.ts`, policy in the file header)

- `admin:isAdmin`: any signed-in caller with a user row. Answers `{ isAdmin }` so the UI can show the page. It is a convenience; every admin function checks the role itself.
- `admin:removeListing` (`toolId`): admin only. Soft removal of any listing: `status: "removed"`, with `removedAt` and `updatedAt` set to the same server time. It works on listings with pending or approved requests. It never deletes the tool, never changes, declines, returns or detaches a request, and writes no lifecycle event. After it, approving a pending request on that tool gives `TOOL_REMOVED` (already implemented in `requests.ts`), the owner can still decline it, and an approved loan can still be returned.
  - **Already removed: a stable no-op.** It answers `{ status: "removed", alreadyRemoved: true }` and writes nothing, so `removedAt` keeps its first value. A repeated click or retry ends in the same state. A missing listing gives `TOOL_NOT_FOUND`.
  - The existing pure rule `checkAdminRemove` (which returns `TOOL_REMOVED` for a removed listing) is not used, because the stable no-op was chosen instead of an error.
- `admin:listListings`, `admin:listLoans`, `admin:listLenders`: admin only. Each returns `{ rows, truncated }`, newest first, at most `ADMIN_LIST_LIMIT` (200) rows, read with one extra row to know whether the list was cut short. There is no unbounded read.
  - Listings: active listings only (the ones that can be removed): `id`, `name`, `category`, `lenderId`, `lenderRef`, `lenderTrusted`.
  - Loans: requests in every status, including loans on removed listings: `id`, `toolName` (the snapshot), `category`, `startDate`, `endDate`, `status`, `lenderRef`, `borrowerRef`.
  - Lenders: users: `id`, `ref`, `trustedLender`.
  - `lenderRef`, `borrowerRef` and `ref` are a short label such as `Neighbour 0A1B2C3`, a hash of the user id that is the same everywhere in the admin views. It is a short, unsalted hash, not a secret and not a guarantee of anonymity: someone who already holds the ids could recompute it and compare. No subject, issuer, name, email or other contact data is returned. The ids that the page needs to name a target (`lenderId`, the lender `id`) are opaque database ids and are never rendered.
- `admin:markTrusted` and `admin:unmarkTrusted` (`userId`): admin only, for a user that exists (`USER_NOT_FOUND` otherwise). They set or clear the flag; repeating either is idempotent and writes nothing the second time. Which function is called decides the value, so no flag is an argument.
- `convex/lib/identity.ts`: new `requireAdminAccess`. It does what `requireAdmin` does, but checks the role before looking for a user row, so a signed-in non-admin always gets `FORBIDDEN` whether or not they already have a row. An allowlisted admin without a row gets `USER_NOT_FOUND`, as with `requireAdmin`. `requireAdmin` is unchanged. Since TASK-QUALITY `admin:isAdmin` answers such a caller `{ isAdmin: false, setupRequired: true }`, so the page can show a setup message instead of a generic load error; every other admin function still refuses that caller.
- `convex/lib/validators.ts`: `adminUserArgs` (`userId` only) and `ADMIN_LIST_LIMIT`.
- `convex/schema.ts`: `users.trustedLender`, an optional boolean (absent means false). Existing rows stay valid. There is still no role field. Only the two trusted functions write it.

### Trusted-lender badge

The badge grants no extra rights: a trusted lender still cannot remove another person's listing, decide another person's request or call any admin function. It is shown only in authenticated views and only as text ("Trusted lender"). **No existing signed-in view shows another lender**: Browse tools, My listings, My requests and Incoming requests carry no lender label at all, and the public page shows only name and category. So the badge appears **only in the admin view**. It is never added to the public list, and tests show that no other function or view includes it.

### Interface

- Route `/admin` under the protected app group, rendered per request. `lib/auth-config.ts` lists `/admin` as a protected path (case and encoding aware, `/administrator` is not affected).
- The signed-in navigation shows an **Admin** link only after `admin:isAdmin` answers true for the signed-in caller. Until then, for everyone else and when Convex is not configured, it renders nothing. This costs one extra Convex client in the navigation, and the link is only a convenience.
- `features/admin/`: view (`admin-view.tsx`), containers (`admin-page.tsx`, `admin-nav-link.tsx`), function references and plain-language error messages. Views read rows by field name, so extra fields are never rendered. Removal asks for confirmation first and says that requests and loans are kept.
- States: loading, empty (per section), error, not-authorized, signed-out and unavailable (no Convex URL), and a polite status for each result. A refusal is shown as the server's answer; an unknown code gives one generic message.
- Accessibility: one `h1`, labelled sections, buttons named with the target (for example "Remove listing Cordless drill by Neighbour 0A1B2C3"), results in `role="status"`, errors in `role="alert"`, status and the trusted mark in words, buttons disabled while a change is sent.
- Without Clerk or Convex keys the page renders a notice and the build works.
- Test wiring: `vitest.config.mts` and the `test:convex` script include `tests/admin`.

## Out of scope and known limits

- Any admin decision on a request, any admin return of a loan, role management, and an admin view of contact data. None exist by design.
- Hard deletion of a listing, restoring a removed listing, and notifying people about a removal (no event is written).
- Lists are bounded at 200 rows with a "most recent only" note. There is no paging or search yet; a lender beyond the newest 200 users cannot be reached from the page. Since TASK-QUALITY the note says in words that the list stops at 200 entries and that older ones are not shown.
- The lenders section lists users, not only people with listings; the short label is the only way to tell them apart, matching the label shown next to each listing and loan. There is no name or contact data to show, by design.
- The admin link in the navigation opens a second Convex client for the signed-in shell. Merge it into one shared client if this becomes a cost.
- A deployment must set `LENDLOOP_ADMIN_CLERK_IDS` (names only in `.env.example`). With it unset or blank nobody is an admin.
- The generated Convex API files are not committed. The client refers to functions by name, and a test checks that these names match the server.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run build`

Results are recorded by the checks run on the commit. Tests added or changed:

- `tests/admin/admin.test.ts` (Convex test runtime, fixed UTC clock, synthetic admin and three users): the admin answer from the allowlist, forged admin claims ignored, allowlist changes taking effect at once, no stored role; removal of a listing with pending, approved, declined and returned requests (request rows compared before and after and unchanged, nothing deleted, no event, `removedAt` equal to `updatedAt`); removing another's and one's own listing; the listing leaving browsing, My listings and the public list; `TOOL_REMOVED` on approval afterwards with the request still pending; decline and return still possible; history still visible to both parties; the already-removed no-op; `TOOL_NOT_FOUND`; all loans in every status with exact field lists, no contact data or raw ids, stable references, newest first, loans on removed listings, empty, exactly at the limit and over it; the bound on listings and lenders; marking and unmarking, idempotence, only the named user, `USER_NOT_FOUND` with no change, no side effects, no extra rights for a trusted lender, no badge on the public list or any other view; the admin getting `REQUEST_NOT_FOUND` and no change on approve, decline and return of a request they are not a party to.
- `tests/admin/admin-negative.test.ts`: every admin function called by an anonymous caller (`UNAUTHENTICATED`), by the owner, a borrower, an unrelated user and a signed-in user with no row (`FORBIDDEN`), with no change; a user cannot mark themselves trusted or clear another's flag; identical refusals whatever the target; forged `role`, `isAdmin`, `admin`, `trusted`, `trustedLender`, `ownerId` and `status` arguments rejected for an ordinary user and for the admin; missing, empty and wrong-table ids; forged session claims; an allowlisted admin without a row.
- `tests/admin/admin-source.test.ts`: the exact set of admin functions, none that decides or returns a request; every function authenticates and checks the role; the role is refused before any row lookup; no claim, argument or environment read in the admin module; no insert, delete, replace, event or network call; exactly three patches; only an id as argument; every list bounded.
- `tests/domain/schema.test.ts` (changed): the users table now allows one more field, the optional boolean `trustedLender`, and still no role or owner; the admin argument shapes carry only an id. The assertion about the users fields was updated on purpose; the other assertions are unchanged.
- `tests/unit/admin-views.test.ts`: every state, sections and headings, the listing rows with named buttons, the confirmation step, disabled buttons while sending, loans with status in words and no approve, decline or return control, the limited-list note, the badge in words in the admin view only, no ids or contact data in the markup, escaped markup, the status and error messages, the error text for each stable code, and no badge on the public list or Browse tools even when a row carries a flag.
- `tests/unit/admin-pages.test.ts`: the page renders without keys and per request; `/admin` is protected (case and encoding), `/administrator` is not; the navigation shows no admin link without the server's answer; client function names match the server; the client sends no role, admin, trusted or owner field and only an id per action; no public or other signed-in view source mentions a trusted lender.

Not run in this change and still to be recorded:

- **Deferred: no live browser journey was run.** A real admin and a real ordinary user at the Clerk gate: the admin link appearing only for the admin, removing a listing, viewing all loans, marking and clearing the trusted mark, and the ordinary user seeing the not-allowed message and being refused on direct calls. Keyboard and screen reader checks of the page.
- The allowlist set on a real deployment (`LENDLOOP_ADMIN_CLERK_IDS`) and the real Clerk subject of the admin.
- The browser end-to-end journey (`tests/e2e/admin*`) once signed-in end-to-end setup exists.

## Follow-ups

- Run the live admin and ordinary-user journeys and record the result.
- Add paging or search to the admin lists if the board grows.
- Decide whether removing a listing should tell the owner and the people with open requests (an event type would be needed).
- Overdue reminders and event delivery remain separate tasks.
