# TASK-DISPATCH: Outbox dispatcher, leases, retries, durable failures and the signed callback

## Requirement

- REQ-030: Convex records a durable event for each relevant transition and sends it, signed and minimal, to the n8n webhook; retryable failures are retried within a bounded policy; permanent and exhausted failures stay visible.
- REQ-032: Workflow and delivery failures are recorded durably with correlation ids, event id, failure class and time but no secrets; the retry policy tells transient from permanent failures; exhausted failures are inspectable and recoverable; no failure is silently discarded.
- REQ-033: Write-backs are idempotent: repeated identical commands return the prior outcome, conflicting reuse of a key is refused, and a retry after a timeout is safe.

This task builds the delivery side of the contract in [automation contract](../automation-contract.md): the bounded claim and lease, the dispatcher that posts events to n8n, retry classification, durable failure state, and the effect of the signed `events/writeback` callback. **It covers only part of these requirements.** The n8n workflows (including an error workflow), a live run against n8n and a manual replay of an exhausted event are not part of it; the table in [Acceptance criteria](#acceptance-criteria) says exactly which criteria are closed here and which are deferred.

## Use cases

- A neighbour's request changes state. The event written by that change is picked up within about a minute, posted to n8n with a signature, and the row becomes `sent` when n8n accepts it.
- n8n is down, slow or overloaded. The event is retried after 30 seconds, 2, 10 and 30 minutes (with jitter) and, if the fifth attempt also fails, is marked exhausted with a stable code. A `Retry-After` from n8n is honoured up to an hour.
- n8n rejects an event for a reason retrying cannot fix (for example a 400 or 404). The event is exhausted at once.
- The request times out although n8n processed it. The retry carries the same event id, key and body, so n8n sees one logical event and the outbox holds one row.
- A worker dies mid-delivery. After 120 seconds its lease expires and the next sweep delivers the same event again, with the attempt count kept.
- The n8n address or the signing secret is not set. Nothing is sent, nothing is exhausted, and the events wait until the setting is fixed.
- n8n reports back with the signed callback. A `sent` report finishes the event, a `failed` report is recorded and may schedule a retry, an `exhausted` report gives up. A report that would move a finished event is refused.
- An admin looks at what delivery gave up on and at the failure reports the error workflow sent, without payloads or secrets.

## Acceptance criteria

- REQ-030-AC1: Convex creates a durable event/outbox record for each relevant transition.
- REQ-030-AC2: Dispatcher sends a signed, minimal event to the n8n webhook.
- REQ-030-AC5: Retryable failures are retried within a bounded policy.
- REQ-030-AC6: Permanent/exhausted failures are visible through an error workflow or durable failure state.
- REQ-032-AC1: Workflow failures invoke a dedicated error workflow or equivalent durable failure recorder.
- REQ-032-AC2: Error records include workflow/execution correlation IDs, event ID, failure class and timestamp, but not secrets.
- REQ-032-AC3: Retry policy distinguishes transient from permanent failures.
- REQ-032-AC4: Exhausted failures are inspectable and recoverable.
- REQ-032-AC5: No failure is silently discarded.
- REQ-033-AC1: Convex enforces uniqueness/deduplication on event or idempotency key.
- REQ-033-AC2: Repeated identical write-backs return the prior outcome.
- REQ-033-AC3: Conflicting reuse of a key is rejected.
- REQ-033-AC4: Retry after timeout is safe.

What this task covers, honestly. Lint, typecheck, unit, Convex and integration tests and the build passed (see [Tests and evidence](#tests-and-evidence)). Acceptance is staged: the deferred parts below are registered, not claimed as run.

| Criterion | In this task | Still open elsewhere |
| --- | --- | --- |
| REQ-030-AC1 | Unchanged: the outbox rows were already written in the same transaction as each transition (TASK-OUTBOX, TASK-BORROW). This task reads them, claims them durably and records every delivery step on the row. | None known. |
| REQ-030-AC2 | `automation:dispatchPending` validates the stored payload, signs it with `signAutomationRequest` and `LENDLOOP_WEBHOOK_SECRET`, and posts the allowlisted event to `<N8N_WEBHOOK_URL origin>/webhook/lendloop/v1/events`. Tested against a mocked `fetch` and checked with the contract verifier and an independent HMAC; also run live on local Convex against a local stand-in receiver that verified the signature itself (not n8n). | **Live, later:** a real signed round trip from the dispatcher to local n8n 2.50.20 was verified on `c0dbcec`. |
| REQ-030-AC5 | 5 attempts, backoff 30 s, 2 min, 10 min, 30 min with deterministic jitter, `Retry-After` honoured up to 60 minutes, retryable classes fixed. Tested with a fixed clock. | None known. |
| REQ-030-AC6 | Exhausted rows keep a safe failure code and attempt count, listed by `admin:listDeliveryFailures` together with the failure reports. | The n8n error workflow that sends the reports is a workflow task (**deferred, manual**). |
| REQ-032-AC1 | The durable failure recorder is `POST /api/automation/v1/failures` into `automationFailures` plus the exhausted outbox rows. | **Deferred to the workflows task:** the dedicated n8n error workflow that calls the recorder. Only the recorder is closed here. |
| REQ-032-AC2 | A failure record holds event id, workflow id, execution id, correlation id, failure class, stable code and time; an exhausted row holds event id, count, code and time. No secret, payload or contact data. The admin list joins them by event id. | None known. |
| REQ-032-AC3 | Classification table in [automation contract](../automation-contract.md#retry-policy); unknown classes are permanent. | None known. |
| REQ-032-AC4 | **Inspection is met.** An admin can see exhausted events, newest exhausted first (bounded to 200). **Recovery is an operator procedure, not a product feature:** an operator edits the exhausted `notificationOutbox` row in the Convex dashboard (`status` `"pending"`, `attemptCount` `0`, `nextAttemptAt` `0`, nothing else changed), and the sweep resends it under its original `eventId` and `idempotencyKey`. Steps: [Recovering an exhausted event](../automation-contract.md#recovering-an-exhausted-event). | **In-app replay is deferred:** the admin powers are fixed (an admin cannot replay events) and a replay power needs an owner decision. The dashboard procedure was written from `claimBatch` and `sweepOutbox` and has not been run live. |
| REQ-032-AC5 | Every failure ends in a retry, an exhausted row, a released row with a visible code, or a stored failure report. A report for an unknown event is still stored. | None known. |
| REQ-033-AC1 | Receipts stay unique per operation and key; the outbox stays unique per dedupe key; the claim, completion and callback are fenced by status and token. | None known. |
| REQ-033-AC2 | A repeated identical callback answers the stored outcome and changes nothing. | None known. |
| REQ-033-AC3 | Same key with another body is `IDEMPOTENCY_KEY_REUSED`; a distinct command that disagrees with a finished event is `CALLBACK_STATE_CONFLICT`. | None known. |
| REQ-033-AC4 | A timeout keeps the event id, key and body, creates no second row, and a mock n8n that de-duplicates on the key records one delivery. A receipt from before this task cannot satisfy a command without its effect. | **Deferred, live:** that the real workflow de-duplicates on the key. |

## What was implemented

### Rules (`convex/domain/dispatch.ts`, pure)

The limits (batch 10, lease 120 s, 5 attempts, request timeout 10 s, `Retry-After` cap 60 min, sweep 60 s), the status classification (2xx delivered; 408, 425, 429, 500, 502, 503, 504 retryable; everything else permanent), safe failure codes, the backoff schedule and its jitter (FNV-1a of the event id and the attempt, so the same event always waits the same time, and no random source is used), `Retry-After` parsing, the plan after a failed attempt, the failure class derived from a stored code, and the rule for the configured address. No clock, environment, randomness or framework.

### Claim, lease and completion (`convex/automation.ts`, internal)

- `claimBatch` (one transaction): takes at most 10 rows, expired leases first and then due pending rows, and sets each `delivering` with `leaseOwner`, a fresh 64 hex character token (the only use of randomness), a 120 second lease and `attemptCount` + 1. A reclaim keeps the event and the count. A row that had already used its fifth attempt is exhausted with `LEASE_EXPIRED` instead.
- `completeDelivery`: applies a result only if the row is still `delivering` under the same token, otherwise ignores it (the fence). `sent`, `retry` (back to `pending` with a delayed time and no lease, or exhausted on the fifth attempt), `permanent` (exhausted at once) and `unconfigured` (back to `pending`, attempt not counted).
- `sweepOutbox`, run every 60 seconds by `convex/crons.ts`: notices due work (including expired leases) and schedules a dispatch. It changes no row.

### The dispatcher (`convex/automation.ts`, internal action)

`dispatchPending` claims a batch, validates each stored payload with `validateEventPayload` (and checks it is the event the row says it is), signs it, posts it with a 10 second timeout and no redirects, classifies the status and reports each result at once. It schedules the next batch when more is due after a full one. Only the status code and an optional `Retry-After` are read from the answer: the body, headers and exception text are never stored or logged.

**Missing configuration** (choice made here): if `N8N_WEBHOOK_URL` or `LENDLOOP_WEBHOOK_SECRET` is unset, blank or unusable, nothing is sent, and the claimed rows go back to `pending` with the attempt not counted, `lastErrorCode` `DELIVERY_NOT_CONFIGURED` and the next attempt in 5 minutes. A permanent failure was rejected so that a missing setting can never exhaust an event. **Such rows stay `pending` and are not listed by `admin:listDeliveryFailures`** (it lists exhausted events and failure reports); they are visible in the Convex dashboard, each with `lastErrorCode` `DELIVERY_NOT_CONFIGURED`.

**Address rule:** `N8N_WEBHOOK_URL` is the n8n host address: `https`, or `http` for a loopback host only (`localhost`, `127.0.0.0/8`, `[::1]`), with no credentials, query, fragment or other path. Plain `http` to any other host is treated as not configured. The request goes to `<origin>/webhook/lendloop/v1/events`. The full event path as the value is also accepted.

**Secret length:** `LENDLOOP_WEBHOOK_SECRET` must be at least 32 bytes in UTF-8. `readWebhookSecret` returns nothing for a shorter one, and `signAutomationRequest` and the verifier refuse it (`AUTOMATION_NOT_CONFIGURED`), so a short secret is treated as not configured in both directions. The limit counts bytes, not characters.

### The signed callback (`applyEventWriteback`)

**Lease rule** (choice made here): the callback body has no lease token and n8n never holds one, so it is authenticated by its signature and keyed by the event id. It applies to a `pending` or `delivering` row, clears the lease and so fences out a worker still in flight. `sent` finishes the row; `exhausted` gives up; `failed` records the code and, on a `delivering` row, counts as a failed attempt (backoff, or exhausted after the fifth). A finished row is never moved: a distinct disagreeing command is `409 CALLBACK_STATE_CONFLICT`, an agreeing one is accepted, and a `sent` row may learn a provider reference it lacked.

**The callback is not bound to an attempt:** because the body has no lease token or attempt number, a late, different `failed` or `exhausted` callback about an earlier attempt acts on a later attempt that is in flight and fences its worker out (its `sent` result is then ignored). This is pinned by a test. Only a caller holding the signing secret can do it, so the risk is to data integrity and reliability. Binding the callback to an attempt changes the contract shape and is an **accepted v1 limitation and production prerequisite**.

**Old receipts**: receipts written before this task recorded "accepted" and changed nothing. They have no `effectVersion` (new optional field on `automationReceipts`, written for event write-backs only), so a same-key replay applies the command again and then updates the receipt; if the row now contradicts the command the answer is `409 CALLBACK_STATE_CONFLICT` and the receipt is left alone.

**Failure reports** are unchanged: they store ids, class and a stable code against the event id and never change the outbox row. A report for an unknown event is still stored.

### Admin view (`convex/admin.ts`)

`admin:listDeliveryFailures`: admin only (anonymous is `UNAUTHENTICATED`, a signed-in non-admin `FORBIDDEN`), read only, takes no arguments. Returns exhausted events (event id, type, attempt count, safe code, failure class, created and exhausted times, correlation ids from the failure reports) and the failure reports (with the event's type and status when known). Each list is newest first, at most 200 rows, with a `truncated` flag. Exhausted events are ordered by when they were exhausted (index `by_status_updatedAt`; an exhausted row is never changed again, so `updatedAt` is that time), so the 200 row cut keeps the most recently exhausted events. Events waiting with `DELIVERY_NOT_CONFIGURED` are `pending` and are not listed. No payload, recipient, lease token, provider reference or secret. There is no page for it yet.

### Wiring and documents

`vitest.config.mts` and `test:convex` include `tests/dispatch`. [Automation contract](../automation-contract.md) gains the Delivery section; this note, the feature index and the changelog are new or updated.

## Out of scope and known limits

- **Delivery to n8n was verified locally only.** Dispatcher delivery to local n8n 2.50.20 was verified on `c0dbcec`; the tests use a mocked `fetch`, and an earlier live run used a local stand-in receiver (see [Tests and evidence](#tests-and-evidence)). No hosted n8n was used.
- **No n8n workflows in this task**, including the error workflow that reports failures (REQ-032-AC1). The workflow must de-duplicate on the event id or idempotency key, and must send an after-acceptance failure to `/failures`. TASK-WORKFLOWS has since built the three workflows and run them live on `729fe66` (see [TASK-WORKFLOWS](TASK-WORKFLOWS.md)).
- **No in-app recovery of an exhausted event.** It is inspectable in the app and recoverable only by an operator in the Convex dashboard (see REQ-032-AC4 above). An in-app replay would reuse the original event id and idempotency key; it is a new admin power and needs an owner decision.
- **The callback is not bound to an attempt** (see [The signed callback](#the-signed-callback-applyeventwriteback)): an accepted v1 limitation and production prerequisite.
- **Rows waiting with `DELIVERY_NOT_CONFIGURED` are not listed** by the admin query; they are visible in the Convex dashboard only.
- **`sent` means n8n accepted the request** (HTTP 2xx), not that a message reached a person. A later `failed` or `exhausted` callback for a `sent` event is `CALLBACK_STATE_CONFLICT`; the workflow reports such a failure through `/failures`.
- **Retry timing granularity:** a retry is sent at the next 60 second sweep after its wait ends, so up to about a minute late.
- **A row's failure class is derived from its code**, not stored. A retryable code that ran out of attempts is shown as `transient`.
- **Attempts are sequential** (at most 10 requests of 10 seconds in a 120 second lease). A larger batch or longer timeout would need a longer lease.
- **Convex runtime assumptions not checked live:** `crypto.randomUUID`, `AbortController`, `fetch` and `redirect: "manual"` in a Convex action. Whether a `delivering` row with no `leaseExpiresAt` would be claimed depends on how the backend orders a missing value in the index range; no code path writes such a row (every claim sets the lease).
- The admin page does not show the listing yet; only the query exists.
- `README.md` and [security and data minimization](../security-and-data-minimization.md) were not changed here (outside this task's paths); the delivery fields and rules are in the automation contract. The security note's "stored rows" description still holds: rows carry ids, counts, times and stable codes only.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run test:integration`
- `npm run build`

Tests added:

- `tests/dispatch/policy.test.ts`: the limits, the classification table (2xx, each retryable status, a spread of permanent ones, non-integer statuses), safe codes, the backoff schedule and its bounds, determinism and no random source, `Retry-After` (seconds, date, cap, invalid values, only on 429 and 503), the plan after a failure (walk to exhaustion, permanent at once, `Retry-After` never shortens the wait) and the address rule.
- `tests/dispatch/claim.test.ts`: the claim (fields, due and not yet due, terminal rows, tokens, order), the bound of 10 with `moreDue`, expired leases and the boundary instant, reclaim without a new row or a reset count, exhaustion of an unreported fifth attempt, the fence (wrong token, old lease, terminal row, expired but unclaimed, missing row), what each result leaves on the row, and argument validation.
- `tests/dispatch/dispatcher.test.ts`: the request (path, headers, method, no redirect, signal), verification with the contract verifier and refusal for another path, secret or body, the minimal body, every retryable and a spread of permanent statuses, network and timeout errors with no message stored, `Retry-After` handling, the full walk to exhaustion on the fifth attempt with the same event id and key every time, timeout then retry with a de-duplicating mock n8n, a worker that died after sending, invalid and missing stored payloads (not sent, exhausted, neighbours unaffected), missing and unusable configuration (not sent, not counted, not exhausted, recovered after the fix), scheduling of the next batch, and no logging.
- `tests/dispatch/callback.test.ts`: each outcome on pending and delivering rows, fencing of the worker, replay, reuse, terminal conflicts in both directions, the provider reference, simultaneous callbacks, old receipts (applied, up to date, conflict, changed body, other operations) and failure reports linked to the event.
- `tests/dispatch/failures-admin.test.ts`: anonymous, non-admin and forged arguments; the listing's fields, joins, ordering, the 200 row bound and `truncated`; that it only reads.
- `tests/dispatch/dispatch-source.test.ts`: the six internal functions, one environment read, one outbound call, order of validate, sign and send, no body, message or stack read, randomness only in the token, the fence before any write, the cron, the pure rules and the wiring.
- `tests/integration/dispatch/outbound-contract.test.ts` (Node runtime): the outbound request against an independent `node:crypto` HMAC and the verifier, the same logical request on each retry, no signing without a secret, the whole retry schedule and the address rule.
- `tests/integration/dispatch/outbound-edge.test.ts` (Node runtime): every event type sent as its stored minimal payload, the signature binding method, path, event id, time and body, the exact five minute window, and the logical key staying the same between attempts.
- `tests/dispatch/claim-edge.test.ts`, `tests/dispatch/dispatcher-edge.test.ts` and `tests/dispatch/callback-edge.test.ts` (edge cases): two claims never returning the same row, which rows a claim takes, results from a superseded or foreign lease; statuses outside the tables, exhaustion on the fifth failure, `Retry-After` boundaries, the outbound request across retries, the request timeout, stored rows that do not match their payload and missing configuration with several rows; and the callback with a worker in flight, old receipts, failure reports and logging. `callback-edge.test.ts` also pins that the callback is not bound to an attempt: a late, different `failed` or `exhausted` callback acts on the attempt in flight and its worker's `sent` result is then ignored.
- `tests/dispatch/support.ts`: shared fixtures (fixed clock, mock n8n, synthetic outbox rows, internal function helpers; `seedEvent` can set `updatedAt`).
- `tests/domain/dispatch-edge.test.ts`: edge cases for the pure rules (the class of every status from 100 to 599, safe codes, jitter, `Retry-After` parsing, the plan after a failed attempt and more ways for the address to be not configured).
- `tests/admin/delivery-failures-edge.test.ts`: the admin failure list for forged and borderline callers, what an admin sees after real deliveries fail, and the bounds.
- Review fixes: `tests/dispatch/policy.test.ts` (https accepted; http accepted for `localhost`, `127.0.0.0/8` and `[::1]` only; `http://n8n.example`, `http://10.0.0.5` and look-alike hosts refused), `tests/automation/signatures.test.ts` (secrets of 31 and 32 bytes, including multi-byte characters, for reading, signing and verifying), `tests/automation/http.test.ts` and `tests/dispatch/dispatcher.test.ts` (a short secret and a non-loopback `http` address count as not configured), `tests/dispatch/failures-admin.test.ts` (exhausted events ordered by exhaustion time, the 200 row cut, and rows waiting with `DELIVERY_NOT_CONFIGURED` not listed) and `tests/domain/schema.test.ts` (the new `by_status_updatedAt` index).

Changed on purpose (existing tests that described the behaviour this task replaces; no assertion was weakened to make code pass):

- `tests/automation/http.test.ts`: "does not change an outbox row" became "applies a sent outcome to the outbox row and changes nothing else about it".
- `tests/automation/idempotency.test.ts`: "an event that is pending or delivering accepts any outcome" now sends each outcome to its own event, because the first outcome now moves the event to a terminal state.
- `tests/automation/automation-source.test.ts` and `tests/unit/automation-source-boundary.test.ts`: `convex/automation.ts` now holds six internal functions, reads `N8N_WEBHOOK_URL`, makes one outbound request and schedules itself. The rules are narrowed to those exceptions (one named environment variable, one `fetch`, `runAfter` only, no identity, no logging, no delete or replace); the dispatcher checks are in `tests/dispatch/dispatch-source.test.ts`.
- `tests/admin/admin-source.test.ts`: the admin surface gains `listDeliveryFailures` (8 handlers, 5 bounded reads); the outbox may be read but never written by an admin function.

Results: lint, typecheck, unit, Convex, integration and build passed on the reviewed commit (c1533ee) and again on later heads. The review fixes in this note (HTTPS rule, minimum secret length, exhausted ordering and the new tests) are covered by the later runs; the current release verification is in the recorded results of the [README](../../README.md) (`a973859` was an earlier verified head; see [TASK-QUALITY](TASK-QUALITY.md)).

Live local run: on local Convex, against a local stand-in receiver that verified signatures independently, these were checked: a delivery, a 503 retry that then succeeded, a permanent 400 exhausted at attempt 1, and the admin failure list. A later live run against local Convex and n8n 2.50.20 on `c0dbcec` also verified delivery from the dispatcher to n8n, signed duplicate resends, lease recovery after a worker crash (120 s) and exhaustion after five attempts with exponential backoff, inspected through `admin:listDeliveryFailures`.

Not run:

- `npm run validate:workflows` and `npm run test:e2e`: not scripts when this note was written, there were no workflows. Recorded then as not run, not passed. Both scripts exist now (TASK-WORKFLOWS and TASK-QUALITY).
- **Done since (live):** the live check against n8n 2.50.20 on `729fe66` passed 9 of 9, and n8n de-duplicated the repeat of an event (answered `duplicate`). A delivery sent by this dispatcher itself to a running n8n, and static data persistence across an n8n restart, were verified later on local Convex and n8n 2.50.20.
- **Error workflow, done since (live):** the n8n error workflow ran on a real failure and Convex stored its report (permanent `WRITEBACK_REJECTED` with the event id).
- **Done since (live):** the signed callback was exercised live by n8n on `729fe66` (a check with an outbox row that exists: the run succeeded). Retry exhaustion after five attempts and lease recovery were verified live on local Convex and n8n 2.50.20.
- **Deferred:** in-app replay of exhausted events, which needs an owner decision. The Convex dashboard recovery procedure was verified by code inspection against `convex/schema.ts` and `convex/automation.ts`, and has not been run live.

## Follow-ups

- Workflow tasks: the event workflow (de-duplicate on the key, report outcomes to `events/writeback`), the error workflow (report to `failures` with workflow, execution and correlation ids), and the manual check of retry exhaustion against them.
- Owner: decide whether an admin may replay an exhausted event under its original event id and idempotency key, then add it and a page for `listDeliveryFailures`.
- Owner (TASK-QUALITY): decide whether the callback should carry an attempt number or delivery id, so a late callback about an earlier attempt can be ignored.
- Maybe: show events waiting with `DELIVERY_NOT_CONFIGURED` in the admin view.
- Overdue task: reuse the claim and retry rules for reminders if it needs them.
