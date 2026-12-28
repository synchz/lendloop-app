# Automation contract, version 1

This document defines the events that LendLoop records when a borrow request changes state, who each event is for, and the keys that keep each event unique. It covers the Convex side only: how an event is recorded. Delivery (the dispatcher, the signed endpoints and the n8n workflows) is defined by later tasks and is not part of this contract version.

The code lives in `convex/domain/events.ts` (pure rules), `convex/lib/outbox.ts` (insertion) and `convex/lib/validators.ts` (stored shape). The table is `notificationOutbox` in `convex/schema.ts`.

## Principles

- An event is written in the same Convex mutation as the state change that causes it. Both are committed together or neither is.
- A mutation never calls n8n, `fetch` or any other service, and never schedules delivery. Recording the event is the only thing it does.
- Everything in an event is derived by the server from stored data. Nothing in it comes from the client or from n8n.
- The same transition produces at most one event.
- An event refers to people by user reference and role. It never holds contact data.

## Event types

Four types exist. Each is recorded after the transition has been made, so the request status in the payload is the status the request now has.

| Event type | Recorded when | Request status in the payload | Recipient role | Recipient user |
| --- | --- | --- | --- | --- |
| `borrow_request.created` | a borrower asks to borrow a tool | `pending` | `lender` | the tool owner |
| `borrow_request.approved` | the owner approves a pending request | `approved` | `borrower` | the borrower |
| `borrow_request.declined` | the owner declines a pending request | `declined` | `borrower` | the borrower |
| `borrow_request.returned` | an approved loan is marked returned | `returned` | `lender` | the tool owner |

Choices stated here:

- **Returned notifies the lender.** The state machine lets either the owner or the borrower mark a loan returned, and no domain document names a different recipient. The event therefore goes to the lender, the person waiting for the tool to come back. The recipient is fixed by event type. The helper does not know who made the call, so a lender who records the return themselves is still the recipient. A later task may suppress that case; it would not change this contract.
- **No listing removal event.** Removing a listing is not a borrow request transition and no notification is defined for it, so no event type exists for it.
- **No overdue event here.** Overdue reminders are defined by their own task.

## Recipient

```
recipient: { userId: string, role: "lender" | "borrower" }
```

`userId` is the Convex id of a row in `users`, taken from the stored request (`ownerId` for the lender, `borrowerId` for the borrower). The role is derived from the event type and must match the table above. There is no email address, name or any other contact field. The delivery side looks contact details up through a signed endpoint when it needs them.

## Keys

| Key | Value | Purpose |
| --- | --- | --- |
| `dedupeKey` | `<eventType>:<requestId>`, for example `borrow_request.created:<requestId>` | One event per transition. Looked up with the `by_dedupeKey` index before inserting. |
| `idempotencyKey` | the same string as `dedupeKey` | Carried in the payload so that every retry of delivery reuses it. |
| `eventId` | `evt_` followed by the dedupe key with `.` and `:` written as `_`, for example `evt_borrow_request_created_<requestId>` | Stable identifier of the event. Consumers treat it as opaque: they compare it and never parse it. |

Choice for `eventId`: it is derived from the dedupe key, not generated and stored. A derived id is the same on every attempt, needs no randomness inside a mutation, and can be checked against the payload. Because the event types are a fixed list, two different transitions can never share an id.

A request id used in a key, and a recipient user id, must be 1 to 128 printable ASCII characters with no spaces, no `:` and no `.`. Anything else is refused. The dot is refused because the event id writes both `.` and `:` as `_`, so `a.b` and `a_b` would otherwise share an event id. Convex ids are alphanumeric, so real ids are unaffected.

A request is created once and then follows either `pending` to `approved` to `returned` or `pending` to `declined`, so each event type happens at most once per request. A repeated attempt to record the same event does nothing.

## Payload

The payload is an allowlist. Any key that is not listed, at any level, is refused and never silently dropped.

```
{
  schemaVersion: 1,
  eventId: string,
  eventType: "borrow_request.created" | "borrow_request.approved"
           | "borrow_request.declined" | "borrow_request.returned",
  occurredAt: integer,              // Unix time in milliseconds
  request: {
    id: string,                     // borrow request id
    toolName: string,               // snapshot taken when the request was made
    category: string,               // snapshot, one of the tool categories
    startDate: string,              // YYYY-MM-DD, UTC, inclusive
    endDate: string,                // YYYY-MM-DD, UTC, inclusive
    status: "pending" | "approved" | "declined" | "returned"
  },
  recipient: { userId: string, role: "lender" | "borrower" },
  idempotencyKey: string
}
```

Rules enforced when the payload is built, in `validateEventPayload`:

- `schemaVersion` is the number `1`.
- `occurredAt` is a non-negative safe integer. Fractions, text, `NaN` and infinity are refused.
- `toolName` is 1 to 80 characters, counted in Unicode code points (so 80 emoji are accepted and 81 are refused), `category` is a known category, both dates are real calendar dates and `endDate` is on or after `startDate`.
- `request.status` and `recipient.role` must agree with `eventType`, and `eventId` and `idempotencyKey` must equal the derived keys.
- No owner id, borrower id, email address, phone number, description, condition or other field is present. The owner and borrower ids are used only to pick the recipient and are not copied into the payload.

`toolName`, `category` and the dates come from the snapshot stored on the borrow request, so a later edit or removal of the listing does not change a recorded event.

Convex has no integer validator for a plain number, so the stored shape uses `v.number()` for `occurredAt` and the helper enforces that it is an integer before anything is written.

## Stored row

`notificationOutbox` holds one row per event.

| Field | Value when the helper inserts it |
| --- | --- |
| `eventId`, `eventType`, `dedupeKey` | as above |
| `entityId` | the borrow request id |
| `payload` | the payload above |
| `status` | `pending` |
| `attemptCount` | `0` |
| `nextAttemptAt` | the time of the transition, so the row is due at once |
| `createdAt`, `updatedAt` | the time of the transition |
| `lastErrorCode`, `providerRef`, `leaseOwner`, `leaseToken`, `leaseExpiresAt` | not set; later tasks fill them in during delivery |

`payload` is optional in the schema so that rows written before it existed stay valid. Every row the helper writes has one. The stored `payload` is a strict `v.object`, so Convex itself refuses an extra key such as `email` or `ownerId`.

## Insertion helper

`enqueueOutboxEvent(ctx, { eventType, requestId, now })` in `convex/lib/outbox.ts`:

- It is called by a lifecycle mutation, after it has updated the request, with the id of the borrow request and one clock reading `now`. It takes an id and never a request document.
- It loads the stored request itself with `ctx.db.get`. Inside a mutation that read sees the mutation's own earlier update in the same transaction, so the status in the event is the status the request has just been given. A missing row, or an id that does not belong to the borrow requests table, is refused.
- The event is built only from that stored row (snapshot, dates, status, owner and borrower). Anything else the caller holds in memory, or passes as extra input, is ignored, so it cannot reach the event.
- It builds and checks the payload, looks up `by_dedupeKey`, and inserts a `pending` row only when that key is not yet present. It returns `{ inserted, outboxId, eventId, dedupeKey }`. When the key already exists, nothing is written and the existing row is returned, whatever its delivery status.
- If the input is not valid (unknown event type, a missing row, a stored status that does not match the event, a bad time or a stored snapshot that breaks the payload rules) it throws the stable code `VALIDATION_ERROR`, which rolls back the whole mutation.
- It performs no network call, no scheduling and no delivery, and it reads no environment variable, clock or randomness.
- Two mutations that try to record the same key at the same moment conflict on the index read, and Convex retries one of them, which then finds the existing row.

## Callers

The helper is called by `requests:create` (`borrow_request.created`), `requests:approve` (`borrow_request.approved`), `requests:decline` (`borrow_request.declined`) and `loans:markReturned` (`borrow_request.returned`), each in the same mutation as the state change. A repeated return by a party changes nothing and writes no second event. See [TASK-BORROW](features/TASK-BORROW.md).

## Not in this version

- The dispatcher, leases and retries, the signed HTTP endpoints and their signature headers, and the n8n workflows.
- Overdue reminder events and the cron that creates them.
- Any user-facing notification text.
