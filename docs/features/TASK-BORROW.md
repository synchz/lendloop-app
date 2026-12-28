# TASK-BORROW: Borrow requests, owner decisions, returns and scoped views

## Requirement

REQ-013: A signed-in neighbour can ask to borrow another neighbour's tool for a date range. REQ-014: The tool owner approves or declines a pending request. REQ-015: The borrower or the owner marks an approved loan returned. REQ-018: A borrower has a My requests view. REQ-019: An owner has an Incoming requests view. REQ-020: Requests follow the documented state machine and approvals can never overlap. REQ-022: People act only on requests that involve them, and direct calls cannot bypass that.

This task covers the borrow lifecycle and its two views. It does not complete REQ-030 (notifications): events are now queued by every transition, but delivery is a later task.

## Use cases

- A neighbour opens Browse tools, picks a tool that is not theirs, chooses a start and an end date and sends a request. The owner is told through the outbox, and the request waits as pending.
- The owner opens Incoming requests and approves or declines a pending request. Approval is checked again at that moment against the tool, the start date, any overdue loan and every approved range, so a second, overlapping approval is refused.
- When the tool comes back, the borrower or the owner marks the loan returned. Marking it twice, or both people marking it at once, ends in the same returned loan with one event.
- The borrower sees only their own requests in My requests. The owner sees only requests on their own tools, with a short borrower label and no contact details.
- Someone who is not part of a request gets the same answer as for a request that does not exist.

## Acceptance criteria

- REQ-013-AC1: Authenticated borrower selects a tool and valid start/end dates.
- REQ-013-AC2: Start is not after end; date range is within the agreed policy.
- REQ-013-AC3: Owner cannot request their own tool.
- REQ-013-AC4: Request is rejected if the tool is not requestable or the range conflicts with an approved loan.
- REQ-013-AC5: A new request is persisted as pending.
- REQ-013-AC6: A request event is durably queued for notification without making the user-facing mutation depend on n8n availability.
- REQ-014-AC1: Only the tool owner or admin may decide a request, subject to agreed admin powers.
- REQ-014-AC2: Only pending requests may be approved or declined.
- REQ-014-AC3: Approval rechecks availability and overlapping approved ranges atomically.
- REQ-014-AC4: A conflict returns a stable domain error and does not approve the request.
- REQ-014-AC5: Status change is recorded and notification delivery is scheduled reliably.
- REQ-015-AC1: Only the borrower, tool owner or explicitly authorized admin may mark returned (owner decision required).
- REQ-015-AC2: Only an approved/active loan can transition to returned.
- REQ-015-AC3: Return time is server-generated.
- REQ-015-AC4: Repeated return attempts are idempotent or return a stable already-returned result.
- REQ-015-AC5: Tool becomes available subject to other approved date ranges.
- REQ-018-AC1: Shows only requests where the caller is the borrower.
- REQ-018-AC2: Shows tool, date range and request/loan status needed by the borrower.
- REQ-018-AC3: Does not reveal unrelated borrower or owner data.
- REQ-019-AC1: Shows requests for tools owned by the caller.
- REQ-019-AC2: Shows the minimum borrower and request information needed to decide.
- REQ-019-AC3: Only pending requests expose approve/decline controls.
- REQ-019-AC4: Backend authorization remains authoritative.
- REQ-020-AC1: State transitions follow the documented state machine.
- REQ-020-AC2: Invalid transitions are rejected server-side.
- REQ-020-AC3: Concurrent approvals cannot create overlapping approved loans for the same tool.
- REQ-020-AC4: State-changing operations have deterministic tests.
- REQ-022-AC1: User can manage only their own listings.
- REQ-022-AC2: User can act only on requests involving their own tools or their own borrowing, within the allowed transition.
- REQ-022-AC3: Direct Convex calls cannot bypass these checks.
- REQ-022-AC4: Unauthorized attempts do not disclose whether unrelated records exist beyond a generic not-found/forbidden policy.

## What was implemented

### Decisions this task applies (the fixed admin powers and the adopted defaults)

- **Admin powers are limited** to removing any listing, viewing all loans and marking a lender trusted. An admin does not approve or decline requests on tools they do not own and does not mark loans returned. So **only the tool owner decides a request, and only the borrower or the tool owner marks a loan returned.** An admin who is not a party is treated like any other unrelated user. This is how REQ-014-AC1 and REQ-015-AC1 read "subject to agreed admin powers" and "explicitly authorized admin": no admin is authorized for these steps.
- **No cancellation and no expiry transition.** A pending request whose start date has passed stays pending; it can no longer be approved (`REQUEST_WINDOW_EXPIRED`) but the owner can still decline it.
- **Dates** are inclusive UTC calendar dates. The rules are the existing ones in `convex/domain/availability.ts` (`checkCreateRequest`, `checkApproval`, `validateRequestDates`) and `convex/domain/stateMachine.ts` (`authorizeTransition`, `actorFor`), with `todayUtc` and the server clock. Nothing about the borrower, owner, status, role or time is accepted from the client.
- **Pending requests do not reserve a tool.** Only approved, unreturned loans block a range, including future ones.

### Convex functions

- `convex/requests.ts`, each function with its policy in the file header:
  - `requests:create` (`toolId`, `startDate`, `endDate`): any signed-in caller who is not the tool owner. The tool must be active, the dates valid, and the range free of approved loans. Stores a `pending` request with `ownerId` copied from the tool and the `toolNameAtRequest` and `categoryAtRequest` snapshots. A missing tool gives `TOOL_NOT_FOUND`; a removed one `TOOL_REMOVED`; the owner `SELF_BORROW_FORBIDDEN`.
  - `requests:approve` (`requestId`): the tool owner only, pending only. In the same mutation it rechecks the tool (`TOOL_REMOVED`), the start date (`REQUEST_WINDOW_EXPIRED`, the request stays pending), overdue loans on the tool (`OVERDUE_LOAN_BLOCKING`) and overlapping approved loans (`DATE_OVERLAP`). A refusal throws, so nothing is written, including the event.
  - `requests:decline` (`requestId`): the tool owner only, pending only. It does not recheck the tool or the window, so an owner can always clear a request that can no longer be approved.
  - `requests:listMine`: the caller's own requests.
  - `requests:listIncoming`: requests on tools the caller owns.
- `convex/loans.ts`: `loans:markReturned` (`requestId`): the borrower or the tool owner, approved only. The return time is the server clock.
- `convex/lib/outbox.ts`: `enqueueOutboxEvent(ctx, { eventType, requestId, now })` now takes the request id, loads the stored row with `ctx.db.get` (which sees the mutation's own update in the same transaction), refuses a missing row or an id of another table, and builds the event only from that row. Its other behaviour (one row per dedupe key, no network call, no clock) is unchanged. The contract text is updated in `docs/automation-contract.md`.

### Atomic recheck and concurrent approvals

Approval reads the tool's approved requests (index `by_tool_status`) inside the mutation and then moves its own request into that same index range. Convex runs a mutation as one transaction with optimistic concurrency: if two approvals for one tool run at the same time, each has read a range that the other writes into, so one of them conflicts, is retried, sees the other's approval and fails with `DATE_OVERLAP`. Only one overlapping approval can succeed. The same holds for approving one request twice (the second sees `approved` and gets `INVALID_STATE_TRANSITION`) and for an approve racing a decline.

### Repeated return: idempotent

A repeated `loans:markReturned` by the borrower or the owner **succeeds with `{ alreadyReturned: true }`** and the original `returnedAt`. It changes nothing and writes no second event. This was chosen over an error so a double click, a retry after a lost response, and both people returning at the same moment all end in the same successful state. It is only reachable by a party: an unrelated user gets the generic not-found answer, so the returned state is not revealed. A pending or declined request still gives `INVALID_STATE_TRANSITION`.

### Generic refusal

A request that is missing and a request the caller is not a party to both give `REQUEST_NOT_FOUND` with identical data, for every caller who is not a party (including an admin). A borrower deciding on their own request gets `FORBIDDEN`, because they are a party. A party who asks for a step the status does not allow gets `INVALID_STATE_TRANSITION`.

### Events

Every successful transition enqueues its event in the same mutation with `enqueueOutboxEvent`, using the mutation's single clock reading: `created` (to the lender) on create, `approved` and `declined` (to the borrower), `returned` (to the lender). No function calls n8n, fetches or schedules, so an n8n outage cannot affect any of them. If the event cannot be written, the whole mutation fails and nothing changes.

### Views and data minimization

- My requests rows: `id`, `toolName` (snapshot), `category`, `startDate`, `endDate`, `status` and `overdue` (computed from the server clock). No owner, tool id or other user's data.
- Incoming requests rows: the same plus `borrowerRef`, a label such as `Neighbour 0A1B2C3`. It is a hash of the owner id and the borrower id: stable for one owner and different between owners. It is a short, unsalted hash, not a secret and not a guarantee of anonymity: someone who already holds the ids could recompute it and compare. It holds no id, subject or contact detail, and the ids are never sent to the client. There is no name, email or other contact data anywhere in these views.
- Both views include settled requests, so an owner can return an approved loan and a borrower can see what happened. Requests on a removed listing stay visible with their snapshot.

### Interface

- Routes under the protected app group: `/my-requests`, `/incoming-requests` and `/tools/<id>/request`, all rendered per request. `lib/auth-config.ts` lists the first two as protected paths (the third is under `/tools`). The signed-in navigation and the dashboard link to the two views. Browse tools shows a "Request to borrow" link only for tools that are not in the caller's own listings, and only once the caller's own listings have loaded. The link is a convenience; the server refuses a request on one's own tool anyway.
- `features/requests/` (views, container components, messages, references), `features/loans/` (return button and reference), `features/tools/request/` (form view and container). Views read rows by field name, so extra fields are never rendered. Only pending incoming requests show Approve and Decline; approved loans show Mark returned. Each failure shows the server's plain-language answer; unknown codes give one generic message.
- Accessibility: labelled date inputs with the rules in help text linked by `aria-describedby`, errors announced with `role="alert"`, results and counts with `role="status"`, status and overdue shown in words, buttons named with the tool and dates, disabled while a change is sent.
- Without Clerk or Convex keys the pages render a notice and the build works.
- Test wiring: `vitest.config.mts` and the `test:convex` script include `tests/requests` and `tests/loans`.

## Out of scope and known limits

- Borrower cancellation, automatic expiry, and any admin override of a decision or a return. Admin removal of listings, the all-loans view and marking a lender trusted are other tasks.
- Delivery of the events: the dispatcher, signed endpoints and n8n workflows. This task only queues events. REQ-030 is not complete.
- The overdue reminder cron and its event.
- Concurrency evidence: the test runtime runs top-level transactions one after another, so the concurrent-approval tests show that the second approval sees the first and is refused, not the optimistic-concurrency retry itself. That retry is a documented Convex guarantee for the read-then-write pattern used here and still needs a check on a live deployment.
- A borrower can hold several pending requests for the same tool and dates. Only the owner's approval decides, and only one overlapping approval can succeed.
- A removed listing is soft-removed only by the later admin task; until then tests remove it by writing the row directly.
- Lists read all of a person's requests on each run, which is fine for a neighbourhood board. Add paging if lists grow.
- The generated Convex API files are not committed. The client refers to functions by name, and a test checks that these names match the server.
- The form's length and range hints repeat the server limits for help only. The server is the only authority.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run build`

Results are recorded by the checks run on the commit. Tests added or changed:

- `tests/requests/requests-create.test.ts` (Convex test runtime, fixed UTC clock, synthetic admin and three users): module surface; anonymous refusal; the stored pending request with owner and snapshots from the server; forged `borrowerId`, `ownerId`, `status`, `createdAt`, `role`, `trusted` and `today` arguments; the created event for the lender and its timing; creation while the notification service is down (the network function is stubbed and never called); rollback when the event cannot be written; own tool, admin on own tool, removed and missing tool; invalid, reversed, too-long, past and too-far dates; the 14-day and 90-day limits; the UTC day boundary at 23:59:59.999Z and 00:00:00.000Z; overlap with an approved loan (same, touching either end, inside, spanning, adjacent on both sides, future); pending, declined, returned and other-tool requests not blocking.
- `tests/requests/requests-decisions.test.ts`: owner approval with server time and the approved event for the borrower; anonymous and forged arguments; the borrower is `FORBIDDEN`; an unrelated user, another lender, the admin and a missing id get identical `REQUEST_NOT_FOUND` data; only pending can be decided (approved, declined, returned refused, no change, no event); decline with its event, also after the window or removal; overlap recheck, adjacency, a loan approved after the request was made; concurrent approvals (two, five, the same request twice, approve against decline); `TOOL_REMOVED`; `REQUEST_WINDOW_EXPIRED` including the 23:59:59.999Z and 00:00:00.000Z boundary; `OVERDUE_LOAN_BLOCKING` until the loan is returned and its own boundary; rollback when the event cannot be written; independence from the notification service.
- `tests/requests/requests-views.test.ts`: both views reject anonymous callers and callers without a user row; only the caller's own rows; exact field lists; no owner, borrower, tool id, subject, issuer or contact data in the JSON; stable, owner-specific borrower references; settled rows and removed listings; overdue from the server clock; forged arguments rejected; stable order.
- `tests/requests/lifecycle-source.test.ts`: the lifecycle sources make no network call, scheduling, environment or random access; every write is paired with its event of the right type; nothing writes the outbox table directly or deletes a request; every function authenticates; arguments carry only ids and dates.
- `tests/loans/loans.test.ts`: return by the borrower and by the owner with server time; anonymous and forged arguments; the returned event for the lender; an unrelated user, another lender, the admin and a missing id get identical errors, also after the return; pending and declined refused; returned is terminal; replay by either party and concurrent returns are idempotent with one event; availability after return, including other approved ranges and overdue loans; rollback when the event cannot be written; independence from the notification service; a full lifecycle with one event per transition and no duplicates.
- `tests/outbox/outbox.test.ts` and `tests/outbox/outbox-boundary.test.ts` now call the helper with the request id. Their assertions are unchanged in substance: where a test used to pass a modified request document, it now changes the stored row first. One case changed in kind: an unknown category cannot be stored on a request at all, so that test now asserts the stored row refuses it. New tests show that request values, parties and a claimed status passed alongside the id cannot reach the event, that a missing row and an id of another table are refused, and that no field outside the contract is stored.
- `tests/unit/requests-views.test.ts`: rendered rows, statuses in words, no ids or contact data even when a row carries them, escaped markup, Approve and Decline only for pending, Mark returned only for approved, disabled buttons while sending, the server's answer shown, loading, empty, error, unavailable and signed-out states, the request form (labelled inputs, only two dates sent, linked errors, sent confirmation), the request link on Browse tools only for requestable tools, and the error text for each stable code.
- `tests/unit/requests-pages.test.ts`: the three pages render without keys and are rendered per request, the new paths are protected (also with different case and encoding), navigation and dashboard links, the client function names match the server exports, and the client source contains no owner, borrower, status, role or time field.

Not run in this change and still to be recorded:

- Live signed-in two-user journey at the Clerk gate (create, approve, decline, return by borrower and by owner), keyboard use and screen reader checks. **Deferred: no live browser journey was run.**
- The optimistic-concurrency retry for truly simultaneous approvals on a live Convex deployment.
- The browser end-to-end journey (`tests/e2e/loans*`) once signed-in end-to-end setup exists.

## Follow-ups

- Dispatcher, signed endpoints and n8n workflows to deliver the queued events (REQ-030).
- Overdue reminders at 09:00 UTC, one per loan per day.
- Admin removal of any listing, all-loans view for admins, and marking a lender trusted (separate tasks).
- Decide whether a lender who records a return themselves should still get the returned event.
- Add paging if request lists grow.
