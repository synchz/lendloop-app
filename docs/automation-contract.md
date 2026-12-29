# Automation contract, version 1

This document defines two things that belong to one contract:

1. The **events** LendLoop records when a borrow request changes state, who each event is for, and the keys that keep each event unique (sections up to [Callers](#callers)).
2. The **signed HTTP transport** between Convex and the automation service (n8n): headers, canonical JSON, signing, the four inbound endpoints, and the receipt and conflict rules that make retries safe (sections from [Signed transport](#signed-transport-version-1)).

The event code lives in `convex/domain/events.ts` (pure rules), `convex/lib/outbox.ts` (insertion) and `convex/lib/validators.ts` (stored shape). The table is `notificationOutbox` in `convex/schema.ts`. The transport code lives in `convex/domain/canonicalJson.ts`, `convex/domain/automationContract.ts`, `convex/lib/signatures.ts`, `convex/http.ts` and `convex/automation.ts`. The delivery side (the dispatcher that claims outbox rows and posts them to n8n, the retry policy and the effect of the signed callback) is described in [Delivery](#delivery); its rules are in `convex/domain/dispatch.ts`, its functions in `convex/automation.ts` and its schedule in `convex/crons.ts`. The n8n workflows are exported in `n8n/workflows/` and described in [n8n/README.md](../n8n/README.md); see [What each task adds](#what-each-task-adds) and [What n8n answers](#what-n8n-answers).

## Principles

- An event is written in the same Convex mutation as the state change that causes it. Both are committed together or neither is.
- A lifecycle mutation (one that changes a borrow request) never calls n8n, `fetch` or any other service, and never schedules delivery. Recording the event is the only thing it does. Delivery is done by the separate internal functions described in [Delivery](#delivery).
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
- **No overdue event here.** Overdue reminders are not outbox events. They are fetched with the signed [Overdue query](#overdue-query) and reported with the reminder write-back.

## Recipient

```
recipient: { userId: string, role: "lender" | "borrower" }
```

`userId` is the Convex id of a row in `users`, taken from the stored request (`ownerId` for the lender, `borrowerId` for the borrower). The role is derived from the event type and must match the table above. There is no email address, name or any other contact field. No signed contact lookup endpoint exists: delivery is a mock that records the recipient role, event type and event id only, and nothing is sent to a person. A real channel would need such a lookup, returning only the one destination needed; it is not built.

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
| `lastErrorCode`, `providerRef`, `leaseOwner`, `leaseToken`, `leaseExpiresAt` | not set; the dispatcher and the callback fill them in during delivery (see [Delivery](#delivery)) |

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

## Signed transport, version 1

Every request between Convex and the automation service, in either direction, is signed with one shared secret and checked before anything else happens. The secret is the environment variable `LENDLOOP_WEBHOOK_SECRET` (name only in `.env.example`): in the Convex deployment environment on this side and in the n8n credential store on the other. It is never in code, fixtures, logs or workflow JSON. With it unset or blank, every inbound request is refused with `AUTOMATION_NOT_CONFIGURED` (503) and no signature is ever accepted.

Only the Web Crypto API (`crypto.subtle`) is used, so the same code runs in the Convex runtime and in Node 24. The n8n workflows run the same canonical JSON and HMAC in a Code node. Their tests pass the same golden vectors in Node (see [What each task adds](#what-each-task-adds)); that the n8n runtime itself produces the same bytes is a manual check recorded with the n8n version.

### Headers

| Header | Value |
| --- | --- |
| `Content-Type` | `application/json`, optionally with the single parameter `charset=utf-8`. Any other media type is `UNSUPPORTED_MEDIA_TYPE` (415). |
| `X-LendLoop-Timestamp` | Unix time in whole seconds, base 10: `0` or digits with no leading zero, at most 12 digits. No sign, no decimal point, no spaces. |
| `X-LendLoop-Event-Id` | The stable, opaque event or command id: 1 to 128 printable ASCII characters, no spaces, no `:` and no `.`. It must equal the `eventId` in the body. |
| `X-LendLoop-Signature` | `v1=` followed by 64 lower case hex characters. Another version prefix, such as `v2=`, is `UNSUPPORTED_VERSION`. |

### What is signed

```
v1\n<TIMESTAMP>\n<EVENT_ID>\n<UPPER CASE METHOD>\n<EXACT PATH>\n<CANONICAL JSON BODY>
```

`\n` is a single line feed. The signature is `HMAC-SHA-256(secret, message)` over the UTF-8 bytes, written as lower case hex. The path is the route's own constant (for example `/api/automation/v1/failures`), never taken from the request, so a signature cannot be replayed against another endpoint. The comparison of the signature is constant time.

### Canonical JSON, version 1

The body is the canonical JSON text, sent byte for byte. The receiver refuses a body that is not already canonical, so the signed bytes are the delivered bytes and a parser difference (duplicate keys, number spelling, escapes) cannot change what was signed.

- UTF-8, no byte order mark, no insignificant whitespace.
- Object keys sorted by Unicode **code point** (not UTF-16 unit) at every level. Arrays keep their order.
- Strings and keys must be well formed Unicode (a lone surrogate is refused) and are normalized to **NFC**. Two keys equal after normalization are refused.
- String escaping is that of RFC 8785: `"` and `\` and the characters below U+0020 are escaped (`\b \f \n \r \t`, the rest as lower case `\u00xx`); everything else, including `/`, DEL, U+2028 and non-ASCII text, is written as it is.
- `true`, `false` and `null` are the JSON literals.
- Numbers are **safe integers** only, from -(2^53 - 1) to 2^53 - 1, written in base 10 with no plus sign, no leading zero (except `0`), no decimal point and no exponent. Fractions, `NaN`, the infinities and negative zero are refused.
- `undefined`, functions, symbols, bigints and anything that is not a plain object or array (class instances, `Date`, `Map`) are refused, as is nesting deeper than 32 levels.

The shared golden vectors are in [`tests/integration/contracts/golden-vectors.json`](../tests/integration/contracts/golden-vectors.json). They cover nested key ordering, code point ordering, NFC (values and keys), escaping, integer boundaries, invalid fractions, negative zero, lone surrogates, text that is not its own canonical form, the signed message text, and published SHA-256 and HMAC-SHA-256 test vectors. The TypeScript tests run them in Node (`tests/integration/contracts`) and in the Convex-like edge runtime (`tests/automation`); the n8n workflow tests must pass the same file. No signing key is stored in it: tests draw a fresh random key for each run.

### Checks, in order

A request is refused at the first check that fails, before any side effect, with a stable code:

| Order | Check | Code (HTTP) |
| --- | --- | --- |
| 1 | secret configured: set, not blank and at least 32 bytes in UTF-8 (a shorter secret counts as not configured, and nothing is signed with it) | `AUTOMATION_NOT_CONFIGURED` (503) |
| 2 | media type | `UNSUPPORTED_MEDIA_TYPE` (415) |
| 3 | body at most 16384 bytes | `PAYLOAD_TOO_LARGE` (413) |
| 4 | header formats and signature version | `INVALID_HEADERS` or `UNSUPPORTED_VERSION` (400) |
| 5 | body is valid UTF-8 | `INVALID_PAYLOAD` (400) |
| 6 | timestamp within plus or minus 300 seconds of the server clock (whole seconds) | `STALE_TIMESTAMP` (401) |
| 7 | HMAC signature | `INVALID_SIGNATURE` (401) |
| 8 | body is canonical JSON and a plain object | `INVALID_PAYLOAD` (400) |
| 9 | body `eventId` equals the header | `EVENT_ID_MISMATCH` (400) |
| 10 | body matches the endpoint's strict schema (unknown keys refused) | `INVALID_PAYLOAD` or `UNSUPPORTED_VERSION` (400) |

The signature is checked before the body is parsed, so an unsigned request learns nothing about the schema.

### Endpoints

Exactly four inbound routes, all `POST`. No `GET` route carries a signed body and there is no generic or unauthenticated webhook. Any other method or path is not routed (404).

| Path | Purpose |
| --- | --- |
| `POST /api/automation/v1/overdue/query` | n8n asks for the loans to remind about. |
| `POST /api/automation/v1/reminders/writeback` | n8n reports the outcome of one reminder. |
| `POST /api/automation/v1/events/writeback` | n8n reports the delivery outcome of one outbox event. |
| `POST /api/automation/v1/failures` | n8n's error workflow reports a failure. |

The outbound request, Convex to n8n, is `POST /webhook/lendloop/v1/events` on the address in `N8N_WEBHOOK_URL`, signed the same way with `signAutomationRequest` (`convex/lib/signatures.ts`). Its body is the event payload above. How it is sent, retried and answered is in [Delivery](#delivery). Responses are not signed and carry no data beyond the outcome. Traffic should travel over TLS: `N8N_WEBHOOK_URL` must be an `https` address, and `http` is accepted for loopback hosts only (`localhost`, `127.0.0.0/8`, `[::1]`), so a local n8n on the same machine still works. Any other `http` address is treated as not configured and nothing is sent to it.

Every body has `schemaVersion: 1` and an `eventId`. Every body is an allowlist: an unlisted key is refused, never dropped. Nothing in any body is an owner, role, trusted flag, availability or overdue status.

- **Overdue query** `{ schemaVersion, eventId, limit (1..100), cursor? }`. `cursor` is 1 to 128 characters from `A-Z a-z 0-9 _ -`. Answer 200: `{ ok: true, schemaVersion: 1, reminderDateUtc, items, nextCursor }`. `reminderDateUtc` is the server's UTC date; n8n cannot choose it. The items and the paging are described in [Overdue query](#overdue-query). The query is not read only: each loan it returns is reserved for the reminder date (see [Reservation](#reservation)), and it is idempotent by `eventId`: the page it answered is stored in `overdueQueryReceipts`, and a repeat of the same query returns it (see [Replay of a query](#replay-of-a-query)). The request and the answer are the same as they were before the reservation and the receipt were added.
- **Reminder write-back** `{ schemaVersion, eventId, idempotencyKey, requestId, reminderDateUtc, outcome, providerRef?, errorCode? }`. `outcome` is `sent`, `failed` or `skipped`; `failed` needs `errorCode`, `sent` has none, `skipped` has no `providerRef`. `providerRef` is 1 to 128 printable ASCII characters. `errorCode` is upper case ASCII, at most 64 characters.
- **Event write-back** `{ schemaVersion, eventId, idempotencyKey, outcome, providerRef?, errorCode? }`. `eventId` is the outbox event the command is about; `idempotencyKey` identifies the command. `outcome` is `sent`, `failed` or `exhausted`; `sent` has no `errorCode`; `failed` and `exhausted` need one and have no `providerRef`.
- **Failure report** `{ schemaVersion, eventId, idempotencyKey, failureClass, errorCode, workflowId?, executionId?, correlationId? }`. `failureClass` is `transient`, `permanent` or `unknown`. The optional ids are 1 to 128 characters from `A-Z a-z 0-9 _ -`. There is no message, payload or stack field.

`eventId` and `idempotencyKey` are validated separately. The idempotency key is 1 to 200 printable ASCII characters with no spaces; unlike the event id it may contain `:` and `.`, so the outbox key `borrow_request.created:<requestId>` is a valid key.

### Responses

Every response is JSON with `Cache-Control: no-store`. Success: `{ "ok": true, "outcome": "recorded" | "accepted" }` (and, for the query, the page above). Failure: exactly `{ "ok": false, "code": "<CODE>" }`. A code is upper case ASCII, at most 64 characters, and is the only thing a failure says: no message, stack trace, header, signature, secret or echoed input. An unexpected error is `INTERNAL_ERROR` (500).

| Code | HTTP |
| --- | --- |
| `INVALID_HEADERS`, `UNSUPPORTED_VERSION`, `INVALID_PAYLOAD`, `EVENT_ID_MISMATCH` | 400 |
| `INVALID_SIGNATURE`, `STALE_TIMESTAMP` | 401 |
| `REQUEST_NOT_FOUND`, `EVENT_NOT_FOUND` | 404 |
| `IDEMPOTENCY_KEY_REUSED`, `CALLBACK_STATE_CONFLICT` | 409 |
| `PAYLOAD_TOO_LARGE` | 413 |
| `UNSUPPORTED_MEDIA_TYPE` | 415 |
| `INTERNAL_ERROR` | 500 |
| `AUTOMATION_NOT_CONFIGURED` | 503 |

Retry only network errors, timeouts, 429 and retryable 5xx (`INTERNAL_ERROR`, `AUTOMATION_NOT_CONFIGURED`). Every 4xx above is final: fix the request, do not retry it.

### Receipts, idempotency and conflicts

The write-backs are applied by internal functions (`convex/automation.ts`) that are never public. For each `(operation, idempotencyKey)` there is at most one row in `automationReceipts`, holding the SHA-256 (lower case hex) of the canonical body, the `eventId`, the HTTP status (always 200: only successes are stored), the outcome and the time. Convex has no unique constraint: the function reads the `by_operation_key` index and inserts in one transaction, so two racing commands conflict on that read and one is retried.

| Case | Result |
| --- | --- |
| First valid command for the key | Applied once, receipt stored in the same transaction, `200` with the outcome. |
| Same key, same canonical body | `200` with the stored outcome. Nothing is applied again, so a retry after a timeout is safe. A retry may carry a new timestamp and signature: the identity of a command is its body. |
| Same key, same body, but an `events.writeback` receipt with no `effectVersion` | The receipt was written before the dispatcher existed and changed no row, so it cannot stand for the command. The command is applied now (it is idempotent) and the receipt is brought up to date (`effectVersion` 1) only if that succeeds. If the row has since reached a state the command contradicts, the answer is `409` `CALLBACK_STATE_CONFLICT` and the receipt is left alone. |
| Same key, different canonical body | `409` `IDEMPOTENCY_KEY_REUSED`. Nothing changes. |
| A distinct command that conflicts with recorded state | `409` `CALLBACK_STATE_CONFLICT`. Nothing changes and no receipt is stored, so the same command is evaluated again if retried. |

The same key under another operation is a separate command. The state rules in this version:

- **Event write-back**: an outbox event in a terminal state (`sent` or `exhausted`) cannot be moved. A distinct command whose outcome differs from that state is `CALLBACK_STATE_CONFLICT`; one that agrees is accepted and changes nothing (a `sent` event may learn a provider reference it did not have, once). An unknown `eventId` is `EVENT_NOT_FOUND`. Events that are `pending` or `delivering` accept any outcome, and the outcome is applied to the row: see [The signed callback](#the-signed-callback).
- **Reminder write-back**: one reminder per loan per UTC day, unique on `(requestId, reminderDateUtc)` in `overdueReminders`. The server derives overdue status itself: the request must exist (`REQUEST_NOT_FOUND`), be `approved` (or `returned` since) and have an end date before the reminder date. A returned loan is accepted only if its stored `returnedAt` is a finite integer and its UTC date is on or after the reminder date, so a loan returned on the reminder day is accepted; one returned earlier, or a returned row with no `returnedAt`, is `CALLBACK_STATE_CONFLICT`; a reminder dated after the server's UTC date is `INVALID_PAYLOAD`. If the overdue query reserved the loan for that day, the reserved row becomes the reported outcome (`sent`, `failed` or `skipped`) on the same row and its reservation expiry is cleared; with no row, the outcome is recorded as a new row. A row that already holds an outcome is final: a second reminder for the same loan and day under a different key is `CALLBACK_STATE_CONFLICT`, **whatever the first one's outcome**, and a `failed` reminder is not superseded within its UTC day (see [Overdue query](#overdue-query), "A failed reminder"). The same key with the same body replays the stored result from its receipt. The stored row carries `reminderKey`, derived by the server as `<requestId>:<reminderDateUtc>`; the `idempotencyKey` in the command is only the receipt key, and the workflow should send the item's `reminderKey` as that key.
- **Failure report**: each distinct command stores one `automationFailures` row of ids and a stable error code. The `eventId` of the report is the outbox event it is about, so the report is found by event id (the admin listing joins on it). A report for an event the outbox does not know is still stored: nothing is dropped. A report never changes the outbox row.

### What each task adds

This version (TASK-CONTRACT) is the foundation: transport, signing, canonical JSON, schemas, receipts and conflict rules for all four paths. The domain behaviour that plugs into `convex/automation.ts` without changing that foundation:

- **TASK-DISPATCH** (done, see [Delivery](#delivery)): the dispatcher that posts outbox events to n8n with `signAutomationRequest`, leases, attempts and retry timing, and the real `events/writeback` effect (moving the outbox row to `sent`, `exhausted` or back to a retry), with an admin view of what was given up on. Not done there: the n8n workflows, a manual replay of an exhausted event, and any live run against n8n (a live run against a local stand-in receiver was done, see [Not in this version](#not-in-this-version)).
- **TASK-OVERDUE** (done, see [Overdue query](#overdue-query)): the overdue selection behind `overdue/query`, the UTC day key and the reminder key, and the decision that a failed reminder is not retried within its UTC day. Not done there: the 09:00 UTC schedule and the n8n reminder workflow (workflow tasks), and any live run.
- **TASK-WORKFLOWS** (see [TASK-WORKFLOWS](features/TASK-WORKFLOWS.md) and [n8n/README.md](../n8n/README.md)): the three exports (request notification, daily overdue, error handler), the static check `npm run validate:workflows`, and tests that run the Code nodes in Node against `golden-vectors.json` (canonical JSON and HMAC), against Convex's own verifier, and with a mock Convex. Run live on head `729fe66` with n8n 2.50.20 and a local Convex: the notification webhook (the live check passed 9 of 9; the stored failure report was permanent `WRITEBACK_REJECTED` with the event id), the daily overdue workflow with a temporary every-minute schedule in the local n8n only (run 218 fetched a page of 50 items with a cursor and a page of 8 items without one, and 58 loans were recorded as sent; the same-day rerun 219 fetched one empty page and created no new reminder row; `overdueReminders` holds 61 rows for 2026-12-28, all sent, no duplicate key), and an export round trip that matched id, name, nodes, connections, settings and pinData for all three workflows. The committed schedule is 09:00 UTC and that firing was not observed. Verified later on `c0dbcec` against local Convex and n8n 2.50.20: delivery sent by the Convex dispatcher itself, static data across an n8n restart, and the rebinding of the error workflow link after an editor import. On a reminder write-back, only a 409 `CALLBACK_STATE_CONFLICT` is treated as a benign conflict by the workflow; any other 409 (for example `IDEMPOTENCY_KEY_REUSED`) fails the run.

## Overdue query

`POST /api/automation/v1/overdue/query` tells the automation service which loans to remind a borrower about. Convex decides; n8n only asks for a page. The body holds a page size and an optional cursor and nothing else: it cannot carry a date, an overdue flag, a status or an owner (an unlisted key is refused), and `reminderDateUtc` in the answer is the server's UTC date. The selection reserves each loan it returns (one `overdueReminders` row with outcome `reserved`) and stores one receipt of the page under the request's `eventId` (see [Replay](#replay-of-a-query)); it writes nothing else. The request and answer shapes are those of v1 and have not changed.

### Which loans

A loan is overdue when its request is `approved` and its `endDate` is before the server's UTC date. It becomes overdue at 00:00:00.000Z on the calendar day after `endDate`, so a loan due today is not overdue until midnight UTC. A `returned` loan is never overdue; `pending` and `declined` requests were never loans. A loan is left out when its row in `overdueReminders` for today's `reminderDateUtc` holds a recorded outcome (`sent`, `failed` or `skipped`), or is a reservation that has not ended (see [Reservation](#reservation)). A reminder from an earlier day does not leave it out: the loan is offered again every day it stays out.

### Items

Each item is exactly these five fields and nothing else:

| Field | Value |
| --- | --- |
| `reminderKey` | `<requestId>:<reminderDateUtc>`. The deterministic idempotency key: the same loan on the same UTC day always has the same key, and a new day has a new one. The `overdue:` prefix that an earlier plan named is not used: the key stays as built in the contract foundation and documented here in v1. Receipts are scoped by operation, so the key cannot collide with a key of another operation. Changing it would change a documented contract value, which is for the owner to approve with v1. |
| `requestId` | The borrow request (loan) id. |
| `toolName` | The tool name snapshot taken when the request was made. Control, line separator, lone surrogate and bidirectional characters are removed (the set a listing name and an event refuse), the text is normalized to NFC and cut to 80 code points. A name with nothing left becomes `Tool`, so a loan is never dropped because of its name. |
| `endDate` | The due date, `YYYY-MM-DD`, UTC, inclusive. |
| `recipientUserId` | The borrower's user reference: the same id an event uses as its recipient. It is a reference, never contact data. |

No lender reference, tool id, email address, phone number, address or full user, tool or request document is in an item. There is no signed endpoint yet that turns `recipientUserId` into a destination: the workflow task must add one that returns only the one selected destination.

### Order and paging

The order is `endDate` ascending, then creation order, from the index `by_status_endDate` on `borrowRequests` (`status`, `endDate`, then creation time). It does not change while nothing changes, so pages neither skip nor repeat a loan.

- `limit` is 1 to 100.
- `nextCursor` is `null` on the last page. Otherwise it is an opaque token: the reminder date of the run, `_`, then `c1_` and the id of the last loan the page looked at written as lower case hex, 1 to 128 characters from `A-Z a-z 0-9 _ -`. Because the date is in the token, one run keeps one reminder date across its pages. The position is read from the stored request, not from the token, so a loan that is returned or reminded between two pages does not break the cursor and no other loan is skipped. A loan that becomes overdue after the cursor passed its place is not offered on that walk and is offered on the next run.
- One page reads at most **200** loans. When many were already reminded today, a page can hold **fewer items than `limit`, even none, and still carry a cursor**. The caller keeps asking until `nextCursor` is `null` and must not treat a short page as the end. A page that ends exactly at the last loan has no cursor; a set that is an exact multiple of the scan size may end with one empty page.
- A cursor this server did not make, one that was issued for another UTC date than the server's date now (so a run that carries on past midnight UTC must start again from the top), one that names no borrow request, or one whose request no longer exists is `400 INVALID_PAYLOAD` (the contract's code for a malformed field). A page size outside 1 to 100 is refused the same way. Nothing is echoed and nothing is reserved by a refused call.

### Reservation

The overdue query selects and reserves in one transaction (an internal mutation, behind the same signed route). Each loan it returns is reserved for the reminder date by one row in `overdueReminders`, the same row that later holds the outcome:

- The row is inserted with `outcome` `reserved`, the server's `reminderKey`, and `reservedUntil`, the reservation expiry: the server time of the call plus **30 minutes**. This is longer than a normal workflow run and much shorter than a day.
- A loan is **not returned** while its row for the date is a reservation that has not ended, or holds a recorded outcome (`sent`, `failed` or `skipped`). So two overlapping runs are not handed the same loan while a reservation is valid.
- A reservation is over **at** its expiry instant (one millisecond before, it still holds). An over reservation with no recorded outcome may be reserved again: the loan is returned and the same row gets a new expiry, so there is still one row per loan and day. This is how a **new** query (a new `eventId`), made after the expiry, picks up loans that an earlier run fetched and then stopped before it reported back, if such a catch-up run is made. It is not what protects a query whose answer was lost: a retry of that same query, with the same `eventId`, is answered with the same page at once, see [Replay](#replay-of-a-query).
- The reminder write-back rechecks the stored loan as before, then turns the reserved row into the reported outcome (see [Receipts, idempotency and conflicts](#receipts-idempotency-and-conflicts)) and clears the expiry. A write-back that finds no row records the outcome as before. A write-back that arrives after the expiry still records on the reserved row. A loan returned between the query and the write-back is refused at the write-back, and its reserved row simply runs out.
- `reserved` is not an outcome n8n can report (the write-back accepts `sent`, `failed` or `skipped` only) and a reserved row is never a delivered reminder. No admin view reads this table.

A reservation does not make sending exactly once: a run that sends and then fails to write back is offered the loan again after the expiry, so a reminder can be sent twice in that case. It is bounded to one extra send per expiry, and the write-back's one-outcome-per-day rule still holds for the records.

### Replay of a query

The overdue query is idempotent by `eventId`, the same way a write-back is idempotent by its key. The route passes the request's `eventId` (the body's, which signature verification has already made equal to the `X-LendLoop-Event-Id` header) and the SHA-256 of the canonical body (`canonicalPayloadHash`) to the selection, which keeps one receipt per `eventId` in `overdueQueryReceipts`. The receipt holds the hash, the reminder date, the items and the `nextCursor` of the page that was answered, and a creation time. It is written in the same transaction as the reservations, so a page that was handed out always has a receipt and a call that failed has neither. It holds no request body, header or signature.

| Case | Result |
| --- | --- |
| New `eventId` | The selection runs as described above: loans are chosen and reserved, the receipt is stored, `200` with the page. |
| Same `eventId`, same canonical body | `200` with the **stored page**: the same `reminderDateUtc`, the same items in the same order and the same `nextCursor`. Nothing is reserved, renewed or extended, no receipt is stored and no row changes. A retry may carry a new timestamp and signature: the identity of the query is its body. |
| Same `eventId`, different canonical body (another `limit` or `cursor`, for example) | `409` `IDEMPOTENCY_KEY_REUSED`. Nothing is reserved or changed. |
| A refused request (a bad `limit`, a cursor the server did not issue or one for another date, a bad signature, a stale timestamp) | Its usual refusal. No receipt is stored and nothing is reserved, so its `eventId` is still unused. |

- **Each stored loan is read again.** A loan that is no longer an approved loan overdue on the page's date, a returned loan for example, or one that no longer exists, is left out of the replayed page. The stored `nextCursor` is kept as it was.
- **A loan stays on a replayed page only while it is still held by that query.** Its reminder row for the page's date must still be a reservation (no outcome recorded), made by that same query (last reserved at the time the page was answered, with the expiry that reservation had), and not over (the expiry is later than the time of the replay; at the expiry instant and later it is over). A late replay therefore returns no loan whose reservation ended, that already has an outcome (sent, failed or skipped), that has no row, or that a later query reserved again. The date, the `nextCursor` and the order of the rest are the stored ones, and a replay still writes nothing.
- **The date is the first answer's.** A replay that arrives after midnight UTC answers the page's original `reminderDateUtc` and keys, for the loans still held by that query. The retry is signed again with a fresh timestamp, and that timestamp is checked against the plus or minus 300 second window like any request; the window is not counted from the first try.
- **An empty page is stored too.** A replay of it is empty, even if a loan became overdue since; a new `eventId` would pick that loan up.
- **The write-back's one-outcome-per-day rule still stands.** A replay now leaves out a loan that has an outcome, and the write-back refuses a second reminder for it in any case.
- **The workflow** sends a new `eventId` for each new query (each page of a run is a new query) and the same body, with the same `eventId`, when it retries one after a network error or a timeout. A retry after a lost response, while the reservation still holds, therefore gets the same loans, not an empty page. A retry that arrives after the reservation ended gets no loan from it; the next new query offers those loans again.
- **Limits.** Receipts are not removed by this task (retention is a carry-forward item). Because the stored items include the tool name and the borrower's user reference, the table is as sensitive as the answer itself and is read by no admin view.

### A failed reminder

A reminder that was reported `failed` is recorded and counts as the reminder for that loan and day: the loan is not offered again the same UTC day and a second write-back for it is `CALLBACK_STATE_CONFLICT`. It is offered again the next UTC day, while it is still out. This is the smallest rule that keeps one record per loan per day and never sends a loan more than one reminder a day. An operator can see the failure in the stored row (`outcome` `failed`, `errorCode`). A same-day retry of a failed send would need the failed row to be superseded by a new key; that is not built and is an owner decision (it changes the "one reminder per loan per day" rule).

### Clock

The server time is read in the HTTP action, after the signature check, and passed to the selection as an argument (`nowMs`, a finite safe integer, checked again by the selection). No Convex query reads the clock, so a cached result can never carry a stale date. n8n supplies no time. The write-back, a mutation, reads the clock itself to check the reminder date. The rules that decide the date, the overdue status and the reservation (`convex/domain/overdue.ts`) take the time as an argument, so tests run them at fixed instants.

## Delivery

Convex sends outbox events to n8n; n8n reports back. The rules are in `convex/domain/dispatch.ts` (pure), the functions in `convex/automation.ts` (all internal) and the schedule in `convex/crons.ts`. Nothing here is called from the browser, and a lifecycle mutation still never calls n8n.

### Outbox states

| Status | Meaning |
| --- | --- |
| `pending` | Waiting. Due when `nextAttemptAt` is not in the future. |
| `delivering` | Claimed by a worker under a lease (`leaseOwner`, `leaseToken`, `leaseExpiresAt`). |
| `sent` | Delivered to n8n (terminal). |
| `exhausted` | Given up on (terminal). Holds a safe `lastErrorCode`. |

### Claim and lease

`automation:claimBatch` runs in one transaction. It takes at most **10** rows: delivering rows whose lease has expired (`leaseExpiresAt` at or before now) first, then pending rows that are due, oldest first. Each claimed row becomes `delivering` with `leaseOwner` `outbox-dispatcher`, a fresh opaque `leaseToken` (64 hex characters, the only use of randomness), `leaseExpiresAt` = now + **120 seconds**, and `attemptCount` + 1. It answers the claimed events with their tokens, and whether more work is due.

- Reclaiming an expired lease does not create an event and does not reset `attemptCount`. A row whose fifth attempt never reported back is not tried a sixth time: it is exhausted with `LEASE_EXPIRED`.
- The lease is not held through a wait. After a retryable failure the row goes back to `pending` with a later `nextAttemptAt` and the lease fields cleared.
- **Fence.** `automation:completeDelivery` applies a result only if the row is still `delivering` and its `leaseToken` equals the worker's. A late result from an old lease, or for a row that has moved on, is ignored and changes nothing. A worker whose lease expired may still finish the row if nobody has claimed it since.
- **Sweep.** `automation:sweepOutbox` runs every **60 seconds** (`convex/crons.ts`). It changes no row; it notices due work (a pending row whose wait is over, or an expired lease) and schedules a dispatch. A full batch also schedules the next dispatch at once. A retry is therefore sent at most about 60 seconds after its wait ends.

### The dispatcher

`automation:dispatchPending` is the only function that calls out. It claims a batch, then handles each claimed event in turn and reports each result as soon as it is known:

1. **Untrusted row.** The stored payload is checked with `validateEventPayload`, and must be the event the row says it is (same event id and type). A missing or invalid payload is never sent: the row is exhausted with `PAYLOAD_INVALID`.
2. **Configuration.** The address is `N8N_WEBHOOK_URL` (a name only in `.env.example`): the address of the n8n host, `https` (or `http` for a loopback host only: `localhost`, `127.0.0.0/8`, `[::1]`), with no credentials, query or fragment, and either no path or exactly `/webhook/lendloop/v1/events`. The secret is `LENDLOOP_WEBHOOK_SECRET`, at least 32 bytes in UTF-8. If either is missing or unusable (including `http` on any other host, or a shorter secret) **nothing is sent** and the row is released: back to `pending` with the attempt not counted, `lastErrorCode` `DELIVERY_NOT_CONFIGURED` and the next attempt in 5 minutes. This was chosen over a permanent failure so that a missing setting never exhausts an event; it is sent once the setting is fixed. Such a row stays `pending` and is **not** listed by `admin:listDeliveryFailures` (which lists exhausted events and failure reports); it can be seen only in the Convex dashboard.
3. **Request.** `POST <origin>/webhook/lendloop/v1/events`, signed with `signAutomationRequest`. The body is the validated stored payload as canonical JSON, byte for byte the same on every attempt; only the timestamp and signature change. Headers are the four contract headers. The request has a **10 second** timeout, and redirects are not followed.
4. **Result.** The response status decides; the body is never read, stored or logged.

Ten requests of at most 10 seconds fit inside one 120 second lease.

### Retry policy

Five attempts in all. A claim counts as an attempt.

| Outcome of an attempt | Class | Result |
| --- | --- | --- |
| HTTP 2xx | delivered | `sent` |
| Network failure | retryable | `DELIVERY_NETWORK_ERROR` |
| Timeout | retryable | `DELIVERY_TIMEOUT` |
| HTTP 408, 425, 429, 500, 502, 503, 504 | retryable | `HTTP_<status>` |
| Any other status (other 4xx, other 5xx, 1xx, 3xx) | permanent | `HTTP_<status>`, exhausted at once |
| Invalid stored payload | permanent | `PAYLOAD_INVALID`, exhausted at once |
| Signing failure, unexpected dispatcher error | permanent (unknown class) | `SIGNING_FAILED` or `DELIVERY_FAILED`, exhausted at once |

After failed attempt 1, 2, 3 and 4 the wait is **30 seconds, 2 minutes, 10 minutes, 30 minutes**, each with a deterministic jitter of plus or minus 10 percent derived from the event id and the attempt (no random source, so a test can predict every wait). After the fifth failed attempt the row is exhausted. The longest total wait is about 42 minutes. On 429 and 503 a valid `Retry-After` (whole seconds or an HTTP date) is honoured, capped at **60 minutes**; it never shortens the backoff (the wait is the longer of the two).

A row stores a **safe failure code** only: upper case ASCII, at most 64 characters, from the table above. Never a response body, a header, a signature or exception text. The failure class shown to an admin is derived from the code: retryable codes are `transient`, permanent ones `permanent`, anything else `unknown`.

### Timeout and retry keep the logical key

A timeout does not mean the event was not delivered: n8n may have processed it. The retry is the same event: same row, same `eventId`, same `idempotencyKey` in the body, same body. No new row is created. n8n must de-duplicate on the `idempotencyKey` (or `eventId`), so one delivery record results however many requests were sent. The same holds when a worker dies after sending and its lease is reclaimed.

### What n8n answers

The receiver of `POST /webhook/lendloop/v1/events` is the notification workflow. It runs the checks of [Checks, in order](#checks-in-order) that apply to it, with the same codes and statuses, before any side effect: `AUTOMATION_NOT_CONFIGURED` (503), `UNSUPPORTED_MEDIA_TYPE` (415), `PAYLOAD_TOO_LARGE` (413), `INVALID_HEADERS` and `UNSUPPORTED_VERSION` (400), `INVALID_PAYLOAD` (400), `STALE_TIMESTAMP` (401), `INVALID_SIGNATURE` (401), `EVENT_ID_MISMATCH` (400), then the event schema (`INVALID_PAYLOAD`, or `UNSUPPORTED_VERSION` for another `schemaVersion`). An unexpected failure is `INTERNAL_ERROR` (500), which the dispatcher retries. A refusal is `{ "ok": false, "code": "<CODE>" }` and causes no delivery and no stored state.

An accepted event is answered `200 { "ok": true, "outcome": "accepted" }`, or `"duplicate"` when the idempotency key was already handled. Every 2xx counts as delivered for the dispatcher, so the answer is sent before the mock delivery and the write-back. The workflow then reports the outcome with `events/writeback` under the command key `wb:<event id>:<outcome>`. Its retry rule is the one in [Responses](#responses): network errors, timeouts, 429 and 500, 502, 503, 504, three tries at most, never another 4xx, and a 409 is final. De-duplication in n8n is by the event's idempotency key in workflow static data, which is n8n's limit (saved when an execution ends, not safe for concurrent executions); Convex's receipts and the outbox stay the authority.

### The signed callback

`POST /api/automation/v1/events/writeback` now applies the outcome to the outbox row. The body has no lease token (n8n never holds one), so the rule is:

- The callback is authenticated by its signature and acts on the event named by its `eventId`. It applies to a `pending` or `delivering` row whatever the lease says, and clears the lease, so a worker still in flight is fenced out: its later result carries a token the row no longer holds.
- A terminal row is never moved (see [Receipts, idempotency and conflicts](#receipts-idempotency-and-conflicts)): a same-key replay answers `200` with the stored outcome, a distinct disagreeing command is `409` `CALLBACK_STATE_CONFLICT`.

| Outcome | On a `pending` or `delivering` row |
| --- | --- |
| `sent` | Row becomes `sent`; `providerRef` kept if given; lease cleared. |
| `exhausted` | Row becomes `exhausted` with the reported code; lease cleared. |
| `failed` | The code is recorded. A `delivering` row counts as one failed attempt: back to `pending` with the backoff, or `exhausted` if it was the fifth. A `pending` row has no attempt in flight, so only the code is recorded. |

**The callback is not bound to a delivery attempt.** The body has no lease token or attempt number, so a late, different `failed` or `exhausted` callback about an earlier attempt acts on a later attempt that is in flight: the row goes back to `pending` (or is exhausted) and the worker of the later attempt is fenced out, so its `sent` result is ignored. This is pinned by a test (`tests/dispatch/callback-edge.test.ts`). The caller must hold the signing secret, so the risk is to data integrity and reliability only. Binding the callback to an attempt (an attempt number or delivery id in the body) changes the contract shape and is an **accepted v1 limitation and production prerequisite**, carried to TASK-QUALITY (see TASK-DISPATCH).

Every successful callback answers `{ "ok": true, "outcome": "accepted" }`. Since the dispatcher marks a row `sent` as soon as n8n accepts the request (HTTP 2xx), a workflow that fails **after** accepting an event reports it to `POST /api/automation/v1/failures`, which records the failure against the event id without moving the row. A `failed` callback is for a delivery that n8n learns has failed while the row is still open.

### Failures are visible

- `automationFailures` rows (the error workflow's reports) carry the event id, failure class, stable code, workflow, execution and correlation ids and a time. They hold no secret and no payload.
- Exhausted outbox rows hold the safe code, the attempt count and the times.
- `admin:listDeliveryFailures` (admin only, read only), shown in the Delivery failures section of the admin page, returns both: exhausted events (event id, event type, attempt count, failure code, failure class, created and exhausted times, correlation ids) and workflow failure reports (event id, event type and status when known, class, code, workflow, execution and correlation ids, time). Each list is newest first and bounded to 200 rows, with a `truncated` flag; exhausted events are ordered by when they were exhausted (index `by_status_updatedAt`; an exhausted row is never changed again, so `updatedAt` is that time) and reports by when they were received. Events waiting with `DELIVERY_NOT_CONFIGURED` are still `pending`, so they are not listed (Convex dashboard only). It returns no payload, recipient, lease token, provider reference or secret. An anonymous caller is `UNAUTHENTICATED` and a signed-in non-admin is `FORBIDDEN`.
- **Recovery** of an exhausted event is an operator step in the Convex dashboard, described below. An in-app replay is not built: the admin powers are fixed (an admin cannot replay events), so a replay power needs an owner decision first.

### Recovering an exhausted event

There is no in-app replay. An operator with access to the Convex deployment recovers an exhausted event by editing its `notificationOutbox` row in the Convex dashboard, so that the dispatcher sends the same event again under its original `eventId` and `idempotencyKey`. This is an operator action, not an admin function, and LendLoop records no audit entry for it.

1. **Find the row.** Take the `eventId` of the exhausted event from the Delivery failures section of the admin page (which reads `admin:listDeliveryFailures`) and find the row with that `eventId` in the `notificationOutbox` table (index `by_eventId`). Its `status` must be `"exhausted"`; leave rows in any other state alone.
2. **Fix the cause first.** Use the row's `lastErrorCode` to find it: for example n8n not running or the workflow not active, a wrong `N8N_WEBHOOK_URL`, or a `LENDLOOP_WEBHOOK_SECRET` that differs between Convex and n8n. If the cause is still there, the event fails again and is exhausted again. A row exhausted with `PAYLOAD_INVALID` cannot be recovered this way: its stored payload is the cause, and the payload must not be edited. The same holds for a row exhausted with an `HTTP_4xx` code (for example `HTTP_400` or `HTTP_413`) where n8n refused the payload itself (`INVALID_PAYLOAD`, `UNSUPPORTED_VERSION`, `EVENT_ID_MISMATCH`, `PAYLOAD_TOO_LARGE`): the same bytes are sent again, so the retry is refused the same way and the row is exhausted again at attempt 1, unless the underlying cause is fixed first (for example an n8n workflow that is out of date with the contract).
3. **Edit the row** in the Convex dashboard. The order of the edits matters, because the sweep runs every 60 seconds and can claim the row between two saves:
   - **Preferred:** edit the whole document and make all the changes below in **one save**.
   - **If you save field by field:** set `attemptCount` and `nextAttemptAt` **first** and set `status` to `"pending"` **last**. While `status` is still `"exhausted"` the row is never claimed, so the other edits are safe. If `status` becomes `"pending"` while `attemptCount` is still 5, the next sweep can claim the row and exhaust it again at once with `LEASE_EXPIRED`, without sending it, and you have to start over.

   The changes:
   - Set `attemptCount` to `0` (a number). This is required: `automation:claimBatch` exhausts any claimed row with `attemptCount` of 5 or more (`DISPATCH.MAX_ATTEMPTS`) at once, with `LEASE_EXPIRED`, without sending it. With `0` the event gets five new attempts with the normal backoff.
   - Set `nextAttemptAt` to `0`, or to the current Unix time in milliseconds, so that the `by_status_nextAttemptAt` index finds the row as due.
   - Check that `leaseOwner`, `leaseToken` and `leaseExpiresAt` are unset. Exhaustion already cleared them.
   - Leave `eventId`, `dedupeKey`, `entityId`, `eventType` and `payload` unchanged. The retry then reuses the original `eventId` and the `idempotencyKey` in the stored payload.
   - Set `status` to `"pending"` (last, if not in one save).
4. **Wait for the sweep.** Within 60 seconds (`DISPATCH.SWEEP_SECONDS`), `automation:sweepOutbox` sees the due row and schedules `automation:dispatchPending`. The dispatcher claims the row, signs the original canonical payload with a fresh timestamp and posts it to `N8N_WEBHOOK_URL`. The result is recorded as for any attempt (see [Retry policy](#retry-policy)).
5. **Idempotency.** If n8n already recorded the `idempotencyKey` in the notification workflow's static data, it answers `200` `duplicate` and delivers nothing a second time (if the event's write-back was still pending, it resumes only the write-back). Convex marks the row `sent`, as for any 2xx. If n8n no longer has the key (entries older than 30 days, or a new n8n database), the event is handled as new.

## Not in this version

- Real delivery and pre-send claims. Delivery is a mock only, and a callback is not bound to a specific delivery attempt. The Convex dispatcher to n8n delivery, signed duplicate resends, worker crash lease recovery (120 s) and exhaustion after five attempts were verified live against local Convex and n8n 2.50.20 (see [What n8n answers](#what-n8n-answers) and [TASK-WORKFLOWS](features/TASK-WORKFLOWS.md)).
- An in-app replay of an exhausted event. Operators recover one through the Convex dashboard (see [Recovering an exhausted event](#recovering-an-exhausted-event)). That manual procedure was verified by code inspection against `convex/schema.ts` and `convex/automation.ts`, not executed live.
- More than one daily schedule. There is a single 09:00 UTC schedule, with a manual fallback and no catch-up run. The imported, active workflow was confirmed to use `0 9 * * *` in UTC on n8n 2.50.20 (see [TASK-WORKFLOWS](features/TASK-WORKFLOWS.md)); the 09:00 UTC firing itself was not observed. (The overdue selection is built, see [Overdue query](#overdue-query), and so is the reminder workflow, see [n8n/README.md](../n8n/README.md).)
- A same-day retry of a failed reminder.
- Any user-facing notification text.

See also [security and data minimization](security-and-data-minimization.md) and [TASK-CONTRACT](features/TASK-CONTRACT.md).
