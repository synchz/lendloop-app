# TASK-OVERDUE: Overdue selection, UTC day key and idempotent reminder write-back

## Requirement

- REQ-031: overdue loans are reminded about automatically, once per loan per UTC day, by the automation service. Convex decides which loans are overdue from stored data and the server clock; n8n asks for them over a signed endpoint and reports each result back, signed, so that a repeated run does not record a reminder twice.

This task builds the **Convex side** of that: the authoritative overdue selection behind the signed query, the UTC day key and deterministic reminder key, and the check that the signed reminder write-back is recorded once per loan and day. **It covers only part of REQ-031.** The 09:00 UTC schedule and the n8n reminder workflow are separate tasks, and a live run is deferred; the table in [Acceptance criteria](#acceptance-criteria) says exactly what is closed here and what is not.

## Use cases

- At 09:00 UTC the automation service asks `POST /api/automation/v1/overdue/query` for a page of loans to remind about. It gets only loans that are approved, not returned, and past their end date on the server's UTC date, each with the five fields a reminder needs.
- A loan due today is not overdue until 00:00:00.000Z tomorrow. A loan that was returned is never listed, however old its end date.
- The service sends a reminder for each item and reports the outcome to `reminders/writeback`, using the item's key. If the answer is lost, it sends the same command again and gets the same answer with no second record.
- A loan that already has a reminder recorded for today is not offered again today. Tomorrow, if the loan is still out, it is offered again under tomorrow's key.
- The list is long. The service pages through it with the cursor it is given and gets every loan once, even if loans are returned or reminded between pages.
- A loan is returned between the query and the write-back. The write-back checks the stored loan again and refuses it if it was returned before the reminder day.
- A request that is unsigned, signed with another key, too old, or carries a cursor the server did not issue is refused with a stable code and no loan data.

## Acceptance criteria

- REQ-031-AC2: It calls a protected Convex HTTP endpoint to obtain only currently overdue, unreturned loans.
- REQ-031-AC3: Each reminder has a deterministic idempotency key.
- REQ-031-AC5: Convex verifies the signature and records the result idempotently.
- REQ-031-AC6: Re-running the workflow does not create duplicate reminder records for the same loan and reminder period.

What this task covers, honestly:

| Criterion | In this task | Still open elsewhere |
| --- | --- | --- |
| REQ-031-AC2 | The protected endpoint is the signed `overdue/query` route. Behind it, `automation:overdueQuery` returns only approved loans whose end date is before the server's UTC date, with returned, pending, declined and already-reminded-today loans left out, paginated with a stable cursor. Tested through the signed HTTP route with the test signer and directly. | **Deferred, manual:** the workflow that calls the endpoint (the "It calls" part) is a workflow task and has not been run against a real n8n. |
| REQ-031-AC3 | The key is `reminderKeyFor(requestId, reminderDateUtc)` = `<requestId>:<reminderDateUtc>`, returned on every item and stored by the server on each reminder row. The same loan and day always give the same key; a new day gives a new one. | That the workflow sends the item's key as the write-back `idempotencyKey` is a workflow task. |
| REQ-031-AC5 | Unchanged transport: the write-back is signed and verified, then applied once with a receipt. Same key and same body replays the stored outcome (200); same key with another body is `409 IDEMPOTENCY_KEY_REUSED`. New here: the stored loan is rechecked at write-back, which is where a loan returned since the query is refused. | A live signed round trip with n8n (**deferred, live**). |
| REQ-031-AC6 | One row per `(requestId, reminderDateUtc)`: a second reminder for the same loan and day under another key is `409 CALLBACK_STATE_CONFLICT`, two write-backs that arrive together record one, and the query leaves out a loan that already has today's row. Tested by running the query and write-back cycle repeatedly. | **Deferred, manual:** the actual 09:00 UTC schedule and a repeat run of the real workflow, which belong to the workflow task. |

## What was implemented

### Rules (`convex/domain/overdue.ts`, pure)

- `reminderDateFor(nowMs)`: the UTC day key of an instant (the server's date for a run). The time is always an argument.
- `isOverdueLoan(loan, today)`: approved and `endDate` before `today`. Unknown status or malformed date is not overdue and does not throw.
- `isValidPageLimit`: a whole number from 1 to 100.
- `encodeOverdueCursor` / `decodeOverdueCursor`: the cursor is `c1_` plus the id of the last loan the page looked at, written as lower case hex, so it is always within 1 to 128 characters of `A-Z a-z 0-9 _ -`. Anything else decodes to nothing.
- `safeReminderToolName`: removes control, line separator, lone surrogate and bidirectional characters (the same set a listing name and an event refuse), normalizes to NFC, cuts to 80 code points, and falls back to `Tool` so a loan is never dropped for its name.
- `buildOverdueItem`: copies exactly `reminderKey`, `requestId`, `toolName`, `endDate`, `recipientUserId` and nothing else. `recipientUserId` is the borrower's user id, the same reference an event uses as its recipient.

### The query (`convex/automation.ts`, internal)

`automation:overdueQuery` now fills the page. It reads the server clock once, derives the date, reads approved loans with an end date before it through the index `by_status_endDate` (`status`, `endDate`, creation time), skips loans that have a row in `overdueReminders` for today, and builds items through `buildOverdueItem`. It writes nothing. Order is end date, then creation order, which does not change while nothing changes. The cursor's position is read from the stored request, so a loan returned or reminded between pages does not break it. One page reads at most 200 loans (`OVERDUE.SCAN_MAX`), so a page can hold fewer items than `limit` and still have a cursor; the caller continues until the cursor is `null`. A bad limit or a cursor that was not issued, names no borrow request or names one that is gone returns `INVALID_PAYLOAD` as a value. The function is still the same one internal query, and no other function was added.

### The route (`convex/http.ts`)

The route passes only the page size and cursor and answers the internal query's refusal through the existing stable-code helper. The result type of the internal function changed from a page to `{ ok: true, page } | { ok: false, code }`.

### Reservation (decision: none added)

No reservation row or state. The query is read only, and the write-back already rechecks the stored request and holds the one-row-per-loan-and-day uniqueness, so it is the reservation point. A reserved row created at query time would make the query write, would need an expiry for a run that never reports back, and would add a state to the write-back rules. What it could add is stopping two overlapping runs from both sending before either writes back; with one scheduled run a day that does not arise, and a lease is left as a follow-up. See [automation contract](../automation-contract.md#reservation).

### Failed reminder (decision: not retried the same day)

A `failed` reminder is recorded and counts as that loan's reminder for the UTC day: the loan is not offered again the same day and a second write-back is `CALLBACK_STATE_CONFLICT`. It is offered again the next day while it is still out. This changes no write-back rule and satisfies AC6 with the smallest change. A same-day retry would let a new key supersede a failed row; it is not built and is an owner decision, because it changes "one reminder per loan per day".

### Contract and wiring

[Automation contract](../automation-contract.md) gains the Overdue query section and updated notes. `vitest.config.mts` and `test:convex` include `tests/overdue`; `tests/integration/overdue` is already covered by the integration glob. No dependency, schema, index or validator changed.

## Out of scope and known limits

- **No n8n workflow and no 09:00 UTC schedule.** Nothing was sent to or received from n8n, and no live run was made. `convex/crons.ts` is unchanged.
- **No reservation lease.** Two workflow runs at the same time could both send a reminder before either writes back; the write-back then records one and refuses the other. Run the workflow once at a time.
- **No same-day retry of a failed reminder** (see above).
- **A short page is not the end.** A page can hold fewer items than `limit`, even none, with a cursor. After a run of loans that were all reminded today, the last page of an exact multiple of 200 loans may be empty.
- **A loan that becomes overdue after the cursor passed its place** is offered on the next run, not on the walk in progress.
- **The write-back's `idempotencyKey` is not forced to equal the item's `reminderKey`.** The row always stores the server-derived key and the one-row-per-day rule holds under any key, but the workflow should send the item's key so that a retry is a replay.
- **A write-back may name an earlier day than today** if the loan was overdue then (unchanged behaviour), which is what lets a write-back that crosses midnight be recorded for the day it was offered.
- A loan whose id cannot be used in a key is skipped (never the case for a Convex id).
- **Documents not updated here because they are outside this task's paths:** the table row "Inbound overdue query answer" in [security and data minimization](../security-and-data-minimization.md) still says `items` is empty in this version; the item fields are in the [automation contract](../automation-contract.md#items). The README's wording on write-backs is unchanged and still correct.
- The cursor is not signed. It can only name a position in a list the caller may already read, and a caller holds the signing secret, so a forged cursor skips or repeats nothing it could not already see.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run test:integration`
- `npm run build`

Tests added:

- `tests/overdue/overdue-rules.test.ts` (pure rules, fixed instants): the UTC day key and its change at exactly 00:00:00.000Z (also across a month, year end and leap day), overdue on the day after the end date and not on it, returned, pending and declined never overdue, malformed input, page limits, the cursor (round trip, character set, the longest id, refusals), tool name sanitizing, and the item holding exactly five fields with a deterministic key.
- `tests/overdue/overdue-query.test.ts` (Convex test runtime, fixed clock 2026-12-28 12:00:00Z): only approved loans with an end date before today are returned, oldest first; end date equal to today excluded; returned, pending and declined excluded; a loan returned after listing drops out; already processed today (sent, failed or skipped) excluded while a reminder from an earlier day does not exclude; the next UTC day offers the loan again; the midnight boundary and a year end; the item's exact fields and no lender, tool, contact or document data; the deterministic key; the name snapshot and its sanitizing; pagination across pages with a limit below the set (pages, cursors, same end dates, a page that ends exactly at the last loan, a changed page size, a cursor loan returned or reminded between pages, a loan added with the same end date); the scan bound; refusals (words, hex, wrong version, another table's id, a deleted request, bad limits, an unknown argument); the query writes no row.
- `tests/overdue/overdue-source.test.ts`: the domain module is pure; the query is internal, read only, bounded and uses the status and end date index; it takes no date or status from the caller; the write-back rechecks and keeps its uniqueness before it inserts; no reservation table; the route passes only page size and cursor; the wiring runs the new tests.
- `tests/integration/overdue/overdue-http.test.ts` (signed HTTP through `t.fetch` with the test signer): the contract page and its exact fields and headers; no personal or lender data; paging over HTTP; invalid cursors refused with `400 INVALID_PAYLOAD` and no data; no date, status or owner accepted from n8n; the midnight boundary through the server clock; refusal of a request with no signature headers, another secret, a flipped signature, a signature for another route, a stale or future timestamp, a wrong media type, an event id that differs from the header, and no secret configured (503), each with a stable code and no loan data; the write-back recorded once under the item's key, with a receipt that holds a hash and no body; repeating the whole query and write-back cycle creates no second record; replay returns the stored result; the same key with another body is `IDEMPOTENCY_KEY_REUSED`; a second key for the same loan and day is `CALLBACK_STATE_CONFLICT`; two write-backs arriving together record one; the next day is a new reminder; a failed reminder is recorded, not offered or accepted again the same day, and offered the next day; the write-back recheck (returned on an earlier day refused, returned on the reminder day accepted, returned with no return time refused, end date today refused, pending and declined refused, a future date refused, an unknown request refused, a write-back just after midnight for the day it was offered accepted).

Changed on purpose (an existing test that described the behaviour this task replaces; no assertion was weakened to make code pass):

- `tests/automation/http.test.ts`: "overdue query accepts a cursor and the largest page" accepted any well-formed cursor because the query ignored it. The cursor now names a position, so a cursor the server did not issue (`abc-1`) is refused with `400 INVALID_PAYLOAD`; the largest page is still accepted. The empty-page test keeps its assertion and is renamed to say it holds when nothing is overdue.

Timing note: convex-test runs each transaction at max(clock, last commit + 1 ms), so timestamps stored from the clock are asserted within a small window, and the midnight tests use instants whole seconds away from the boundary in the Convex runtime, while the exact 23:59:59.999Z and 00:00:00.000Z instants are tested in the pure rules.

Results:

- **Every check above was written without a shell and has not been run by the author.** The results must come from the verified run on the exact commit. No check is claimed as passed here.

Not run, and deferred:

- **Deferred, manual:** the actual 09:00 UTC schedule and a repeat run of the real workflow (workflow task).
- **Deferred, live:** one real signed round trip of the overdue query and the reminder write-back with a running n8n.
- `npm run validate:workflows` and `npm run test:e2e`: not scripts yet, and not part of this task's checks.

## Follow-ups

- Workflow task: the reminder workflow with the 09:00 UTC schedule. It pages until `nextCursor` is `null` (a short page is not the end), sends each item's `reminderKey` as the write-back `idempotencyKey`, reports `sent`, `failed` or `skipped`, and runs once at a time. Then the manual check of a repeat run.
- Owner: decide whether a failed reminder may be retried within the same UTC day (it would change "one reminder per loan per day").
- Maybe: a reservation lease if two workflow runs can ever overlap.
- Update the overdue row of the table in [security and data minimization](../security-and-data-minimization.md) (outside this task's paths).
