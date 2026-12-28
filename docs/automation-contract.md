# Automation contract, version 1

This document defines two things that belong to one contract:

1. The **events** LendLoop records when a borrow request changes state, who each event is for, and the keys that keep each event unique (sections up to [Callers](#callers)).
2. The **signed HTTP transport** between Convex and the automation service (n8n): headers, canonical JSON, signing, the four inbound endpoints, and the receipt and conflict rules that make retries safe (sections from [Signed transport](#signed-transport-version-1)).

The event code lives in `convex/domain/events.ts` (pure rules), `convex/lib/outbox.ts` (insertion) and `convex/lib/validators.ts` (stored shape). The table is `notificationOutbox` in `convex/schema.ts`. The transport code lives in `convex/domain/canonicalJson.ts`, `convex/domain/automationContract.ts`, `convex/lib/signatures.ts`, `convex/http.ts` and `convex/automation.ts`. The delivery side (the dispatcher that reads the outbox and posts to n8n, and the n8n workflows themselves) is defined by later tasks; see [What each task adds](#what-each-task-adds).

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

## Signed transport, version 1

Every request between Convex and the automation service, in either direction, is signed with one shared secret and checked before anything else happens. The secret is the environment variable `LENDLOOP_WEBHOOK_SECRET` (name only in `.env.example`): in the Convex deployment environment on this side and in the n8n credential store on the other. It is never in code, fixtures, logs or workflow JSON. With it unset or blank, every inbound request is refused with `AUTOMATION_NOT_CONFIGURED` (503) and no signature is ever accepted.

Only the Web Crypto API (`crypto.subtle`) is used, so the same code runs in the Convex runtime and in Node 24. n8n must be checked in its own runtime before the workflows are built (see [What each task adds](#what-each-task-adds)).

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
| 1 | secret configured | `AUTOMATION_NOT_CONFIGURED` (503) |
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

The outbound request, Convex to n8n, is `POST /webhook/lendloop/v1/events` on the URL in `N8N_WEBHOOK_URL`, signed the same way with `signAutomationRequest` (`convex/lib/signatures.ts`). Its body is the event payload above. Responses are not signed; they travel over TLS and carry no data beyond the outcome.

Every body has `schemaVersion: 1` and an `eventId`. Every body is an allowlist: an unlisted key is refused, never dropped. Nothing in any body is an owner, role, trusted flag, availability or overdue status.

- **Overdue query** `{ schemaVersion, eventId, limit (1..100), cursor? }`. `cursor` is 1 to 128 characters from `A-Z a-z 0-9 _ -`. Answer 200: `{ ok: true, schemaVersion: 1, reminderDateUtc, items, nextCursor }`. `reminderDateUtc` is the server's UTC date; n8n cannot choose it. In this version `items` is always empty and `nextCursor` null (see [What each task adds](#what-each-task-adds)). The query is read only, so it has no receipt.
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
| Same key, different canonical body | `409` `IDEMPOTENCY_KEY_REUSED`. Nothing changes. |
| A distinct command that conflicts with recorded state | `409` `CALLBACK_STATE_CONFLICT`. Nothing changes and no receipt is stored, so the same command is evaluated again if retried. |

The same key under another operation is a separate command. The state rules in this version:

- **Event write-back**: an outbox event in a terminal state (`sent` or `exhausted`) cannot be moved. A distinct command whose outcome differs from that state is `CALLBACK_STATE_CONFLICT`; one that agrees is accepted. An unknown `eventId` is `EVENT_NOT_FOUND`. Events that are `pending` or `delivering` accept any outcome.
- **Reminder write-back**: one reminder per loan per UTC day, unique on `(requestId, reminderDateUtc)` in `overdueReminders`. The server derives overdue status itself: the request must exist (`REQUEST_NOT_FOUND`), be `approved` (or `returned` since) and have an end date before the reminder date. A returned loan is accepted only if its stored `returnedAt` is a finite integer and its UTC date is on or after the reminder date, so a loan returned on the reminder day is accepted; one returned earlier, or a returned row with no `returnedAt`, is `CALLBACK_STATE_CONFLICT`; a reminder dated after the server's UTC date is `INVALID_PAYLOAD`. A second reminder for the same loan and day under a different key is `CALLBACK_STATE_CONFLICT`.
- **Failure report**: each distinct command stores one `automationFailures` row of ids and a stable error code.

### What each task adds

This version (TASK-CONTRACT) is the foundation: transport, signing, canonical JSON, schemas, receipts and conflict rules for all four paths. The domain behaviour that plugs into `convex/automation.ts` without changing that foundation:

- **TASK-DISPATCH**: the dispatcher that posts outbox events to n8n with `signAutomationRequest`, leases, attempts and retry timing, and the real `events/writeback` effect (moving the outbox row to `sent`, `exhausted` or back to a retry). Today a valid event write-back is validated and receipted, the terminal-state rule is enforced, and the outbox row is not changed.
- **TASK-OVERDUE**: the overdue selection behind `overdue/query` (today an empty page), the 09:00 UTC cron, and the retry policy for a reminder that failed (today any second reminder for the same loan and day is a conflict).
- **n8n workflow tasks**: the exported workflows. Before they are built, the n8n Code node must be shown to run the same canonical JSON, SHA-256 and HMAC against `golden-vectors.json`. That check, and the check that exports hold credential references only, are not done here.

## Not in this version

- The dispatcher, leases and retries, and the n8n workflows.
- Overdue reminder events, the overdue selection and the cron that creates them.
- Any user-facing notification text.

See also [security and data minimization](security-and-data-minimization.md) and [TASK-CONTRACT](features/TASK-CONTRACT.md).
