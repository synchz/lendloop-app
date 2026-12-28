# TASK-CONTRACT: Signed automation contract, canonical JSON and idempotent write-backs

## Requirement

- REQ-023: Convex arguments, HTTP payloads and webhook payloads are validated at runtime; IDs, enums, lengths, dates and transitions are checked; errors leak nothing.
- REQ-024: Public data is tool name and category only; each automation event carries only the fields its workflow needs; logs and workflow data avoid secrets and personal data; the README documents the field-level decisions.
- REQ-025: Integration requests are signed in both directions, with a replay window and event identity; secrets live only in the environment or the automation credential store.
- REQ-033: Write-backs are idempotent: repeated identical commands return the prior outcome, conflicting reuse of a key is refused, and a retry after a timeout is safe.

This task builds the foundation of the contract: the signed versioned HTTP transport, canonical JSON with shared golden vectors, minimal strict payloads, durable receipts and conflict rules for all four inbound paths. **It covers only part of these requirements.** The dispatcher, the overdue selection and the n8n workflows are separate tasks, and several criteria can only be closed there or by live checks; the table in [Acceptance criteria](#acceptance-criteria) says exactly which. It also applies Decision 0012, the pre-delivery pending-request limits.

## Use cases

- The automation service asks `POST /api/automation/v1/overdue/query` for the loans to remind about and gets a valid, empty page (the selection came with the overdue task: since TASK-OVERDUE the page holds the loans to remind about).
- After sending a reminder, the service reports `sent`, `failed` or `skipped` to `reminders/writeback`. If the answer is lost, it sends the same command again and gets the same answer without a second record.
- After delivering an event, the service reports the outcome to `events/writeback`. A command that would move a `sent` or `exhausted` event is refused.
- A workflow that fails reports it to `failures` with ids and a stable code only.
- A request that is unsigned, signed with another key, for another route, too old, from the future, not canonical or outside the schema is refused before anything is read or written, with a stable code and no detail.
- A neighbour cannot hold two overlapping pending requests for one tool, or more than ten pending requests in all. Two neighbours may still ask for the same tool on the same dates.

## Acceptance criteria

- REQ-023-AC1: Convex arguments use runtime validators.
- REQ-023-AC2: HTTP and webhook payloads are schema-validated.
- REQ-023-AC3: IDs, enums, lengths, dates and status transitions are checked.
- REQ-023-AC4: Errors do not expose secrets, stack traces or unnecessary personal data.
- REQ-024-AC1: Public API returns only name and category.
- REQ-024-AC2: Each n8n event includes only fields needed for that workflow.
- REQ-024-AC3: Logs and workflow execution data avoid secrets and unnecessary personal data.
- REQ-024-AC4: README documents field-level decisions.
- REQ-025-AC1: HMAC signature is verified on each inbound integration request.
- REQ-025-AC2: Both directions are signed.
- REQ-025-AC3: Timestamp/replay window and event identity are checked.
- REQ-025-AC4: Secrets exist only in environment variables or n8n credentials.
- REQ-033-AC1: Convex enforces uniqueness/deduplication on event or idempotency key.
- REQ-033-AC2: Repeated identical write-backs return the prior outcome.
- REQ-033-AC3: Conflicting reuse of a key is rejected.
- REQ-033-AC4: Retry after timeout is safe.

What this task covers, honestly:

| Criterion | In this task | Still open elsewhere |
| --- | --- | --- |
| REQ-023-AC1 | The new internal functions have strict runtime validators (no `v.any()`). | Earlier tasks cover the public functions. |
| REQ-023-AC2 | Every inbound body is checked against a strict allowlist schema after the signature and canonical form. | The outbound webhook payload is already validated when the event is built; sending it is the dispatcher task. |
| REQ-023-AC3 | Ids, enums, lengths, dates, character sets and the callback state rules are checked. | Overdue selection rules (overdue task). |
| REQ-023-AC4 | Every response is a stable code only; tests look for echoed input, secrets and traces. | None known. |
| REQ-024-AC1 | Unchanged from the public task; recorded in the data-minimization note. | None. |
| REQ-024-AC2 | The event allowlist is unchanged and the tool name text rule is tighter; inbound bodies carry ids and codes only. | Per-workflow field choice is confirmed when each workflow is built. |
| REQ-024-AC3 | No transport code logs; rows hold ids, codes and times. | Workflow execution data cannot be checked until workflows exist (manual). |
| REQ-024-AC4 | README and [security and data minimization](../security-and-data-minimization.md). | None. |
| REQ-025-AC1 | Every inbound route verifies an HMAC-SHA-256 signature in constant time before any side effect. | Live check with n8n's own runtime (manual). |
| REQ-025-AC2 | The signing function exists and is tested against an independent implementation, and inbound verification is complete. | The outbound sender (dispatcher task) is what makes the second direction real. |
| REQ-025-AC3 | Plus or minus 300 seconds, event id header and body match, canonical form. | None. |
| REQ-025-AC4 | The secret is read only from `LENDLOOP_WEBHOOK_SECRET`; unset or blank fails closed; no key in tests or vectors. | That the n8n export holds credential references only (manual, workflow task). |
| REQ-033-AC1..AC4 | Receipts unique per operation and key, replay, reuse refusal and state conflicts for all three write operations. | Real effects of the event and reminder write-backs (dispatcher and overdue tasks). |

## What was implemented

### Canonical JSON v1 (`convex/domain/canonicalJson.ts`, pure)

`canonicalizeJson(value)` and `parseCanonicalJson(text)`. UTF-8, no byte order mark, no whitespace, keys sorted by code point at every level, strings and keys in NFC (a collision after normalization is refused), RFC 8785 string escaping, safe integers only (no fractions, `NaN`, infinities or negative zero), and no `undefined`, function, symbol, bigint, non-plain object, accessor, symbol key, lone surrogate or nesting beyond 32 levels. `parseCanonicalJson` also refuses text that is valid JSON but not its own canonical form, so the signed bytes are the delivered bytes. Full rules: [automation contract](../automation-contract.md#canonical-json-version-1).

### Signing and verification (`convex/lib/signatures.ts`)

Web Crypto only (`crypto.subtle`), so the same code runs in the Convex runtime and Node 24. `signAutomationRequest` (for the outbound request, and for tests) and `verifyAutomationRequest` (for the inbound routes) implement the headers, the signed message `v1\n<ts>\n<event id>\n<METHOD>\n<path>\n<canonical body>`, the plus or minus 300 second window, constant-time comparison and the ordered checks. `readWebhookSecret` reads `LENDLOOP_WEBHOOK_SECRET` from the environment only and returns nothing when it is unset or blank, which fails every request closed. No function logs.

### Strict payloads and rules (`convex/domain/automationContract.ts`, pure)

Paths, limits, the HTTP status of every response code, and a strict parser for each of the four bodies (unlisted key refused, never dropped; `eventId` and `idempotencyKey` validated separately; outcome-specific field rules). Pure rules for the receipt decision (`first`, `replay`, `reused`), terminal-state conflicts for event write-backs, and reminder write-backs (overdue is derived from the stored end date and the server date; a returned loan is accepted only if its stored `returnedAt` falls on or after the reminder date, in UTC).

### Routes (`convex/http.ts`)

Exactly four `POST` routes: `/api/automation/v1/overdue/query`, `/reminders/writeback`, `/events/writeback` and `/failures`. No `GET` route, no generic webhook. Each verifies the request first, then validates the schema, then calls an internal function, and answers `{ ok, outcome }` or `{ ok: false, code }` with no caching. Any unexpected error is `INTERNAL_ERROR`.

### Durable receipts and conflicts (`convex/schema.ts`, `convex/automation.ts`)

New tables, all with strict validators: `automationReceipts` (index `by_operation_key` on operation and key; stores the SHA-256 of the canonical body, never the body), `overdueReminders` (index `by_request_date`, one reminder per loan per UTC day) and `automationFailures`. The internal mutation `automation:applyCommand` re-parses the command, looks the receipt up, then: first use applies and stores the receipt in one transaction (200); same key and body replays the stored outcome (200) with no second effect; same key with another body is 409 `IDEMPOTENCY_KEY_REUSED`; a distinct command that conflicts with recorded state is 409 `CALLBACK_STATE_CONFLICT` and stores nothing. `automation:overdueQuery` returns the contract page with no items.

### Pending-request limits (Decision 0012, `convex/requests.ts`, `convex/domain/availability.ts`, `convex/domain/catalog.ts`)

`requests:create` reads the caller's own pending requests through the new index `by_borrower_status` (since TASK-QUALITY on `borrowerId`, `status` and `startDate`, so a pending request whose start date is before today, UTC, has expired and counts toward neither check) and refuses `DUPLICATE_PENDING_REQUEST` (same tool, overlapping inclusive range) or `PENDING_REQUEST_LIMIT_REACHED` (already `MAX_PENDING_REQUESTS_PER_BORROWER` = 10). The checks run after the existing ones, so earlier refusals (self-borrow, dates, overlap with an approved loan) keep their codes. Other borrowers' requests are never read. `requests:listMine` and `requests:listIncoming` now read at most `REQUEST_LIST_LIMIT` = 200 rows, newest first, with the same return shape. This answers the TASK-BORROW security review finding SEC-001.

### Event tool name text rule (`convex/domain/events.ts`, `convex/domain/text.ts`)

`validateEventPayload` now refuses control, line separator, lone surrogate and bidirectional characters in `toolName`, the same rule as a listing name (TASK-OUTBOX finding SEC-002). `hasControlCharacter` is exported from `text.ts` for it. Existing names, including emoji sequences with a joiner and a no-break space, are still accepted.

### Test wiring and documents

`package.json` gains `test:integration`; `test:convex` includes `tests/automation`; `vitest.config.mts` includes `tests/integration` and `tests/automation`. Documents: [automation contract](../automation-contract.md), [security and data minimization](../security-and-data-minimization.md) and the README data-minimization section.

## Out of scope and known limits

- **Not applied yet (changed since):** at the time of this task the event write-back validated, receipted and enforced the terminal-state rule, but did not change the outbox row. TASK-DISPATCH replaced `applyEventWriteback`: the write-back now moves the outbox row (see [TASK-DISPATCH](TASK-DISPATCH.md)).
- **Empty overdue page (changed since):** at the time of this task `overdue/query` always answered no items. TASK-OVERDUE fills it: the answer now holds the loans to remind about (see [TASK-OVERDUE](TASK-OVERDUE.md)).
- **Reminder retry policy:** any second reminder for the same loan and day under a new key is `CALLBACK_STATE_CONFLICT`, including after a `failed` one. The overdue task decides whether a failed reminder may be superseded.
- The overdue query had no receipt when this task was written. Since TASK-OVERDUE it is idempotent by event id and keeps a receipt (`overdueQueryReceipts`): a repeat of the same query returns its stored page, for the loans whose reservation that query still holds (see the [automation contract](../automation-contract.md#replay-of-a-query)).
- Only successful (200) outcomes are stored. A refused command is evaluated again when retried.
- Responses are not signed; they travel over TLS and hold only the outcome.
- The secret is one shared value. Rotation changes both sides at once; there is no second accepted secret.
- The `idempotencyKey` is 1 to 200 printable ASCII characters. It is longer than the event id limit so the outbox key (`<event type>:<request id>`) fits.
- Convex has no unique constraint. Uniqueness of a receipt relies on the index read and insert being in one transaction, which Convex serializes by retrying conflicting transactions.
- Signature vectors are checked against an independent implementation (`node:crypto`) at run time and against published primitive test vectors. No literal signature for a full signed message is pinned in the vector file, because it was not generated here; pin one from a reference implementation before the workflow task.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run test:integration`
- `npm run build`

Results are recorded by the checks run on the commit. Tests added or changed:

- `tests/integration/contracts/golden-vectors.json` and `shared-vector-suite.ts`: the shared vectors (canonical forms, invalid values, text that is not canonical, signed message texts, SHA-256 and HMAC primitives) and the checks run against them in every runtime.
- `tests/integration/contracts/canonical-json.test.ts` (Node runtime): the shared suite, every value without a canonical form, integer boundaries, code point ordering, and agreement of the Web Crypto digest and HMAC and of every signed golden message with `node:crypto`.
- `tests/automation/signatures.test.ts` (edge runtime): the shared suite again; secret handling (unset, blank, never in a refusal); exact 300 second window both ways; each malformed header; media types; binding of path, method, timestamp, event id and body; canonical form; encoding and size; the signing function's own refusals.
- `tests/automation/http.test.ts` (edge runtime with convex-test): only four POST routes; a valid request on each; 503 with no secret on every route; each transport defect with its own code and nothing written; strict schemas and forged owner, role, trusted, availability, overdue and contact fields; stable-code-only errors with no echoed input, secret or trace; no personal data in answers.
- `tests/automation/idempotency.test.ts` (edge runtime): the receipt row; replay 200 with no second effect; retry with a new timestamp and signature; simultaneous deliveries; `IDEMPOTENCY_KEY_REUSED` for several kinds of change; `CALLBACK_STATE_CONFLICT` for terminal events and a second reminder on one day; server-derived overdue rules; the internal functions refusing bad arguments themselves.
- `tests/automation/automation-source.test.ts`: four POST routes only, one environment read, no logging, Web Crypto only, internal functions only, no `v.any()`, the wiring of scripts and config.
- `tests/domain/automation-contract.test.ts`, `tests/domain/pending-limits.test.ts`: parsers, receipt decision, state rules, status map, validators mirroring the domain lists, the pending-request rule and the tool name text rule.
- `tests/requests/requests-limits.test.ts` (new): duplicate refusal for each overlap shape, non-overlapping and cross-tool requests allowed, different borrowers allowed, the cap of ten (eleventh refused, declined, returned and approved do not count, a decision frees one place), and lists bounded at 200 with the same row shape.
- Changed on purpose: `tests/requests/requests-negative.test.ts` (the same borrower can no longer hold two identical pending requests; the test now expects `DUPLICATE_PENDING_REQUEST` and no write), `tests/requests/requests-decisions.test.ts` (the concurrent approval test seeds its overlapping pending rows directly, since one borrower can no longer create them; its assertions are unchanged), `tests/domain/errors.test.ts` (the frozen code set gains the new codes; every other assertion is unchanged) and `tests/domain/schema.test.ts` (new tables and the new index; other assertions unchanged).

Not run in this change and still to be recorded:

- **Every check above was written without a shell and has not been run by the author.** The results must come from the verified run on the exact commit.
- **n8n runtime compatibility: done since, live.** On head `729fe66` (n8n 2.50.20, local Convex) n8n's own Code nodes signed and verified as the contract says: the live check passed 9 of 9 scenarios, and Convex accepted n8n's signed write-backs (see [TASK-WORKFLOWS](TASK-WORKFLOWS.md)). A literal signature vector from a reference implementation is still not pinned.
- **Workflow export check: partly done.** The workflows hold no credential references at all (the secret is read from the n8n environment), the validator checks the exports, and an export round trip matched the committed files. Still manual: that the n8n execution data and logs hold no secret or personal data.
- **The deployed secret:** the same value was set in the Convex deployment and in the environment of the n8n process (not an n8n credential) for the live runs, and signed round trips worked (the overdue run recorded 58 reminders). That it is set nowhere else stays a manual check.
- **Deferred: owner approval of contract version 1.**

## Follow-ups

- Dispatcher task: send outbox events with `signAutomationRequest`, apply `events/writeback` to the outbox row, and replace `applyEventWriteback`.
- Overdue task: fill the overdue query, schedule the 09:00 UTC run, decide the retry policy for a failed reminder.
- Workflow tasks: run the golden vectors in n8n, pin a literal signature vector from a reference implementation, and build the exports with credential references only.
- Owner: approve contract version 1.
