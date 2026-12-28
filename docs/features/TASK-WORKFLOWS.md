# TASK-WORKFLOWS: The three n8n workflows, their checks and their documentation

## Requirement

- REQ-025: integration requests are signed in both directions, with a replay window and event identity; secrets live only in the environment or the automation credential store; exported workflow JSON contains no credential values or secrets.
- REQ-030: Convex sends a signed, minimal event to the n8n webhook; n8n verifies it before processing and records a mock notification; retryable failures are retried within a bounded policy; permanent and exhausted failures stay visible.
- REQ-031: overdue loans are reminded about once per loan and UTC day; n8n runs on a schedule, asks Convex which loans are overdue, sends the reminder and signs a write-back; a rerun does not create a second record.
- REQ-032: workflow failures reach a dedicated error workflow that reports ids, class and a stable code, with no secrets.
- REQ-033: write-backs are idempotent and a retry after a timeout is safe.
- REQ-041: the required workflow exports are in the repository, importable, free of secrets, and documented.

This task builds the three exports (request notification, daily overdue, error handler), a static check for them, tests that run their Code nodes, and `n8n/README.md`. **It covers only part of these requirements.** The Convex side was built by earlier tasks. What needs a running n8n (import, export, execution, the schedule, the live round trip) is manual evidence for the coordinator and is listed as deferred below; nothing in this note claims it was run.

## Use cases

- A neighbour asks to borrow a tool. Convex posts the signed event. The workflow checks signature, timestamp, event id and schema, answers `200`, records a mock notification for the lender and reports `sent` to Convex, signed.
- A request with a bad signature, a stale or future timestamp, another event id in the header, a changed body, another schema version or an unknown event type is answered with a stable code and does nothing else.
- Convex sends the same event again after a timeout. The workflow answers `200` with `duplicate`, records nothing new and, if the first write-back never got through, sends only the write-back again.
- At 09:00 UTC the overdue workflow asks Convex for the overdue loans page by page, until the cursor is `null`, records a mock reminder for each and reports each outcome. A page that is short or empty but has a cursor does not end the run.
- Someone runs the overdue workflow again the same UTC day. No second reminder is recorded: Convex answers the same write-backs with the stored result.
- Convex is unreachable. Write-backs and queries retry a bounded number of times, never on a 4xx. A 409 on a write-back is final. The run ends as failed and the error workflow reports a sanitized failure.
- The report itself cannot be sent. The error workflow ends as failed, starts nothing, and the failed run stays visible in n8n.

## Acceptance criteria

- REQ-025-AC1: HMAC signature is verified on each inbound integration request.
- REQ-025-AC2: Both directions are signed.
- REQ-025-AC3: Timestamp/replay window and event identity are checked.
- REQ-025-AC4: Secrets exist only in environment variables or n8n credentials.
- REQ-025-AC5: Exported workflow JSON contains no credential values or secrets.
- REQ-030-AC1: Convex creates a durable event/outbox record for each relevant transition.
- REQ-030-AC2: Dispatcher sends a signed, minimal event to the n8n webhook.
- REQ-030-AC3: n8n verifies signature, timestamp, schema and event identity before processing.
- REQ-030-AC4: Workflow routes to the relevant recipient using permitted contact data or emits a logged mock notification.
- REQ-030-AC5: Retryable failures are retried within a bounded policy.
- REQ-030-AC6: Permanent/exhausted failures are visible through an error workflow or durable failure state.
- REQ-031-AC1: n8n schedule runs once daily at the configured timezone/time.
- REQ-031-AC2: It calls a protected Convex HTTP endpoint to obtain only currently overdue, unreturned loans.
- REQ-031-AC3: Each reminder has a deterministic idempotency key.
- REQ-031-AC4: n8n sends the reminder and signs a write-back to Convex.
- REQ-031-AC5: Convex verifies the signature and records the result idempotently.
- REQ-031-AC6: Re-running the workflow does not create duplicate reminder records for the same loan and reminder period.
- REQ-032-AC1: Workflow failures invoke a dedicated error workflow or equivalent durable failure recorder.
- REQ-032-AC2: Error records include workflow/execution correlation IDs, event ID, failure class and timestamp, but not secrets.
- REQ-032-AC3: Retry policy distinguishes transient from permanent failures.
- REQ-032-AC4: Exhausted failures are inspectable and recoverable.
- REQ-032-AC5: No failure is silently discarded.
- REQ-033-AC1: Convex enforces uniqueness/deduplication on event or idempotency key.
- REQ-033-AC2: Repeated identical write-backs return the prior outcome.
- REQ-033-AC3: Conflicting reuse of a key is rejected.
- REQ-033-AC4: Retry after timeout is safe.
- REQ-041-AC1: Required workflow JSON files are present in the app repository.
- REQ-041-AC2: Exports are importable and contain no secrets or populated credentials.
- REQ-041-AC3: Workflow names, purpose and required credential setup are documented.

What this task covers, honestly. "Automated" means a test or script that is part of the checks run on the commit (written here, not run by the author). "Deferred" means it needs a running n8n and is manual evidence.

| Criterion | In this task | Still open |
| --- | --- | --- |
| REQ-025-AC1 | The notification workflow verifies the HMAC (constant time) over the contract message before anything else. Automated: valid, bad, wrong secret, changed body, other path. | **Deferred, live:** the same in n8n 2.50.20 (`$env`, `require('crypto')`, raw body from the webhook). |
| REQ-025-AC2 | All four calls n8n makes (event write-back, reminder write-back, overdue query, failure report) are signed the same way; Convex's own verifier accepts each in the tests. | **Deferred, live:** a real round trip with the deployed secret. |
| REQ-025-AC3 | Window of plus or minus 300 seconds (edges tested), event id header against body, canonical body. | None known. |
| REQ-025-AC4 | The secret and the address are read from `LENDLOOP_WEBHOOK_SECRET` and `LENDLOOP_CONVEX_SITE_URL` only, through `$env`. No credential objects are used. | **Deferred, manual:** that the secret is set in n8n's environment and nowhere else. |
| REQ-025-AC5 | `npm run validate:workflows` fails on secret-looking values, populated Authorization headers, signature values, non-local URLs with credentials, pinned and static data. Automated, including broken copies. | **Deferred, manual:** the same check on an export taken from the real n8n. |
| REQ-030-AC1 | Unchanged (earlier tasks). | None. |
| REQ-030-AC2 | Unchanged on the Convex side. The workflow accepts exactly the event the dispatcher sends (golden vector). | **Deferred, live (DEF-016):** one real signed delivery from Convex to n8n. |
| REQ-030-AC3 | Verification runs before any side effect and in the contract's order; a refusal has a stable code and does no delivery. Event schema is strict. Automated. | **Deferred, live:** the live check against a running n8n. |
| REQ-030-AC4 | A mock notification is recorded (recipient role, event type, event id; no contact data). Nothing is sent. | The record is kept in static data and in the node output; there is deliberately no log line. **Owner decision** whether a log line of event id, type and role is wanted. A real channel needs a signed destination lookup that does not exist. |
| REQ-030-AC5 | Write-back retry: network errors, timeouts, 429 and 500, 502, 503, 504, at most 3 tries; never a 4xx. Automated. | None known. |
| REQ-030-AC6 | A failed write-back ends the run as failed with a stable code; the error workflow reports it to Convex. Automated for the Code nodes. | **Deferred, manual:** that n8n starts the error workflow and what error text it delivers. |
| REQ-031-AC1 | One Schedule Trigger, cron `0 9 * * *`, workflow timezone `UTC`. Checked in the tests and by the validator. | **Deferred, manual:** that it fires at 09:00 UTC in n8n. |
| REQ-031-AC2 | A signed query per page; a new event id each page; a retry resends the same id and body, within 30 minutes; follows `nextCursor` to `null`, including short and empty pages. Automated. | **Deferred, live:** against real Convex data. |
| REQ-031-AC3 | The write-back key is the item's `reminderKey`. | None known. |
| REQ-031-AC4 | A mock reminder, then a signed write-back with `outcome` `sent` (or `failed` with a code). | A real channel is out of scope. |
| REQ-031-AC5 | Unchanged on the Convex side. The workflow sends the same body for the same reminder, so a repeat is a replay. A 409 is final. Automated. | **Deferred, live.** |
| REQ-031-AC6 | The workflow skips an item it already handled and resumes only a write-back that did not get through. Convex enforces one reminder per loan and day. Automated against a mock Convex. | **Deferred, manual:** a rerun of the real workflow on the same UTC day (DEF-020). |
| REQ-032-AC1 | The dedicated error workflow exists and both workflows link to it. Automated (links, loop guard). | **Deferred, manual:** that n8n runs it on a real failure, and the rebinding after an import. |
| REQ-032-AC2 | The report holds workflow id, execution id, event id when known, class, stable code and correlation id; Convex adds the time. Nothing else is copied. Automated, with planted values. | None known. |
| REQ-032-AC3 | Transient and permanent codes are fixed in the sanitizer; the retry rule never retries a 4xx. | None known. |
| REQ-032-AC4 | Inspection is in Convex (`admin:listDeliveryFailures`). | **Recovery is not built** (DEF-019, owner decision); unchanged by this task. |
| REQ-032-AC5 | A failure ends the run as failed and is reported; a failed report ends the error run as failed. | The failed report is visible in n8n only while its execution record exists. |
| REQ-033-AC1..AC4 | Write-backs carry a fixed key and body for the same command, so a retry after a timeout is a replay (tested); no second mock record on a repeat. | **Deferred, live (DEF-016):** that the real workflow de-duplicates on the key across a restart. |
| REQ-041-AC1 | The three files are in `n8n/workflows/`. | None. |
| REQ-041-AC2 | The files are valid JSON in n8n's export format with no secrets (automated). | **Deferred, manual:** import into n8n 2.50.20, export, compare. |
| REQ-041-AC3 | [`n8n/README.md`](../../n8n/README.md): names, purpose, settings, credential setup (none, environment only), import and export, linking. | None. |

## What was implemented

### `n8n/workflows/request-notification.json` (id `LendLoopNotify01`)

Webhook (POST, path `lendloop/v1/events`, response by a Respond node, raw body kept), Verify request, Accepted?, Respond accepted or Respond refused, Mock delivery and write-back. The verification follows the ten ordered checks of the contract and then the event schema (event types, strict keys, status and role per type, derived keys). The accepted request is answered `200` before the mock delivery, so Convex's 10 second timeout is not spent on the write-back. De-duplication is on the event's idempotency key in workflow static data. The write-back is signed to `/api/automation/v1/events/writeback`, three tries at most.

### `n8n/workflows/daily-overdue.json` (id `LendLoopOverdue1`)

Schedule Trigger at 09:00, Start run, Process page, More pages?, Finish run. One Process page call handles one page (query with bounded retry, then each item), so one Code node run stays inside n8n's task time limit, and the loop at the graph level follows the cursor. A time budget of 200 seconds per page leaves undone items as `deferred`, which fails the run visibly. The workflow timeout is 25 minutes, below the 30 minute reservation.

### `n8n/workflows/error-handler.json` (id `LendLoopErrors01`)

Error Trigger, Sanitize failure, Report failure, Stop if not reported. No error workflow of its own.

### Shared Code node block

Code nodes cannot import, so the canonical JSON, the HMAC, the retry classification and the signed POST are one block of text, marked `LENDLOOP-SHARED v1`, copied into each node that needs it (four nodes). A test requires the four copies to be identical and runs the block against the shared golden vectors. Canonical JSON is a line-for-line port of `convex/domain/canonicalJson.ts`; a test compares both implementations on a set of tricky values (code point order, NFC, escapes, integers, lone surrogates, nesting depth, non-plain objects).

### `scripts/validate-workflows.mjs`

`npm run validate:workflows` (static check, exit 1 with a list of problems that name the file and place but never the value) and `npm run test:integration:live` (`--live`, fails clearly if a prerequisite is missing, talks only to a loopback n8n).

### Documents

`n8n/README.md` (new), this note, the feature index, the changelog and the automation contract (it no longer says the workflows are not built).

## Out of scope and known limits

- **Nothing was run by the author.** No shell was available. Every test and check named here was written, not executed. The coordinator runs them and the real n8n steps.
- **Unverified n8n 2.50.20 assumptions** (manual check 2 in `n8n/README.md`): `$env` and `require('crypto')` in the Code node with `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` and `NODE_FUNCTION_ALLOW_BUILTIN=crypto`; the option names `returnFullResponse`, `ignoreHttpStatusErrors` and `disableFollowRedirect` of `this.helpers.httpRequest`; `this.helpers.getBinaryDataBuffer`; the expression form of the Respond to Webhook body and status; the error text n8n hands to the Error Trigger. If one of them differs, the node source is where to change it; the tests show which behaviour is wanted.
- **`N8N_BLOCK_ENV_ACCESS_IN_NODE=false` exposes every environment variable to every Code node on that n8n.** Use an n8n that runs only LendLoop. n8n credentials cannot be used instead, because a Code node cannot read them and the HMAC is computed in the node.
- **Static data is the only durable store available.** It is saved when an execution ends, for production runs only, and is not safe for concurrent executions. Convex remains the authority, so the failure mode of a lost or racing entry is a second mock record, never a second recorded outcome. See `n8n/README.md`.
- **Respond first, deliver after.** The webhook answers `200` after verification and before the mock delivery. Convex marks the event `sent` on that answer. If n8n stops between the answer and the write-back, the event is `sent` in Convex and there is no delivery record; the error workflow reports a failure that n8n survives, not a crash. The alternative (answer last) was rejected because a 10 second dispatcher timeout would then race the write-back retries.
- **A `failed` write-back for an event Convex already marked `sent` is a 409.** The failure is reported through the error workflow to `/failures`, as the contract describes.
- **A run that exceeds its time budget leaves items undone** (fails visibly). Those loans are offered again after their 30 minute reservation.
- **A 409 on a reminder write-back is counted as `conflicts` and does not fail the run** (the reminder already exists). The count is visible only if execution data is saved.
- **Execution data is not saved** for the notification and overdue workflows (the notification run holds a signed request; the overdue run holds tool names and borrower references). Failures are visible in Convex and through the error workflow.
- **The mock notification has no log line.** See REQ-030-AC4 above.
- **No real delivery channel** and no signed destination lookup.
- **The root `README.md` and `.env.example` were not changed** (outside this task's paths). The README script table must gain the two new scripts, and `.env.example` could list `LENDLOOP_LIVE_N8N_URL` (used by the live check only). See Follow-ups.
- **CI is not changed** (outside this task's paths): `npm run validate:workflows` is not in `.github/workflows/ci.yml`.
- **Two rules of the validator have no test case**: a private key block and a web token. A test would have to hold such text literally, and the repository boundary test treats that text in any tracked file as a leaked secret. The validator has a rule for each, but no automated case feeds one to it.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:convex`
- `npm run test:integration`
- `npm run validate:workflows`
- `npm run test:integration:live` (needs a running local n8n and Convex; fails, not skips, without them)
- `npm run build`

Tests added, in `tests/integration/workflows/` (picked up by `test:integration` and `test:unit`):

- `support.ts`: reads the exports, runs a Code node in Node with a mocked n8n context (input items, `$env`, static data, HTTP helper, clock, timers, a `require` that only knows `crypto`), builds signed requests with `node:crypto`, and verifies what a node sent with Convex's own `verifyAutomationRequest`.
- `structure.test.ts`: the three exports and nothing else in the directory; fixed string ids; unique node names; connections; every node reachable; inactive, no static data, pinned data or credentials; settings (no saved data, timeout, UTC); the Webhook node (POST, `lendloop/v1/events`, Respond node, raw body); verification is the first step and delivery is behind the accepted answer; the Schedule Trigger (`0 9 * * *`) and UTC; paging loop; error links in both directions and the loop guard; every Code node compiles, never logs; the four shared blocks are identical; only `$env` and `require('crypto')`; no secret-looking value in the files.
- `golden-vectors.test.ts`: the shared block against `golden-vectors.json` (valid, invalid and non-canonical text, the two signed messages, HMAC test vector from RFC 4231), against Convex's canonicalizer on tricky values, signatures against `node:crypto` and Convex's signer, retry classification, id and configuration rules.
- `request-notification.test.ts`: valid events of each type; both window edges; more than 40 refusals (signature, timestamp, event id, media type, size, encoding, canonical form, schema, role, key) each with its code, status and no side effect; no secret, secret too short, blocked environment, no crypto; duplicates (done, pending write-back, final); the write-back (fields, signature, headers), three tries with the same body, 429 and each retryable 5xx, no retry of any 4xx or of 501, 409 final, resume without a second mock record, failed delivery, bounded and expiring memory.
- `daily-overdue.test.ts`: against a mock Convex: three pages with an empty page that has a cursor; each query a new event id; the cursor sent; retry of a query with the same id and body, five tries, not after 30 minutes, no retry of a 4xx; invalid answers; repeated cursor and page limit; write-back retry and the final 409; failed items; reruns on the same day (skipped, resumed, refused for good, next day, memory expiry); invalid items; the time budget; missing configuration; start and finish.
- `error-handler.test.ts`: sanitizing (allowed keys only, planted headers, signature, payload, message, stack, url and address never copied, every known code and class, unknown messages become `WORKFLOW_ERROR`), a body Convex's parser accepts, one signed report, one try, no throw, stop behaviour.
- `validate-workflows.test.ts`: the validator on the real exports (exit 0) and on more than 30 broken copies (exit non-zero, message, no value printed), and the live script's refusals (no secret, short secret, no address, non-loopback n8n, no n8n running).

Results: **none yet.** The coordinator runs the checks above on the exact commit and the manual steps in `n8n/README.md`, and records the n8n version.

Not run, and why:

- All commands: no shell in this task.
- **Deferred, live:** `npm run test:integration:live` and every manual check in `n8n/README.md` need the pinned n8n 2.50.20, which is installed outside the repository, and a local Convex.
- **Deferred, manual:** the real import, export and round trip, the 09:00 UTC firing, the rebinding of the error workflow link after an import, the execution data and log hygiene, and static data across a restart.
- `npm run test:e2e`: not a script in this repository.

Existing tests the new scripts touch: `tests/unit/repo-boundary.test.ts` requires every script of `package.json` to appear in the root `README.md` ("documents every script from package.json in the README"). The two new scripts are not in the README yet, so that one test fails until the README gains them (see Follow-ups). No assertion was changed.

## Follow-ups

- Coordinator: add `npm run validate:workflows` and `npm run test:integration:live` to the script table in the root `README.md` (required by an existing unit test), and optionally to `.github/workflows/ci.yml` (`validate:workflows` needs no n8n).
- Coordinator: run the checks, then the manual steps in `n8n/README.md` with the pinned n8n, and record the version and results here.
- Owner: whether the mock notification should write a log line (event id, type, role only); whether to build a signed destination lookup for a real channel; replay of exhausted events (unchanged, DEF-019).
- If a Code node in n8n 2.50.20 does not support one of the assumptions above, change the node and keep the tests.
- Update the overdue row in [security and data minimization](../security-and-data-minimization.md) (outside this task's paths; carried from TASK-OVERDUE).
