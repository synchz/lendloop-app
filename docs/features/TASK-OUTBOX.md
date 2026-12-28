# TASK-OUTBOX: Notification event contract and outbox insertion

## Requirement

REQ-030 covers notifications for borrow request activity. This task is the foundation only: it defines the event contract and the helper that records an event durably. REQ-030 is not complete after this task; delivery and the borrow request mutations that use the helper come later.

## Use cases

- When a borrower asks to borrow a tool, the owner is the one to be told. When the owner approves or declines, the borrower is the one to be told. When a loan is returned, the owner is told.
- A request transition and its event are saved together, so a transition is never saved without its event, and an event is never saved for a transition that failed.
- If the same transition is recorded twice, for example by a retry, only one event exists.
- An event carries no contact details, so the data kept for notifications is as small as possible.

## Acceptance criteria

- REQ-030-AC1: Convex creates a durable event/outbox record for each relevant transition.

Only the foundation of REQ-030-AC1 is in place: the contract, the stored shape and the insertion helper are done and tested. No borrow mutation existed when this note was written, so no real transition recorded an event until the borrow request task called the helper. That task has since done so: `requests:create`, `approve`, `decline` and `loans:markReturned` each write their event in the same mutation as the state change (see [TASK-BORROW](TASK-BORROW.md)).

## What was implemented

- `convex/domain/events.ts` (pure, no framework imports): the four event types, the recipient mapping, the dedupe key and event id, and `buildEventPayload` and `validateEventPayload` for the strict payload.
  - Event types: `borrow_request.created`, `borrow_request.approved`, `borrow_request.declined`, `borrow_request.returned`. There is no listing removal event.
  - Recipients: created goes to the lender (the tool owner), approved and declined go to the borrower, and returned goes to the lender. A recipient is a user id plus a role, never contact data. The returned choice is explained in the contract document.
  - Keys: the dedupe key is `<eventType>:<requestId>`, the idempotency key in the payload is the same string, and the event id is derived from the dedupe key (`evt_` plus the key with `.` and `:` as `_`). The event id is derived, not generated, so it is the same on every attempt.
  - Payload: `schemaVersion` 1, `eventId`, `eventType`, `occurredAt` (integer milliseconds), `request` (`id`, `toolName`, `category`, `startDate`, `endDate`, `status`), `recipient` (`userId`, `role`) and `idempotencyKey`. Extra keys at any level, wrong types, fractional times, and values that do not agree with the event type are refused. The `toolName` limit (1 to 80) is counted in Unicode code points, so 80 emoji are accepted and 81 are refused.
- `convex/lib/validators.ts`: `outboxEventTypeValidator`, `recipientRoleValidator` and `outboxPayloadValidator`, a strict `v.object` with no `v.any()`. A test keeps the literals identical to the domain lists.
- `convex/schema.ts`: `notificationOutbox` gains an optional `payload` field of that strict shape. It is optional so rows written before this task stay valid. No index was added or changed.
- `convex/lib/outbox.ts`: `enqueueOutboxEvent(ctx, { eventType, request, now })`. It builds and checks the payload from the stored borrow request, looks up `by_dedupeKey`, and inserts a `pending` row with `attemptCount` 0 and `nextAttemptAt` equal to `now` when the key is new. If the key exists it writes nothing and returns the existing row. It makes no network call, schedules nothing and reads no clock: the caller passes `now`, so a mutation uses one clock reading. Invalid input throws `VALIDATION_ERROR`, which rolls back the calling mutation.
- `docs/automation-contract.md`: the contract, recipient mapping, keys, payload and stored row.
- Test wiring: `vitest.config.mts` and the `test:convex` script include `tests/outbox`. The existing outbox schema test in `tests/domain/schema.test.ts` was updated because it stated that the table had no payload field; it now checks the optional strict payload and still rejects payloads outside the contract.

## Out of scope and known limits

- Borrow request mutations (create, approve, decline, return) are a separate task and are the callers of the helper.
- The dispatcher, leases, retries, signed HTTP endpoints, signature checks, crons and n8n workflows were later tasks, and nothing delivered an event in this task. They exist now (see [TASK-DISPATCH](TASK-DISPATCH.md) and [TASK-WORKFLOWS](TASK-WORKFLOWS.md)); delivery is to a mock notification, and nothing is sent to a person.
- Overdue reminders are not events in this contract version.
- A lender who records a return themselves is still the recipient of the returned event, because the recipient is fixed by event type.
- Convex cannot require an integer in a plain number field. The helper enforces it before writing, but a row inserted by other code would only be checked as a number.
- `eventType` on the table stays a plain string, as before, so the stored shape of older rows is unchanged. The helper only writes the four known types.
- Atomicity relies on Convex running a mutation as one transaction. It is tested with a stand-in mutation that fails after enqueueing.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run build`

Results are recorded by the checks run on the commit. Tests added:

- `tests/domain/events.test.ts`: the four event types and no listing event; recipient mapping per event type, with only a user id and a role; the expected request status per event; stable, distinct dedupe keys and event ids and refusal of unsafe request ids; payload building for every event type with exactly the allowed keys at each level and no owner, borrower or contact data; refusal of fractional, negative, `NaN` and text times, unknown categories, impossible dates, an end before the start, an empty or over-long tool name and a status that does not match the event; strict validation that rejects extra keys such as `email` and `ownerId` at the top level, in `request` and in `recipient`, missing keys, mismatched keys, roles and statuses, and non-object values.
- `tests/outbox/outbox.test.ts` (Convex test runtime, fixed time, synthetic users): a pending row with the expected keys, payload, `attemptCount` 0 and `nextAttemptAt` for each event type, and no lease or error fields; the row is due at once by `by_status_nextAttemptAt`; a second enqueue of the same key inserts nothing, leaves the first row unchanged, and does not reset a sent row; different event types and different requests each get their own row; invalid input and a request whose status does not match the event write nothing; storage rejects a payload with extra keys, a missing request, a wrong version, role or timestamp, and still accepts rows without a payload; with a stand-in lifecycle mutation, the status change and the event commit together, and both roll back when the mutation fails after enqueueing.
- `tests/outbox/outbox-contract.test.ts`: validators equal the domain lists, the payload validator is a strict object with exactly the allowed keys and no contact or id fields, the table only gains an optional `payload`, and the helper source has no network call, scheduling, clock, randomness or environment access and writes only to the outbox.
- Three boundary test files: `tests/domain/events-boundary.test.ts` (edges of the event contract and payload limits), `tests/outbox/outbox-boundary.test.ts` (edges of the enqueue helper in the Convex runtime) and `tests/unit/outbox-source-boundary.test.ts` (what the helper source may and may not do).
- `tests/domain/purity.test.ts` now also expects `events.ts` and so checks that it imports only sibling modules and uses no clock, environment or randomness.

Manual evidence still to be recorded when this note was written: contract review of `docs/automation-contract.md` for REQ-030-AC1 before the dispatcher task starts. The contract has been reviewed and extended by later tasks (TASK-CONTRACT, TASK-DISPATCH); owner approval of contract version 1 remains open.

## Follow-ups

- Borrow request task: call `enqueueOutboxEvent` in each lifecycle mutation, after the state change, with the stored request and the mutation's clock reading.
- Dispatcher task: signed endpoints to lease, deliver and acknowledge pending rows, using the keys and the payload defined here.
- n8n workflows that send the notifications, never storing contact details in the outbox. Done as a mock (TASK-WORKFLOWS): there is no signed contact lookup endpoint, so no real channel exists. A real channel would need one, returning only the destination needed.
- Decide whether a lender who records a return themselves should still get the returned event.
