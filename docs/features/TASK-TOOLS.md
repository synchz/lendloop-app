# TASK-TOOLS: Listings, discovery and My listings

## Requirement

REQ-011: A signed-in user can list a tool. REQ-012: A user can edit or remove their own listing. REQ-016: Signed-in users can browse tools with their current availability, filtered by category. REQ-017: A user has a My listings view. REQ-022: Users manage only their own listings, and direct calls cannot bypass that.

## Use cases

- A signed-in neighbour adds a tool with a name, category, condition and short description. It appears in Browse tools for everyone who is signed in, and in the owner's My listings.
- The owner corrects the details of a listing, or removes it when they stop lending it.
- A neighbour opens Browse tools, sees each tool with its condition, description and whether it is free today, and narrows the list to one category.
- The owner sees that a listing with a pending or approved request cannot be edited or removed yet, and why.
- Someone who tries to change a listing that is not theirs gets the same answer as for a listing that does not exist.

## Acceptance criteria

- REQ-011-AC1: Signed-in user can submit name, category, condition and short description.
- REQ-011-AC2: Input is validated on the server.
- REQ-011-AC3: Owner is derived from authenticated identity, never accepted from client input.
- REQ-011-AC4: New listing is persisted and appears in the correct views.
- REQ-012-AC1: A user can edit only a listing they own.
- REQ-012-AC2: A user can delete only a listing they own.
- REQ-012-AC3: Attempts against another user's listing are rejected by Convex even when called directly.
- REQ-012-AC4: Admin removal is separately authorized by REQ-021.
- REQ-012-AC5: Deletion behavior for listings with pending or approved requests follows the agreed lifecycle rule.
- REQ-016-AC1: Authenticated query returns the allowed tool details and computed availability.
- REQ-016-AC2: Availability is derived from persisted state, not a client flag.
- REQ-016-AC3: Results can be filtered by category.
- REQ-016-AC4: Ownership and other private fields are returned only where the view is authorized to see them.
- REQ-017-AC1: Shows only the caller's listings.
- REQ-017-AC2: Supports the permitted create/edit/delete actions.
- REQ-017-AC3: Empty, loading and error states are clear.
- REQ-022-AC1: User can manage only their own listings.
- REQ-022-AC3: Direct Convex calls cannot bypass these checks.
- REQ-022-AC4: Unauthorized attempts do not disclose whether unrelated records exist beyond a generic not-found/forbidden policy.

## What was implemented

- `convex/tools.ts`: six public functions. Each one states its policy in the file header.
  - `tools:register` (mutation, no arguments): a signed-in caller gets their own user row if it is missing. It exists because reads use `requireViewer`, which does not create rows, and no earlier function creates one. Nothing about the user is sent; the row comes from the identity.
  - `tools:create`: arguments are `name`, `category`, `condition` and an optional `description`. The caller is found with `ensureViewer`, the text is checked with `validateToolInput`, and the listing is stored active, with `ownerId` taken from the caller's user row and `createdAt`/`updatedAt` from the server clock. Convex rejects any other argument, so a forged `ownerId`, `status`, `role` or `available` fails before the handler runs.
  - `tools:update`: arguments are `toolId` and the four content fields. Only the owner of an active listing can change it. The rule `checkOwnerEdit` refuses while a pending or approved request exists (`LISTING_LOCKED_BY_REQUESTS`). Declined and returned requests do not block. Owner, status and creation time are never touched.
  - `tools:remove`: argument is `toolId`. Same ownership rule, then `checkOwnerRemove` (`LISTING_HAS_OPEN_REQUESTS` while a pending or approved request exists). Removal is soft: `status` becomes `removed`, `removedAt` and `updatedAt` are set, and the row and all request history stay. There is no physical delete anywhere, and no admin removal here: that is the separate REQ-021 task.
  - `tools:listActive`: any signed-in caller with a user row. Optional `category`. Returns active listings as `{ id, name, category, condition, description, available }`. `available` comes from `isToolCurrentlyAvailable` with the tool's approved requests and today's UTC date from the server clock (`todayUtc`). No owner id, user id, subject, timestamp or status is returned. Rows are sorted by name, category, then id.
  - `tools:listMine`: the caller's own active listings, with the same fields plus `locked` (a pending or approved request exists). The admin sees only their own listings here too.
- Generic refusal: for edit and remove, another user's listing, a missing listing and an already removed listing all return `TOOL_NOT_FOUND` with the same payload, so a caller cannot tell them apart. The lock codes are reached only after the ownership check, so only the owner can learn that open requests exist. An admin has no extra rights on these functions.
- My listings choice: removed listings are left out of My listings (and out of discovery). They stay in the database as history. They are not shown with a "removed" label because nothing can be done with them in this task.
- Interface: `features/tools/tool-list-view.tsx` (Browse tools: category filter, rows, states), `features/tools/my-listings-view.tsx` and `features/tools/listing-form.tsx` (add, edit and remove with confirmation), `features/tools/messages.ts` (plain text for the stable error codes), and `features/tools/connection.tsx`, `tools-board.tsx` and `my-listings.tsx` (Convex client with the signed-in session, session gate, error boundary). The views read rows by field name, so extra fields are never rendered.
- Routes under the protected app group: `/tools` and `/my-listings`, both rendered per request. `lib/auth-config.ts` lists them as protected paths for the proxy, and the signed-in navigation links to them. Without Clerk or Convex keys the pages show a notice and the production build works.
- Accessibility: every input has a label, form errors are linked with `aria-describedby` and announced with `role="alert"`, results and counts use `role="status"`, availability and lock state are shown in words, buttons are named with the listing name, and removal asks for confirmation.
- Test wiring: `vitest.config.mts` and the `test:convex` script include `tests/tools`.

## Out of scope and known limits

- Admin removal of any listing (REQ-021) and the borrow request lifecycle are separate tasks. Until requests exist, `locked` is always false in a real deployment.
- Discovery shows availability for today only. It does not reserve a tool for a future period.
- Discovery and My listings read all matching tools and their approved requests on each run. That is fine for a neighbourhood board. Add paging if lists grow large.
- Reads need a user row. The pages call `tools:register` once after sign-in, so a first-time user is not turned away.
- The generated Convex API files are not committed. The client refers to functions by name, and a test checks that these names match the server.
- The text of the edit form's length hints repeats the server limits for help only. The server is the only authority.
- Live signed-in browser journeys were not run. They are deferred; the evidence is direct-call tests and rendered-output tests.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run build`

Results are recorded by the checks run on the commit. Tests added:

- `tests/tools/tools.test.ts` (Convex test runtime, fixed UTC clock, synthetic admin and two users): the module exports exactly the agreed functions; anonymous callers are rejected by every function and write nothing; create stores the caller as owner and ignores any claim of ownership, because forged `ownerId`, `owner`, `status`, `role`, `trusted`, `available`, `removedAt` and `createdAt` arguments are rejected and nothing is created; server validation of name and description (boundaries, control characters, normalization, no echo of the value) and of category and condition; edit by the owner changes only content and `updatedAt`; edit and remove by an unrelated user, the admin, on a missing listing and on a removed listing all return the identical `TOOL_NOT_FOUND` payload and change nothing; forged owner and status arguments on edit and remove are rejected; pending and approved requests lock edit and removal while declined and returned requests do not; a request on another listing does not lock; non-owners do not see the lock codes; removal is soft, keeps the row and request history, and a repeated removal does not change `removedAt`; discovery returns exactly the six allowed fields with no owner or user identifier in the JSON, hides removed listings, filters by category, rejects unknown categories and client-supplied availability, date or owner arguments; availability is computed for approved loans that start, end or cover today, are overdue, are in the future, are returned, pending or declined, at 23:59:59.999Z and 00:00:00.000Z; My listings returns only the caller's own active listings, with `locked`, also for the admin.
- `tests/unit/tools-views.test.ts`: rendered rows show the allowed fields and availability in words, and never an id or owner data even when a row carries them; markup is escaped; the filter is labelled and announces the count; create and edit forms have labelled inputs, send only the four content fields and link errors to the inputs; locked listings have disabled, described buttons; removal asks for confirmation; loading, empty, error, signed-out and unavailable states have the right roles and text; error text is plain and generic for unknown codes.
- `tests/unit/tools-pages.test.ts`: both pages render without keys, are rendered per request, `/tools` and `/my-listings` are protected paths (also with different case and encoding), navigation links to them, the client function names match the server exports, and the client source contains no owner, role, status or availability field.

Manual evidence still to be recorded: signed-in browser journeys (keyboard use, screen reader announcements, real Clerk sessions against a live Convex deployment).

## Follow-ups

- REQ-021: admin removal as its own function with its own authorization.
- Borrow request task: create requests against these listings, which will make `locked` and `available` change.
- Add an end-to-end journey for create, edit, remove and filter once signed-in end-to-end setup exists.
- Consider paging or stored counts if the number of listings grows.
