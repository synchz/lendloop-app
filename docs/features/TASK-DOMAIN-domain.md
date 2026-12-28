# TASK-DOMAIN: Lending rules, stable errors and reserved data model

## Requirement

REQ-020: Borrow requests follow a fixed state machine that the backend enforces. REQ-023: Backend inputs are validated at runtime and errors stay safe.

This task freezes the pure rules (state machine, dates, availability, listing lifecycle and text limits), the stable error codes and the Convex validators, and reserves the schema and indexes for tools, borrow requests and the durable notification outbox. No public query or mutation uses them yet, so it covers only the rule part of these requirements. Validation of signed HTTP calls arrives with the automation task, and REQ-020 and REQ-023 are not complete until the lifecycle functions and that task are in.

## Use cases

- A neighbour requests a tool for a date range. The range must be real calendar dates, start today or later, last at most 14 days and start within 90 days.
- A neighbour asks for a tool on the day another loan ends. This conflicts. Asking for the next day does not.
- An owner approves a request. The approval is refused when the tool was removed, the start date has passed, another loan is overdue, or an approved loan overlaps.
- An owner declines a request, or the owner or the borrower marks an approved loan returned. Nothing can leave "declined" or "returned".
- An owner edits or removes a listing only while no request is pending or approved. An edit is refused with `LISTING_LOCKED_BY_REQUESTS` and a removal with `LISTING_HAS_OPEN_REQUESTS`.
- An admin removes a listing. Requests stay as they are: pending requests can no longer be approved, and approved loans can still be returned.
- A caller sends bad input and gets a stable code such as `INVALID_DATE` with no message, stack trace or personal data.

## Acceptance criteria

- REQ-020-AC1: State transitions follow the documented state machine.
- REQ-020-AC2: Invalid transitions are rejected server-side.
- REQ-020-AC4: State-changing operations have deterministic tests.
- REQ-023-AC1: Convex arguments use runtime validators.
- REQ-023-AC3: IDs, enums, lengths, dates and status transitions are checked.
- REQ-023-AC4: Errors do not expose secrets, stack traces or unnecessary personal data.

## What was implemented

- `convex/domain/catalog.ts`: frozen lists for categories (`tools`, `electronics`, `kitchen`, `garden`, `sports`, `outdoor`, `home`, `other`), conditions (`new`, `good`, `fair`, `needs_repair`), tool status (`active`, `removed`), request status (`pending`, `approved`, `declined`, `returned`), outbox status (`pending`, `delivering`, `sent`, `exhausted`, as in Automation contract v1) and the limits.
- `convex/domain/errors.ts`: the three identity codes are unchanged. New stable codes: `INVALID_STATE_TRANSITION`, `TOOL_REMOVED`, `TOOL_NOT_FOUND`, `REQUEST_NOT_FOUND`, `LISTING_LOCKED_BY_REQUESTS` (owner edit refused), `LISTING_HAS_OPEN_REQUESTS` (owner remove refused), `SELF_BORROW_FORBIDDEN`, `DATE_OVERLAP`, `OVERDUE_LOAN_BLOCKING`, `INVALID_DATE`, `INVALID_DATE_RANGE`, `REQUEST_WINDOW_EXPIRED`, `INVALID_CATEGORY`, `INVALID_CONDITION`, `INVALID_TOOL_NAME`, `INVALID_TOOL_DESCRIPTION`, `VALIDATION_ERROR`. Rule checks return a result with the code; they do not throw.
- `convex/domain/stateMachine.ts`: the only edges are pending to approved (owner), pending to declined (owner) and approved to returned (owner or borrower). Declined and returned are terminal and there is no cancellation. A caller who is neither owner nor borrower gets `FORBIDDEN` before any state is revealed. The caller's relation is derived from stored ids.
- `convex/domain/dates.ts`: strict real Gregorian `YYYY-MM-DD` dates (month 13, day 32, 29 February in a non-leap year and loose formats are rejected; 2028-02-29 is accepted), day arithmetic that does not depend on the host time zone, the UTC calendar day of an instant, inclusive day counts and inclusive overlap (`a.start <= b.end` and `b.start <= a.end`). A loan is overdue from 00:00:00.000Z on the day after its end date.
- `convex/domain/availability.ts`: the request window and the create and approve checks.
  - Window: start today or later, end not before start, at most 14 inclusive days, start at most 90 days ahead (so the end is at most 103 days ahead).
  - On creation a past start date is `INVALID_DATE_RANGE`. On approval the window is checked again and a past start date is `REQUEST_WINDOW_EXPIRED`.
  - Pending requests reserve nothing and may overlap. Only approved loans block overlapping requests (`DATE_OVERLAP`).
  - An approved loan that ended before today and is not returned is overdue. It makes the tool unavailable and blocks every approval, including future ranges (`OVERDUE_LOAN_BLOCKING`), until it is returned. It does not block request creation. A future approved loan does not make the tool unavailable today.
  - Creation checks, in order: tool removed, borrowing your own tool, dates, overlap with an approved unreturned loan (`DATE_OVERLAP`). An overdue loan does not stop a non-overlapping request from being created. Approval checks, in order: request still pending, tool removed, window, overdue loan, overlap.
- `convex/domain/listing.ts`: two separate owner rules, each allowed only for an active listing with no pending or approved request (declined and returned requests do not block). `checkOwnerEdit` refuses with `LISTING_LOCKED_BY_REQUESTS`. `checkOwnerRemove` refuses with `LISTING_HAS_OPEN_REQUESTS`. A listing that is already removed gives `TOOL_REMOVED` from both. An admin may remove any active listing without touching requests. Removal is a status change, never a delete.
- `convex/domain/text.ts`: values are normalized to NFC, trimmed and counted in Unicode code points; overlong values are rejected, not cut. Tool name is required, 2 to 80 code points, one line. Description is optional, up to 500 code points, plain text with ordinary line feeds only. Control characters, including carriage return, tab and the Unicode line and paragraph separators, are rejected, as are unpaired surrogates and bidirectional controls. Clerk subject ids are 1 to 255 characters. Rejections never echo the value.
- `convex/lib/validators.ts`: Convex validators for category, condition, tool status, request status and outbox status, and argument shapes for create and update tool, remove tool, create borrow request and request transitions. None of them has an owner, borrower, role, trusted, status, availability or overdue field. It also has `throwDomainError` and `unwrap`, which throw a `ConvexError` whose data is only `{ code }`.
- `convex/schema.ts`: `users` is unchanged (no role, owner or trusted field). Reserved tables:
  - `tools` with indexes `by_status`, `by_owner`, `by_status_category`.
  - `borrowRequests` with the tool name and category snapshot taken at request time (no contact data) and indexes `by_tool_status`, `by_borrower`, `by_owner`, `by_status_endDate`.
  - `notificationOutbox` with optional lease fields `leaseOwner`, `leaseToken` and `leaseExpiresAt`, and indexes `by_dedupeKey`, `by_status_nextAttemptAt`, `by_eventId`, `by_status_leaseExpiresAt` (for the sweep that recovers events whose delivery lease expired).
- Test wiring: the unit and Convex test runs both include `tests/domain`.

## Out of scope and known limits

- No public query or mutation exists yet. Rejection of invalid transitions is shown at rule level; the lifecycle task must call these rules in every mutation, and it must read the tool, its requests and the clock on the server.
- Concurrent approvals are not tested here. The approval overlap check must run in the same mutation as the status change; that is checked when the mutation exists.
- Validation of signed HTTP calls from n8n belongs to the automation task. REQ-023 is not complete until then.
- The outbox table is reserved only. Writing events, delivery and retries come with the lifecycle and automation tasks.
- The outbox has no `payload` field. It is deferred to the automation task, which defines the strict, allowlisted canonical envelope, so no permissive schema is frozen here.
- Convex checks argument validators before a function runs, and its own validation message can include the rejected value. The stable codes above are returned by the domain rules. Function arguments that must always return a stable code can take a plain string and rely on the domain check; this is left to the lifecycle task.
- Unpaired surrogate code points (U+D800..U+DFFF) and bidirectional controls (U+061C, U+200E, U+200F, U+202A..U+202E, U+2066..U+2069) are rejected in names and descriptions. Other invisible formatting characters (for example zero-width space) are not rejected. U+200D (zero-width joiner) stays allowed for emoji sequences.
- A request that overlaps another pending request is allowed. When the first is approved, the second can no longer be approved.
- The README still describes `test:convex` as identity tests only; the README is outside this task.
- The generated Convex API files are not committed.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run build`

Results are recorded by the checks run on the commit. Tests added, all with a fixed clock (2026-12-28 UTC) and synthetic ids:

- `tests/domain/dates.test.ts`: valid and invalid dates (month 13, day 32, April 31, 29 February in leap, century and non-leap years, loose formats, non-strings), day arithmetic across month, year and leap days, the UTC day boundary at 23:59:59.999Z and 00:00:00.000Z, inclusive day counts, and overlap for same-day, shared end day, adjacent day, containment and disjoint ranges.
- `tests/domain/availability.test.ts`: the request window (14 and 15 days, 90 and 91 days ahead, 103 days ahead, past start, leap day), approval revalidation, current availability (covering loan, future loan, overdue loan, returned loan, pending and declined requests), and the create and approve checks including overdue blocking of approval (also for future ranges), creation allowed next to an overdue loan, and overlap.
- `tests/domain/state-machine.test.ts`: all 16 status pairs, terminal states, no cancellation, unknown statuses, owner, borrower and stranger for every edge.
- `tests/domain/listing.test.ts`: owner edit lock (`LISTING_LOCKED_BY_REQUESTS`) and owner remove refusal (`LISTING_HAS_OPEN_REQUESTS`) by pending or approved requests, and admin removal.
- `tests/domain/text.test.ts`: category and condition lists, name and description boundaries (including code points above the basic plane), NFC normalization, control characters and the Clerk subject limits.
- `tests/domain/errors.test.ts`: the frozen code set (ASCII, at most 64 characters), and that thrown errors carry only the code.
- `tests/domain/schema.test.ts` (Convex test runtime): validators match the domain lists, argument shapes carry no owner or role input, the reserved tables accept valid rows and reject bad status, unknown category, extra fields and missing snapshots, soft removal leaves requests untouched, every reserved index can be queried, the outbox accepts only the four contract statuses (`failed` and `dead_letter` are rejected), accepts the optional lease fields, rejects a `payload` field, and the lease-expiry index finds delivering events whose lease has passed.
- `tests/domain/purity.test.ts`: `convex/domain` imports only its own modules and does not read the environment, clock or randomness.
- `tests/unit/authorization.test.ts`: the identity error codes are unchanged.

Manual evidence: the state, date and removal policy and the interfaces need approval from the architect. Concurrency and signed HTTP validation remain pending until later tasks and are not claimed.

## Follow-ups

- Lifecycle task: create, edit, remove, request, approve, decline and return functions that use these rules, write the outbox event in the same mutation, and test concurrent approvals.
- Decide whether tool arguments should accept plain strings so every bad value returns a stable code.
- Automation task: runtime validation of signed HTTP calls and outbox delivery.
- Admin task: the trusted lender flag, if it is still wanted.
- Update the README description of `test:convex`.
