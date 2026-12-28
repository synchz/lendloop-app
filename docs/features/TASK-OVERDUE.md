# TASK-OVERDUE: Overdue selection, UTC day key and idempotent reminder write-back

## Requirement

- REQ-031: overdue loans are reminded about automatically, once per loan per UTC day, by the automation service. Convex decides which loans are overdue from stored data and the server clock; n8n asks for them over a signed endpoint and reports each result back, signed, so that a repeated run does not record a reminder twice.

This task builds the **Convex side** of that: the authoritative overdue selection behind the signed query, the UTC day key and deterministic reminder key, and the check that the signed reminder write-back is recorded once per loan and day. **It covers only part of REQ-031.** The 09:00 UTC schedule and the n8n reminder workflow are separate tasks, and a live run is deferred; the table in [Acceptance criteria](#acceptance-criteria) says exactly what is closed here and what is not.

## Use cases

- At 09:00 UTC the automation service asks `POST /api/automation/v1/overdue/query` for a page of loans to remind about. It gets only loans that are approved, not returned, and past their end date on the server's UTC date, each with the five fields a reminder needs.
- A loan due today is not overdue until 00:00:00.000Z tomorrow. A loan that was returned is never listed, however old its end date.
- The service sends a reminder for each item and reports the outcome to `reminders/writeback`, using the item's key. If the answer is lost, it sends the same command again and gets the same answer with no second record.
- A loan that already has a reminder recorded for today is not offered again today. Tomorrow, if the loan is still out, it is offered again under tomorrow's key.
- A loan the query hands out is reserved for 30 minutes, so a second run that starts meanwhile is not handed the same loan. If the first run never reports back, the loan is offered again once the reservation has ended.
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
| REQ-031-AC2 | The protected endpoint is the signed `overdue/query` route. Behind it, `automation:reserveOverdue` (an internal mutation) returns only approved loans whose end date is before the server's UTC date, with returned, pending, declined, already-reminded-today and currently reserved loans left out, paginated with a stable cursor, and reserves each loan it returns. The server time is read in the HTTP action and passed in. Tested through the signed HTTP route with the test signer and directly. | **Deferred, manual:** the workflow that calls the endpoint (the "It calls" part) is a workflow task and has not been run against a real n8n. |
| REQ-031-AC3 | The key is `reminderKeyFor(requestId, reminderDateUtc)` = `<requestId>:<reminderDateUtc>`, returned on every item and stored by the server on each reminder row. The same loan and day always give the same key; a new day gives a new one. The `overdue:` prefix named in an earlier decision (OQ-008) is not used (Decision 0015): the format stays as built and documented in contract v1, and receipts are scoped by operation, so there is no collision. | That the workflow sends the item's key as the write-back `idempotencyKey` is a workflow task. |
| REQ-031-AC5 | Unchanged transport: the write-back is signed and verified, then applied once with a receipt. Same key and same body replays the stored outcome (200); same key with another body is `409 IDEMPOTENCY_KEY_REUSED`. New here: the stored loan is rechecked at write-back, which is where a loan returned since the query is refused. | A live signed round trip with n8n (**deferred, live**). |
| REQ-031-AC6 | One row per `(requestId, reminderDateUtc)`, which starts as a reservation and becomes the outcome: a second reminder for the same loan and day under another key, once an outcome is recorded, is `409 CALLBACK_STATE_CONFLICT`, and the query leaves out a loan whose row for today holds an outcome or a reservation that has not ended. Two write-backs under different keys sent in one test record one outcome and refuse the other; the test runner runs them one after the other, so this shows the rule (check and write in one mutation), not true concurrency. Tested by running the query and write-back cycle repeatedly. | **Deferred, manual:** the actual 09:00 UTC schedule and a repeat run of the real workflow, which belong to the workflow task. |

## What was implemented

### Rules (`convex/domain/overdue.ts`, pure)

- `reminderDateFor(nowMs)`: the UTC day key of an instant (the server's date for a run). The time is always an argument.
- `isOverdueLoan(loan, today)`: approved and `endDate` before `today`. Unknown status or malformed date is not overdue and does not throw.
- `isValidPageLimit`: a whole number from 1 to 100.
- `encodeOverdueCursor` / `decodeOverdueCursor`: the position part of the cursor is `c1_` plus the id of the last loan the page looked at, written as lower case hex. Anything else decodes to nothing.
- `issueOverdueCursor` / `readOverdueCursor`: the cursor the server issues is the run's reminder date, `_`, then the position part (for example `2026-12-28_c1_6b31...`), always within 1 to 128 characters of `A-Z a-z 0-9 _ -` (the longest id is now 57 characters). Only cursors made this way are read; one with no date, a bad date or a bad position reads as nothing.
- `isValidClockValue`: the server time handed to the selection must be a finite safe integer from 1970 to the last instant of year 9999.
- `reservationExpiry`, `reservationDecision`, `OVERDUE.RESERVATION_MS` (30 minutes): what a page does with a loan given its row for the reminder date. No row: reserve. A reservation that has not ended (it is over at its expiry instant, not one millisecond before): skip. A reservation that is over with no outcome: renew on the same row. A recorded outcome (`sent`, `failed`, `skipped`): skip.
- `safeReminderToolName`: removes control, line separator, lone surrogate and bidirectional characters (the same set a listing name and an event refuse), normalizes to NFC, cuts to 80 code points, and falls back to `Tool` so a loan is never dropped for its name.
- `buildOverdueItem`: copies exactly `reminderKey`, `requestId`, `toolName`, `endDate`, `recipientUserId` and nothing else. `recipientUserId` is the borrower's user id, the same reference an event uses as its recipient.

### The selection (`convex/automation.ts`, internal mutation)

`automation:reserveOverdue` fills the page and reserves what it returns, in one transaction. It is an internal mutation, not a query, because it writes. It receives the server time as an argument (`nowMs`, checked with `isValidClockValue`) and never reads a clock itself. It derives the reminder date from that time, reads approved loans with an end date before it through the index `by_status_endDate` (`status`, `endDate`, creation time), and for each overdue loan looks up its row in `overdueReminders` for the date and applies `reservationDecision`: no row inserts a row with outcome `reserved` and `reservedUntil` = time + 30 minutes; a reservation that has ended moves that expiry on the same row; a reservation that has not ended or a recorded outcome skips the loan. Items are built through `buildOverdueItem`. Only the loans on the returned page are reserved, not the rest of what was scanned, and a refused call reserves nothing. Order is end date, then creation order, which does not change while nothing changes. The cursor's position is read from the stored request, so a loan returned or reminded between pages does not break it. One page reads at most 200 loans (`OVERDUE.SCAN_MAX`), so a page can hold fewer items than `limit` and still have a cursor; the caller continues until the cursor is `null`. A bad limit, a cursor that was not issued, a cursor issued for another UTC date, or one that names no borrow request or a request that is gone returns `INVALID_PAYLOAD` as a value; a clock value that is not a time returns `INTERNAL_ERROR`. The one query function in the module was replaced by this mutation. The response shape is unchanged.

### The route (`convex/http.ts`)

After the signature check and the body check, the route reads the server time (`Date.now()`, once) and calls the internal mutation with the page size, the cursor and that time. n8n supplies no time. The refusal is answered through the existing stable-code helper. The result type of the internal function is `{ ok: true, page } | { ok: false, code }`.

### Reservation and the clock (Decision 0015)

The first version of this task built no reservation; review asked for one (REV-001, SEC-002) and the coordinator decided to build it inside the existing signed query, with no contract shape change (Decision 0015, section 1). The reservation lives on the reminder row itself: `overdueReminders.outcome` may now be `reserved` and the row has an optional `reservedUntil`. There is no second table, so there is still one row per loan and day.

- **Write-back.** The signed reminder write-back rechecks the stored loan as before. If a row exists for the loan and day and it is `reserved`, the write-back updates that row to the reported outcome and clears `reservedUntil` (it does not refuse with `CALLBACK_STATE_CONFLICT`). With no row it records as before. If the row already holds an outcome, the same key replays the stored result from its receipt and a different key is `CALLBACK_STATE_CONFLICT`.
- **A reserved row is not a delivered reminder.** The write-back's validator still accepts `sent`, `failed` and `skipped` only; `reserved` is written by the selection alone. No admin view reads this table.
- **Clock (Decision 0015, section 2).** No Convex query reads the clock, because a query result may be cached and a later day could be answered with an earlier day's page. The HTTP action reads the time and passes it down. The cursor carries the run's reminder date, so one run keeps one date across its pages, and a cursor from another UTC date is refused with `INVALID_PAYLOAD`. A run that carries on past midnight UTC starts again from the top.
- **What it does not do.** It does not make sending exactly once. A run that sends a reminder and never reports back is offered the loan again once the reservation has ended, so that reminder can be sent twice in that case. That is the trade for not losing the day's reminder when a run crashes after it fetched.

### Failed reminder (decision: not retried the same day)

A `failed` reminder is recorded and counts as that loan's reminder for the UTC day: the loan is not offered again the same day and a second write-back is `CALLBACK_STATE_CONFLICT`. It is offered again the next day while it is still out. This changes no write-back rule and satisfies AC6 with the smallest change. A same-day retry would let a new key supersede a failed row; it is not built and is an owner decision, because it changes "one reminder per loan per day".

### Contract and wiring

[Automation contract](../automation-contract.md) gains the Overdue query section and updated notes. `vitest.config.mts` and `test:convex` include `tests/overdue`; `tests/integration/overdue` is already covered by the integration glob. No dependency or index changed. The schema and validators changed once, for the reservation: `overdueReminders` gains an optional `reservedUntil`, and its stored outcome (`storedReminderOutcomeValidator`) also allows `reserved`; the outcome n8n may report (`reminderOutcomeValidator`) is unchanged.

## Out of scope and known limits

- **No n8n workflow and no 09:00 UTC schedule.** Nothing was sent to or received from n8n, and no live run was made. `convex/crons.ts` is unchanged.
- **The reservation is not exactly-once sending.** It stops two overlapping runs from being handed the same loan for 30 minutes. A run that sends and then fails to write back is offered the loan again after the reservation has ended. A run that takes longer than 30 minutes can see its loans offered to a second run. The workflow task should report each result promptly and keep one run to well under 30 minutes.
- **A run that crosses midnight UTC cannot continue its cursor.** The cursor carries the reminder date, so a page asked for after midnight with yesterday's cursor is refused (`INVALID_PAYLOAD`); the run starts again from the top under the new date.
- **No same-day retry of a failed reminder** (see above).
- **A short page is not the end.** A page can hold fewer items than `limit`, even none, with a cursor. After a run of loans that were all reminded today, the last page of an exact multiple of 200 loans may be empty.
- **A loan that becomes overdue after the cursor passed its place** is offered on the next run, not on the walk in progress.
- **The write-back's `idempotencyKey` is not forced to equal the item's `reminderKey`.** The row always stores the server-derived key and the one-row-per-day rule holds under any key, but the workflow should send the item's key so that a retry is a replay.
- **A write-back may name an earlier day than today** if the loan was overdue then (unchanged behaviour), which is what lets a write-back that crosses midnight be recorded for the day it was offered.
- A loan whose id cannot be used in a key is skipped (never the case for a Convex id).
- **Documents not updated here because they are outside this task's paths:** the table row "Inbound overdue query answer" in [security and data minimization](../security-and-data-minimization.md) still says `items` is empty in this version; the item fields are in the [automation contract](../automation-contract.md#items). It should be added to the quality task's carry-forward list and must be fixed before release. The README's wording on write-backs is unchanged and still correct.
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
- `tests/overdue/overdue-query.test.ts` (Convex test runtime, fixed clock 2026-12-28 12:00:00Z): only approved loans with an end date before today are returned, oldest first; end date equal to today excluded; returned, pending and declined excluded; a loan returned after listing drops out; already processed today (sent, failed or skipped) excluded while a reminder from an earlier day does not exclude; the next UTC day offers the loan again; the midnight boundary and a year end; the item's exact fields and no lender, tool, contact or document data; the deterministic key; the name snapshot and its sanitizing; pagination across pages with a limit below the set (pages, cursors, same end dates, a page that ends exactly at the last loan, a changed page size, a cursor loan returned or reminded between pages, a loan added with the same end date); the scan bound; refusals (words, hex, wrong version, a position with no date, an impossible date, another table's id, a deleted request, bad limits, an unknown argument, and a refused call reserves nothing); the selection writes only reservation rows. Added in the review fix, all calling the mutation with a passed time: two overlapping queries do not return the same loan while the reservation is valid, and two overlapping runs paging through everything split the loans with none twice; after the reservation expires the loan is returned again on the same row; the expiry boundary (1 ms before the expiry the loan is held, exactly at the expiry it is returned again); a reservation with no expiry counts as over; a recorded sent, failed or skipped outcome excludes the loan for the day whatever the time; a reservation of another day or loan does not hold this one; nothing is reserved for a loan that is not returned; the passed time decides the reminder date (different passed times on different UTC days give different `reminderDateUtc`, with the machine clock unchanged) and the reservation expiry; clock values that are not a time are refused and reserve nothing; the cursor carries the date and a cursor from the previous UTC day is refused and reserves nothing.
- `tests/overdue/overdue-source.test.ts`: the domain module is pure; the selection is an internal mutation, bounded, uses the status and end date index and never reads the clock; it takes no date, time or status from the caller; it reserves before it adds a loan to the page; a cursor for another date is refused before anything is read; the write-back rechecks, keeps its uniqueness, and turns a reservation into the outcome on the same row; the reservation is in the reminder row, with no extra table; `reserved` is allowed in the stored outcome and not in what n8n may report; no admin view reads the table; the route reads the clock once, after the body check, and passes it on; the wiring runs the new tests.
- `tests/domain/overdue-edge.test.ts` (pure rules, no clock or database): the UTC day key at the midnight, year and leap-day edges; `isOverdueLoan` for every status and malformed date; page limits; the position cursor round trip and refusals; the issued cursor (exactly 128 characters with the longest id, year-end dates, an older cursor with no date, leap and non-leap 29 February); the valid clock range; the reservation expiry and the renew or skip rule at its edges; tool name sanitizing; the item's five fields.
- `tests/integration/overdue/overdue-negative.test.ts` (signed HTTP, fixed clock): the selection at the UTC day boundary over HTTP; page size limits (zero, 101, negative, wrong types, fractional or huge numbers sent as raw signed text); malformed cursors of every kind (including cursors with no date or a bad date) refused with one stable code and no loan data; paging while loans change; tool name cleaning over HTTP; a refused query writes nothing and a page writes only reservation rows; the write-back refused for every signature, header, media type, extra field and malformed body defect, writing nothing; the write-back recheck at the day and return-time edges; one reminder per loan and day (a failed first outcome, the same key with another outcome, a re-signed retry, a skipped outcome, the server-derived key, two loans on one day, a loan returned after it was offered).
- `tests/integration/overdue/overdue-http.test.ts` (signed HTTP through `t.fetch` with the test signer): the contract page and its exact fields and headers; no personal or lender data; paging over HTTP; invalid cursors refused with `400 INVALID_PAYLOAD` and no data; no date, status or owner accepted from n8n; the midnight boundary through the server clock; refusal of a request with no signature headers, another secret, a flipped signature, a signature for another route, a stale or future timestamp, a wrong media type, an event id that differs from the header, and no secret configured (503), each with a stable code and no loan data; the write-back recorded once under the item's key, with a receipt that holds a hash and no body; repeating the whole query and write-back cycle creates no second record; replay returns the stored result; the same key with another body is `IDEMPOTENCY_KEY_REUSED`; a second key for the same loan and day is `CALLBACK_STATE_CONFLICT`; two write-backs sent in one test under different keys record one outcome and refuse the other (the test runner runs them one after the other, so this shows the rule and not true concurrency); the next day is a new reminder; a failed reminder is recorded, not offered or accepted again the same day, and offered the next day; the write-back recheck (returned on an earlier day refused, returned on the reminder day accepted, returned with no return time refused, end date today refused, pending and declined refused, a future date refused, an unknown request refused, a write-back just after midnight for the day it was offered accepted). Added in the review fix: two overlapping runs over HTTP are not handed the same loan; the answer has the same shape as before; the loan is offered again after the reservation expires, on the same row; a write-back after the reservation records the outcome on the same row and clears the expiry, also when it arrives after the expiry; each recorded outcome keeps the loan out for the rest of the day; a write-back for a loan that was never offered still records; the reminder date follows the server time across days; a cursor from the previous UTC day is refused with `400 INVALID_PAYLOAD` and reserves nothing; the cursor names the run's date.

Changed on purpose (existing tests that described the behaviour this task replaces; no assertion was weakened to make code pass):

- `tests/overdue/overdue-source.test.ts`: the test "does not add a reservation table" asserted that no reservation exists. Decision 0015 replaces that design, so it now asserts that the reservation lives in the reminder row (no extra table, `reserved` only in the stored outcome). The test that said the query reads the clock once now says the selection never reads it and the route reads it once.
- `tests/overdue/overdue-query.test.ts`, `tests/integration/overdue/overdue-http.test.ts` and `overdue-negative.test.ts`: tests that asked the same question twice and expected the same loans, or that expected no row after a query, now move the time past the reservation or expect the reservation row. Cursor tests build cursors with the date.
- `tests/automation/automation-source.test.ts`, `tests/dispatch/dispatch-source.test.ts` and `tests/unit/automation-source-boundary.test.ts`: the list of registered functions and function references now names `reserveOverdue` (an internal mutation) where it named `overdueQuery` (an internal query).
- `tests/automation/http.test.ts`: "overdue query accepts a cursor and the largest page" accepted any well-formed cursor because the query ignored it. The cursor now names a position, so a cursor the server did not issue (`abc-1`) is refused with `400 INVALID_PAYLOAD`; the largest page is still accepted. The empty-page test keeps its assertion and is renamed to say it holds when nothing is overdue.

Timing note: convex-test runs each transaction at max(clock, last commit + 1 ms), so timestamps stored from the clock are asserted within a small window, and the midnight tests use instants whole seconds away from the boundary in the Convex runtime, while the exact 23:59:59.999Z and 00:00:00.000Z instants are tested in the pure rules.

Results:

- On the reviewed head `0c7aa48` (before the reservation fix), the verifier ran lint, typecheck, unit, Convex tests, integration and build, and all six passed. The counts reported were 2881 Convex tests, 419 integration tests and 3806 unit tests.
- The review fix described here (reservation, clock placement, cursor date, new tests) was written without a shell and has not been run by its author. The coordinator reruns the checks on the fix commit; until that run is recorded, none of them is claimed as passed for the fix.

Not run, and deferred:

- **Deferred, manual (workflow part, DEF-020):** the actual 09:00 UTC schedule, the n8n workflow that calls the signed query and pages through every page, sending, and a repeat run on the same UTC day. The workflow part is deferred to the workflow task and is not built here.
- **Deferred, live:** one real signed round trip of the overdue query and the reminder write-back with a running n8n.
- `npm run validate:workflows` and `npm run test:e2e`: not scripts yet, and not part of this task's checks.

## Follow-ups

- Workflow task: the reminder workflow with the 09:00 UTC schedule. It pages until `nextCursor` is `null` (a short page is not the end), sends each item's `reminderKey` as the write-back `idempotencyKey`, reports `sent`, `failed` or `skipped`, and runs once at a time. Then the manual check of a repeat run.
- Owner: decide whether a failed reminder may be retried within the same UTC day (it would change "one reminder per loan per day").
- Update the overdue row of the table in [security and data minimization](../security-and-data-minimization.md) (outside this task's paths).
