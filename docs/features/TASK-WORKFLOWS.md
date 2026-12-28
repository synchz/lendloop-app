# TASK-WORKFLOWS: The three n8n workflows, their checks and their documentation

## Requirement

- REQ-025: integration requests are signed in both directions, with a replay window and event identity; secrets live only in the environment or the automation credential store; exported workflow JSON contains no credential values or secrets.
- REQ-030: Convex sends a signed, minimal event to the n8n webhook; n8n verifies it before processing and records a mock notification; retryable failures are retried within a bounded policy; permanent and exhausted failures stay visible.
- REQ-031: overdue loans are reminded about once per loan and UTC day; n8n runs on a schedule, asks Convex which loans are overdue, sends the reminder and signs a write-back; a rerun does not create a second record.
- REQ-032: workflow failures reach a dedicated error workflow that reports ids, class and a stable code, with no secrets.
- REQ-033: write-backs are idempotent and a retry after a timeout is safe.
- REQ-041: the required workflow exports are in the repository, importable, free of secrets, and documented.

This task builds the three exports (request notification, daily overdue, error handler), a static check for them, tests that run their Code nodes, and `n8n/README.md`. **It covers only part of these requirements.** The Convex side was built by earlier tasks. What needs a running n8n (import, export, execution, the schedule, the live round trip) is manual evidence for the coordinator. The results on head `729fe66` are recorded under Tests and evidence, with what was not run.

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

What this task covers, honestly. "Automated" means a test or script that is part of the checks run on the commit. "Deferred" means it needs a running n8n and is manual evidence. The live results on head `729fe66` are under [Tests and evidence](#tests-and-evidence); the rows below were written before them and the "Still open" column says what the live runs did not cover.

| Criterion | In this task | Still open |
| --- | --- | --- |
| REQ-025-AC1 | The notification workflow verifies the HMAC (constant time) over the contract message before anything else. Automated: valid, bad, wrong secret, changed body, other path. | Live on n8n 2.50.20 (`$env`, `require('crypto')`, raw body from the webhook): the live check passed 9 of 9 on `729fe66`, among them the bad signature and the changed body refusals. |
| REQ-025-AC2 | All four calls n8n makes (event write-back, reminder write-back, overdue query, failure report) are signed the same way; Convex's own verifier accepts each in the tests. | Live on `729fe66`: n8n's signed reminder write-backs (run 218, 58 recorded as sent) and its signed failure report (the stored report of the live check) were accepted by Convex with the deployed secret. A delivery sent by the Convex dispatcher itself was not run (see REQ-030-AC2). |
| REQ-025-AC3 | Window of plus or minus 300 seconds (edges tested), event id header against body, canonical body. | The live stale and future probes passed on `729fe66`. Verification run 2 failed the future probe because the probe sat only 301 seconds out (a test race, not a product defect); the probes now sit 360 seconds out. |
| REQ-025-AC4 | The secret and the address are read from `LENDLOOP_WEBHOOK_SECRET` and `LENDLOOP_CONVEX_SITE_URL` only, through `$env`. No credential objects are used. | **Deferred, manual:** that the secret is set in n8n's environment and nowhere else. |
| REQ-025-AC5 | `npm run validate:workflows` fails on secret-looking values, populated Authorization headers, signature values, non-local URLs with credentials, pinned and static data. Automated, including broken copies. | The export round trip on n8n 2.50.20 matched id, name, nodes, connections, settings and pinData of the committed files for all three workflows. **Still open:** the validator was not run on the files an n8n export writes (an export carries `meta`, which holds an identifier derived from the instance; the validator now rejects an exported `meta` block or `instanceId`). |
| REQ-030-AC1 | Unchanged (earlier tasks). | None. |
| REQ-030-AC2 | Unchanged on the Convex side. The workflow accepts exactly the event the dispatcher sends (golden vector). | **Deferred, live (DEF-016):** one real signed delivery from Convex to n8n. |
| REQ-030-AC3 | Verification runs before any side effect and in the contract's order; a refusal has a stable code and does no delivery. Event schema is strict. Automated. | Live on `729fe66`: the live check passed 9 of 9 scenarios against n8n 2.50.20 (seven refusals, the valid event accepted, the repeat answered `duplicate`). |
| REQ-030-AC4 | A mock notification is recorded (recipient role, event type, event id; no contact data). Nothing is sent. | The record is kept in static data and in the node output; there is deliberately no log line. **Owner decision** whether a log line of event id, type and role is wanted. A real channel needs a signed destination lookup that does not exist. |
| REQ-030-AC5 | Write-back retry: network errors, timeouts, 429 and 500, 502, 503, 504, at most 3 tries; never a 4xx. Automated. | None known. |
| REQ-030-AC6 | A failed write-back ends the run as failed with a stable code (the last node throws, after the delivery node has kept its static data); the error workflow reports it to Convex. Automated for the Code nodes. | n8n starts the error workflow (seen live). On `729fe66` the stored failure report for the valid live event is `permanent`, code `WRITEBACK_REJECTED`, with the event id (after the line suffix fix). |
| REQ-031-AC1 | One Schedule Trigger, cron `0 9 * * *`, workflow timezone `UTC`. Checked in the tests and by the validator. | **Not observed:** the 09:00 UTC firing. The committed schedule is 09:00 UTC; the live runs used a temporary every-minute schedule in the local n8n only. |
| REQ-031-AC2 | A signed query per page; a new event id each page; a retry resends the same id and body, within 30 minutes; follows `nextCursor` to `null`, including short and empty pages. Automated. | Live against real Convex data (run 218): page 1 with 50 items and a cursor, page 2 with 8 items and no cursor. |
| REQ-031-AC3 | The write-back key is the item's `reminderKey`. | None known. |
| REQ-031-AC4 | A mock reminder, then a signed write-back with `outcome` `sent` (or `failed` with a code). | A real channel is out of scope. |
| REQ-031-AC5 | Unchanged on the Convex side. The workflow sends the same body for the same reminder, so a repeat is a replay. A 409 is final; only `CALLBACK_STATE_CONFLICT` is a benign conflict, any other 409 fails the run. Automated. | Live: the 58 write-backs of run 218 were recorded as sent. The 409 paths were not run live. |
| REQ-031-AC6 | The workflow skips an item it already handled and resumes only a write-back that did not get through. An offered item whose record is `final` is counted as failed and fails the run. Convex enforces one reminder per loan and day. Automated against a mock Convex. | Live rerun on the same UTC day (run 219): one empty page, no new row; `overdueReminders` has 61 rows for 2026-12-28, all sent, no duplicate key. |
| REQ-032-AC1 | The dedicated error workflow exists and both workflows link to it. Automated (links, loop guard). | n8n ran the error workflow on a real failure (the valid event of the live check) and Convex stored the report on `729fe66`. **Not run:** the rebinding of the link after an import through the editor. |
| REQ-032-AC2 | The report holds workflow id, execution id, event id when known, class, stable code and correlation id; Convex adds the time. Nothing else is copied. Automated, with planted values. | None known. |
| REQ-032-AC3 | Transient and permanent codes are fixed in the sanitizer; the retry rule never retries a 4xx. | None known. |
| REQ-032-AC4 | Inspection is in Convex (`admin:listDeliveryFailures`). | **Recovery is not built** (DEF-019, owner decision); unchanged by this task. |
| REQ-032-AC5 | A failure ends the run as failed and is reported; a failed report ends the error run as failed. | The failed report is visible in n8n only while its execution record exists. |
| REQ-033-AC1..AC4 | Write-backs carry a fixed key and body for the same command, so a retry after a timeout is a replay (tested); no second mock record on a repeat. | Live on `729fe66`: the repeat of the valid event was answered `duplicate`, and the same-day rerun 219 created no new reminder row. **Not run (DEF-016):** that the workflow de-duplicates on the key across an n8n restart. |
| REQ-041-AC1 | The three files are in `n8n/workflows/`. | None. |
| REQ-041-AC2 | The files are valid JSON in n8n's export format with no secrets (automated). | Imported into n8n 2.50.20 and exported again: id, name, nodes, connections, settings and pinData matched for all three workflows (after the committed daily workflow was imported again). |
| REQ-041-AC3 | [`n8n/README.md`](../../n8n/README.md): names, purpose, settings, credential setup (none, environment only), import and export, linking. | None. |

## What was implemented

### `n8n/workflows/request-notification.json` (id `LendLoopNotify01`)

Webhook (POST, path `lendloop/v1/events`, response by a Respond node, raw body kept), Verify request, Accepted?, Respond accepted or Respond refused, Mock delivery and write-back, Fail if not written back. The delivery node never throws; a failed run is returned as a failure marker and ended, as failed, by the last node (see [the static data defect](#defect-found-in-the-live-check-static-data-of-a-code-node-that-throws-is-lost)). The verification follows the ten ordered checks of the contract and then the event schema (event types, strict keys, status and role per type, derived keys). The accepted request is answered `200` before the mock delivery, so Convex's 10 second timeout is not spent on the write-back. De-duplication is on the event's idempotency key in workflow static data. The write-back is signed to `/api/automation/v1/events/writeback`, three tries at most.

### `n8n/workflows/daily-overdue.json` (id `LendLoopOverdue1`)

Schedule Trigger at 09:00, Start run, Process page, More pages?, Finish run. One Process page call handles one page (query with bounded retry, then each item), so one Code node run stays inside n8n's task time limit, and the loop at the graph level follows the cursor. Every stop of Process page happens before it touches static data, and Finish run never touches it, so a run that ends as failed loses no reminder record (tests pin both). A time budget of 200 seconds per page leaves undone items as `deferred`, which fails the run visibly. The workflow timeout is 25 minutes, below the 30 minute reservation.

### `n8n/workflows/error-handler.json` (id `LendLoopErrors01`)

Error Trigger, Sanitize failure, Report failure, Stop if not reported. No error workflow of its own.

### Shared Code node block

Code nodes cannot import, so the canonical JSON, the HMAC, the retry classification and the signed POST are one block of text, marked `LENDLOOP-SHARED v1`, copied into each node that needs it (four nodes). A test requires the four copies to be identical and runs the block against the shared golden vectors. Canonical JSON is a port of `convex/domain/canonicalJson.ts`, with one deliberate difference: the check that an object is plain does not call `Object.getPrototypeOf` (see [the defect found in the live check](#defect-found-in-the-live-check-the-task-runner-replaces-the-prototype-functions)). A test compares both implementations on a set of tricky values (code point order, NFC, escapes, integers, lone surrogates, nesting depth, non-plain objects).

### Defect found in the live check: the task runner replaces the prototype functions

**What happened.** The live check against local n8n 2.50.20 (the three workflows imported and published, a local anonymous Convex behind it) failed. A correctly signed event with a JSON object body was answered `400 INVALID_PAYLOAD`: the mismatched event id test expected `EVENT_ID_MISMATCH`, the schema version 2 test expected `UNSUPPORTED_VERSION`, the valid event expected `200` with `outcome` `accepted`, and the repeat of the valid event was never answered as a duplicate. Bad signature, stale timestamp, future timestamp, changed body and unknown event type passed, because those are refused before the body is parsed or by a code that the broken step does not change.

**Cause.** The n8n JavaScript task runner wraps every Code node in a sandbox that runs these statements before the node's own code:

```
Object.getPrototypeOf = () => ({})
Reflect.getPrototypeOf = () => ({})
Object.setPrototypeOf = () => false
Reflect.setPrototypeOf = () => false
Object.defineProperty = () => ({})
Object.defineProperties = () => ({})
```

The shared helper block asked `Object.getPrototypeOf(v)` whether an object is plain. Inside n8n the answer is always `{}`, so `canonical()` returned `null` for every object. `parseCanonical` then failed and every signed request was refused with `INVALID_PAYLOAD`. The outgoing calls failed the same way: `canonical(body) === null` gives `SIGNING_FAILED`, so no write-back, query or failure report could be signed. The offline tests ran the node code in plain Node, where `getPrototypeOf` works, so they passed.

**Fix.** The shared block (`LENDLOOP-SHARED v1`, identical in the four Code nodes that carry it) now has `plainObject(v)` and no longer calls any function the runner replaces:

1. `Object.prototype.toString.call(v)` must be `[object Object]`. This refuses a Date, Map, Set, RegExp and Error.
2. The prototype is read through the getter of `Object.prototype.__proto__` (taken from its property descriptor and called on the value), and must be `Object.prototype` or `null`. This refuses a class instance and an object whose prototype is another object, and accepts a null-prototype object. The getter is called directly, so a parsed JSON key named `__proto__` or `constructor` does not hide the real prototype.
3. If that accessor is ever missing, it falls back to the `constructor` property: absent (null-prototype object) or `Object`, and no own `constructor` key. This fails closed. It cannot tell an object whose prototype is another plain object from a plain one, which is the reason the accessor is the first choice.

Every other use of the six replaced functions, and of `Error.captureStackTrace` and `Error.prepareStackTrace`, was searched for in all eight Code nodes. There is none outside the shared block. A test now scans every Code node for those names so one cannot return.

**Regression tests** (`tests/integration/workflows/task-runner-sandbox.test.ts`, described below) run each Code node inside a `node:vm` context whose first statements are the six replacements, the way the task runner runs it. They fail on the previous block and pass with the new one.

**Open.** The tests reproduce the replacements as stated for n8n 2.50.20; they are not n8n itself. The fix still has to be confirmed by running `npm run test:integration:live` against the real n8n, which is the check that found the defect. The check in the block compares prototypes by identity, so it assumes the objects it tests are built in the node's own realm (they are: `JSON.parse` and object literals in the node code). An object handed in from outside the node, from another realm, would be refused.

### Defect found in the live check: static data of a Code node that throws is lost

**What happened.** After the task runner fix, the live check against local n8n 2.50.20 and a local anonymous Convex passed 8 of 9 scenarios, including "valid event is accepted" (`200`, `accepted`). One failed: "the same event again is a duplicate, with no second delivery" (the repeat was not answered as a duplicate within 10 seconds).

The valid event of the live check names a request that Convex does not know. n8n accepts it, Convex refuses the write-back (`404 EVENT_NOT_FOUND`), and the delivery node ended the run with `WRITEBACK_REJECTED <event id>`. The error workflow ran and Convex stored a failure report (an `automationFailures` row, error code `WORKFLOW_ERROR`). That is intended. But the static data of `LendLoopNotify01` was still empty afterwards, so the repeat was treated as new.

When the coordinator sent a signed event whose outbox row exists in Convex (status `sent`), the run succeeded, static data then held the event (write-back done) and one mock record, and the same event sent again was answered `200 {"ok":true,"outcome":"duplicate"}`. So de-duplication works when the run ends well.

**Cause.** The JavaScript task runner of n8n returns the changed static data only when the Code node finishes normally (in `@n8n/task-runner`, `staticData: workflow.staticData.__dataChanged ? workflow.staticData : undefined` is part of the result of a normal finish). **When the Code node throws, its static data changes are lost in n8n 2.50.20.** Every failed notification run ended by throwing in "Mock delivery and write-back" (`WRITEBACK_REJECTED`, `WRITEBACK_CONFLICT`, `WRITEBACK_RETRIES_EXHAUSTED`, `MOCK_DELIVERY_FAILED`, `AUTOMATION_NOT_CONFIGURED`), so the run forgot its event, and a later repeat of the same event was delivered again with a second mock record. The offline tests ran the node in plain Node, where the static data object is shared and a throw loses nothing, so they could not show it.

**Fix.**

1. "Mock delivery and write-back" always finishes normally. It does its work, keeps its static data and returns one item per event. An item of a failed event carries `failure: { code, eventId }`. When the secret or the address is missing it returns the marker for the first event and has stored nothing. The helper `problem()` that built an `Error` is gone; the node has no `throw`.
2. A new last node, "Fail if not written back", throws `<CODE> <event id>` for the first marker. The run still ends as failed and the error workflow still reports it, and the static data of the earlier node is kept. The text keeps the shape the sanitizer reads (a stable code, one space, an id of `[A-Za-z0-9_-]`); a marker of another shape becomes `WORKFLOW_ERROR` and an id of another shape is dropped. The node reads no static data and sends nothing.
3. The overdue workflow was checked the same way. "Process page" throws only before it reads or changes static data (state invalid, page limit, configuration, query refused or out of tries, invalid answer, repeated cursor); after that point a failed item is counted, not thrown. "Finish run" never touches static data. The pages handled before a failure were returned by node runs that finished normally. So nothing recorded is lost, and no node was added. A comment in "Process page" records the rule.
4. `scripts/validate-workflows.mjs` does not pin the node list, so it needed no change for the new node by itself. It gained one rule (the notification workflow's delivery node must not throw, and must be followed by a Code node that throws), with test cases for each way to break it. The checks for a missing or looping error workflow link are unchanged and still have their cases.

**Tests.** Failing first, then the change.

- `request-notification.test.ts`: for each failure code (write-back refused, conflict, retries exhausted, mock delivery failed, not configured) the delivery node returns the marker and does not throw, and the saved static data is what a repeat needs (`final`, `final`, `pending`, forgotten for a failed delivery, nothing for a missing configuration); the next node throws `<CODE> <event id>` and the sanitizer reads it back as the same code and event id; after a refused write-back, Verify request answers the same event as `duplicate`; the same under the task runner's replaced functions; two events in one run (the first fails, the second is still delivered, the run ends with the first failure); no marker on a good run, and the next node passes items on unchanged; the next node touches no static data and sends nothing; codes and ids of another shape are not copied. The existing assertions on the failure texts are unchanged: they now run the delivery node and then the closing node, as the graph does, and the delivery node must not throw.
- `structure.test.ts`: the delivery node feeds "Fail if not written back", which is the last node; only that node of the notification workflow contains a `throw`; the Code node count is 9 (it was 8).
- `daily-overdue.test.ts`: each throwing path of "Process page" leaves seeded static data as it was; "Finish run" leaves it as it was; the reminder records of earlier pages are kept when a later page fails; the records of a run whose items failed are kept.
- `validate-workflows.test.ts`: the validator fails when the delivery node throws, when it or the closing node is missing, when they are not connected, and when the node after the delivery node does not throw.

**Open.**

- The fix was run against n8n afterwards (see Results): the live check passed 9 of 9 scenarios, so n8n does save, when a run ends in a later node that throws, the static data that an earlier node returned, and the repeat is answered `duplicate`. Looking into the n8n database (`n8n/README.md`, manual check 8) has not been done.
- The stored report then had error code `WORKFLOW_ERROR`, not `WRITEBACK_REJECTED`. Cause and fix are in the next section; on head `729fe66` the stored report is permanent `WRITEBACK_REJECTED` with the event id.

### Defect found in the live check: the error text carries a line suffix

**What happened.** The live check after the static data fix passed all 9 scenarios (n8n 2.50.20, local anonymous Convex deployed from commit 3895966). The valid event names a request that Convex does not know, so its write-back is refused and the run fails with `WRITEBACK_REJECTED`; the error workflow reports it. The stored report (`automationFailures`) had error code `WORKFLOW_ERROR`, failure class `unknown` and event id `fail_149`, not `WRITEBACK_REJECTED`, class `permanent` and the event id.

**Cause.** The execution data of the error workflow showed the message of the Error Trigger as `WRITEBACK_REJECTED evt_borrow_request_created_livef5108a976a0d [line 11]`. **n8n 2.50.20 appends ` [line N]` to the message of an error thrown in a Code node.** "Sanitize failure" accepted only an exact code, optionally followed by one id, so it fell back to `WORKFLOW_ERROR`. The offline tests gave it the bare message. This is the finding that `n8n/README.md`, manual check 6, asked to confirm.

**Fix.** The pattern of "Sanitize failure" now takes the known code, optionally one id, and then optionally exactly one suffix: a space, `[line `, one or more digits, `]`. The suffix is dropped. Only a stable code and an id are copied, as before; a message with any other text still becomes `WORKFLOW_ERROR`, class `unknown`, with the event id `fail_<execution id>`. No other node changed.

**Tests** (`error-handler.test.ts`, written before the change to the pattern; they pass in verification run 3 on `729fe66`, see Results):

- the live message gives `WRITEBACK_REJECTED`, class `permanent` and the event id, and the output holds no part of the suffix;
- a code with the suffix and no id; six codes with an id and the suffix (classes kept); several digit counts; the same under the task runner's replaced functions; a report that Convex's failure parser accepts;
- 26 messages that still give `WORKFLOW_ERROR` and drop the event id: text after the suffix, a second suffix, a malformed suffix (no digit, a letter, a sign, a decimal point, another case, an extra space, a missing space, no closing bracket, an extra closing bracket), a suffix before the code or the id, a suffix without a code, an unknown code with the suffix.

**Result.** On head `729fe66` the stored failure report for the valid live event is permanent `WRITEBACK_REJECTED` with the event id.

**Open.** The suffix is the behaviour of n8n 2.50.20. Another version may word it differently; such a message becomes `WORKFLOW_ERROR` (fail closed). The scenarios of the live check do not read the stored report, so repeat the look at `automationFailures` when the n8n version changes (manual check 6).

### Test fix: key order in the two-event test

`request-notification.test.ts`, "marks each job, goes on with the next one, and the run ends with the first failure", listed the remembered keys as created, then approved, but compared them with `.sort()`, which puts `k:borrow_request.approved:k17abc` first. The node was right (both events are remembered); the expected list was in the wrong order. Only the order of the expected list changed; both keys are still required.

### `scripts/validate-workflows.mjs`

`npm run validate:workflows` (static check, exit 1 with a list of problems that name the file and place but never the value) and `npm run test:integration:live` (`--live`, fails clearly if a prerequisite is missing, talks only to a loopback n8n).

### Documents

`n8n/README.md` (new), this note, the feature index, the changelog and the automation contract (it no longer says the workflows are not built).

## Out of scope and known limits

- **The author had no shell.** The checks and the live runs were done by the coordinator; the results are under [Tests and evidence](#tests-and-evidence). The changes made after the review of `729fe66` (the live script probes, the two overdue rules, the documents) were written without a shell and have not been run; they need the checks again on their own head.
- **Unverified n8n 2.50.20 assumptions** (manual check 2 in `n8n/README.md`): `$env` and `require('crypto')` in the Code node with `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` and `NODE_FUNCTION_ALLOW_BUILTIN=crypto`; the option names `returnFullResponse`, `ignoreHttpStatusErrors` and `disableFollowRedirect` of `this.helpers.httpRequest`; `this.helpers.getBinaryDataBuffer`; the expression form of the Respond to Webhook body and status. (The error text n8n hands to the Error Trigger is no longer an assumption: it carries a ` [line N]` suffix, which the sanitizer now accepts.) If one of them differs, the node source is where to change it; the tests show which behaviour is wanted.
- **`N8N_BLOCK_ENV_ACCESS_IN_NODE=false` exposes every environment variable to every Code node on that n8n.** Use an n8n that runs only LendLoop. n8n credentials cannot be used instead, because a Code node cannot read them and the HMAC is computed in the node.
- **Static data is the only durable store available.** It is saved when an execution ends, for production runs only, and is not safe for concurrent executions. The static data changes of a Code node that throws are lost in n8n 2.50.20, so a node that changes static data must finish normally (see the defect above). Convex remains the authority, so the failure mode of a lost or racing entry is a second mock record, never a second recorded outcome. See `n8n/README.md`.
- **Respond first, deliver after.** The webhook answers `200` after verification and before the mock delivery. Convex marks the event `sent` on that answer. If n8n stops between the answer and the write-back, the event is `sent` in Convex and there is no delivery record; the error workflow reports a failure that n8n survives, not a crash. The alternative (answer last) was rejected because a 10 second dispatcher timeout would then race the write-back retries.
- **A `failed` write-back for an event Convex already marked `sent` is a 409.** The failure is reported through the error workflow to `/failures`, as the contract describes.
- **A run that exceeds its time budget leaves items undone** (fails visibly). Those loans are offered again after their 30 minute reservation.
- **Only a 409 `CALLBACK_STATE_CONFLICT` on a reminder write-back is counted as `conflicts` and does not fail the run** (the reminder already exists). Any other 409, for example `IDEMPOTENCY_KEY_REUSED`, is counted as failed and the run ends as failed and is reported. The conflict count is visible only if execution data is saved.
- **A reminder whose write-back was refused for good fails every later run that is offered it.** The record is kept as `final` for three days and an offered item with a `final` record is counted as failed, so the run ends as failed with `REMINDER_RUN_INCOMPLETE` instead of succeeding silently. A record that is done is a duplicate and does not fail the run.
- **Execution data is not saved** for the notification and overdue workflows (the notification run holds a signed request; the overdue run holds tool names and borrower references). Failures are visible in Convex and through the error workflow.
- **The mock notification has no log line.** See REQ-030-AC4 above.
- **No real delivery channel** and no signed destination lookup.
- **The root `README.md` is changed in this task** (it is in the task's paths, and holds the two new scripts). `.env.example` is outside this task's paths and was not changed; it could list `LENDLOOP_LIVE_N8N_URL` (used by the live check only). See Follow-ups.
- **CI is not changed** (outside this task's paths): `npm run validate:workflows` is not in `.github/workflows/ci.yml`.
- **Static data de-duplication is for the mock channel only.** The notification and reminder memory in n8n only avoids a second mock record. A real channel would need its own idempotency at the provider, because that memory is lost with a fresh n8n database and is not safe for concurrent runs. Convex stays the authority for one outcome per event and one reminder per loan and day.
- **Answer first, deliver after.** n8n answers `200` before the mock delivery, so Convex marks the event `sent` on that answer (see "Respond first, deliver after" above).
- **One 09:00 UTC trigger and no catch-up run.** If n8n is down at 09:00 UTC, nothing starts a run for that day, and nothing runs a missed day later. Loans reserved by a run that did not finish are offered again after 30 minutes, but only if something asks (a manual run). The next day's run reminds about every loan that is overdue then.
- **`N8N_BLOCK_ENV_ACCESS_IN_NODE=false` lets every Code node read the environment** of that n8n (see the known limit above).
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

- `support.ts`: reads the exports, runs a Code node in Node with a mocked n8n context (input items, `$env`, static data, HTTP helper, clock, timers, a `require` that only knows `crypto`), builds signed requests with `node:crypto`, and verifies what a node sent with Convex's own `verifyAutomationRequest`. With the option `taskRunner: true` the node runs in a separate `node:vm` context, after the six replacements the n8n task runner applies (`TASK_RUNNER_OVERRIDES`), so they never touch the test process.
- `task-runner-sandbox.test.ts`: the regression tests for the defect above. The harness itself (the replacements apply inside the node and not in the test process); a scan that no Code node uses a replaced function; the shared canonical form in plain Node and under the task runner (plain, null-prototype, parsed `constructor` and `__proto__` keys accepted; Map, Set, RegExp, Error, Date, class instance, object with another object as prototype refused; the fallback without the `__proto__` accessor); a copy of the block with the old prototype check, which refuses every object under the task runner and works in plain Node (this shows the defect); the notification workflow under the task runner (valid signed event accepted, each event type, `EVENT_ID_MISMATCH`, `UNSUPPORTED_VERSION`, unknown field, body not in canonical form, bad signature, stale and future timestamp, delivery with a signed write-back that Convex's verifier accepts, and the same event again answered as `duplicate`); the overdue workflow (signed query and signed reminder write-back accepted by the verifier, run finished); the error handler (sanitized report built and sent signed).
- `structure.test.ts`: the three exports and nothing else in the directory; fixed string ids; unique node names; connections; every node reachable; inactive, no static data, pinned data or credentials; settings (no saved data, timeout, UTC); the Webhook node (POST, `lendloop/v1/events`, Respond node, raw body); verification is the first step and delivery is behind the accepted answer; the Schedule Trigger (`0 9 * * *`) and UTC; paging loop; error links in both directions and the loop guard; every Code node compiles, never logs; the four shared blocks are identical; only `$env` and `require('crypto')`; no secret-looking value in the files.
- `golden-vectors.test.ts`: the shared block against `golden-vectors.json` (valid, invalid and non-canonical text, the two signed messages, HMAC test vector from RFC 4231), against Convex's canonicalizer on tricky values, signatures against `node:crypto` and Convex's signer, retry classification, id and configuration rules.
- `request-notification.test.ts`: valid events of each type; both window edges; more than 40 refusals (signature, timestamp, event id, media type, size, encoding, canonical form, schema, role, key) each with its code, status and no side effect; no secret, secret too short, blocked environment, no crypto; duplicates (done, pending write-back, final); the write-back (fields, signature, headers), three tries with the same body, 429 and each retryable 5xx, no retry of any 4xx or of 501, 409 final, resume without a second mock record, failed delivery, bounded and expiring memory.
- `daily-overdue.test.ts`: against a mock Convex: three pages with an empty page that has a cursor; each query a new event id; the cursor sent; retry of a query with the same id and body, five tries, not after 30 minutes, no retry of a 4xx; invalid answers; repeated cursor and page limit; write-back retry and the final 409 (only `CALLBACK_STATE_CONFLICT` is benign; `IDEMPOTENCY_KEY_REUSED`, another code, no code and no body fail the run); failed items; reruns on the same day (skipped, resumed, refused for good and failed again on the later run, a 409 that is not benign and failed again, a done record counted as a duplicate, next day, memory expiry); the same in `overdue-boundaries.test.ts`; invalid items; the time budget; missing configuration; start and finish.
- `error-handler.test.ts`: sanitizing (allowed keys only, planted headers, signature, payload, message, stack, url and address never copied, every known code and class, unknown messages become `WORKFLOW_ERROR`, the ` [line N]` suffix that n8n 2.50.20 appends is accepted and dropped and any other extra text is refused), a body Convex's parser accepts, one signed report, one try, no throw, stop behaviour.
- Static data defect tests: see the list under the defect above (`request-notification.test.ts`, `structure.test.ts`, `daily-overdue.test.ts`, `validate-workflows.test.ts`).
- `validate-workflows.test.ts`: the validator on the real exports (exit 0) and on more than 30 broken copies (exit non-zero, message, no value printed), and the live script's refusals (no secret, short secret, no address, non-loopback n8n, no n8n running).

Results. The author had no shell; the results below are the coordinator's, on the heads named.

**Head `729fe66` (verification runs, n8n 2.50.20, local Convex):**

- Run 1: the live check did not run, because `LENDLOOP_WEBHOOK_SECRET` was not set.
- Run 2: the live check failed 2 of 9 scenarios. The future timestamp probe sat 301 seconds ahead; when a wall-clock second passed before n8n checked it, the difference was exactly 300 and the request was correctly accepted. The accepted request was a real delivery of the event that the valid scenario then sent, so the valid event came back as `duplicate`. A test defect, not a product defect. Fixed after this head: the probes sit 360 seconds outside the window and every negative scenario is its own event.
- Run 3: all eight checks passed (lint, typecheck, integration 2004 tests, workflow validator, live check, unit 5496 tests, Convex 2986 tests, build). The repository boundary test, which needs every script in the root `README.md`, passes.
- Live check at 15:39 IST: **9 of 9** scenarios. The stored failure report for the valid event is permanent `WRITEBACK_REJECTED` with the event id.
- Daily overdue workflow, run live in local n8n 2.50.20 with a temporary every-minute schedule set in the local n8n only (the committed schedule is 09:00 UTC, and the 09:00 UTC firing itself was not observed): run 218 at 15:54 IST fetched page 1 with 50 items and a cursor, then page 2 with 8 items and no cursor, and 58 loans were recorded as sent. The same-day rerun 219 at 15:55 IST fetched one empty page and created no new reminder row. `overdueReminders` holds 61 rows for 2026-12-28, all sent, with no duplicate key.
- Export round trip: after the committed daily workflow was imported again, id, name, nodes, connections, settings and pinData matched for all three workflows.

**Not run:** static data across an n8n restart; a delivery sent by the Convex dispatcher itself (the live check signs its own events); error link rebinding after an import through the editor; the 09:00 UTC firing.

**Earlier live checks (history):**

- Live check on the first version (n8n 2.50.20, local anonymous Convex): failed on four cases (mismatched event id, other schema version, valid event, the same event again), caused by the task runner defect.
- Live check on the task runner fix (n8n 2.50.20, local anonymous Convex): **8 of 9 scenarios passed**, including "valid event is accepted" (`200`, `accepted`). Failed: "the same event again is a duplicate, with no second delivery". Cause: the static data of a Code node that throws is lost (see the static data defect). With a signed event whose outbox row exists in Convex, the run succeeded, static data held the event and one mock record, and the same event sent again was answered `200 {"ok":true,"outcome":"duplicate"}`.
- Live check on the static data fix (n8n 2.50.20, local anonymous Convex deployed from commit 3895966): **9 of 9 scenarios passed** (`npm run test:integration:live`), including the repeat of the valid event, answered `duplicate`. The stored failure report for the valid event had error code `WORKFLOW_ERROR`, class `unknown` and event id `fail_149`, because of the line suffix (see its defect above).
- Live check on the sanitizer fix: the 9 of 9 result at 15:39 IST on `729fe66` is the one with the sanitizer fix, and the stored report is permanent `WRITEBACK_REJECTED` with the event id. The scenarios themselves do not read the report; it was read in Convex.

The changes after the review of `729fe66` (live script probes and request ids, the two overdue rules, the documents) need the checks again on the head that carries them, and the live check once more.

Not run, and why:

- The checks on the head that carries the changes made after the review of `729fe66`: the author had no shell.
- **Not run live:** static data across an n8n restart, a delivery sent by the Convex dispatcher itself, error link rebinding after an import through the editor, the 09:00 UTC firing, the execution data and log half of manual check 5 (no secret, signature, payload or address in the n8n execution data or logs), and the 409 and `final` paths of the overdue workflow. The other half of manual check 5 was done: the stored failure report on `729fe66` holds only the event id, the class `permanent` and the stable code `WRITEBACK_REJECTED`.
- `npm run test:e2e`: not a script when this note was written; it is one since TASK-QUALITY (browser journeys that need no sign-in), and does not cover n8n.

Existing tests the new scripts touch: `tests/unit/repo-boundary.test.ts` requires every script of `package.json` to appear in the root `README.md`. The root `README.md` now lists both new scripts, and the unit check passed in verification run 3 on `729fe66`. No assertion was changed.

## Follow-ups

- Coordinator: optionally add `npm run validate:workflows` to `.github/workflows/ci.yml` (it needs no n8n). The root `README.md` already lists both scripts.
- Coordinator: run the checks on the head with the post-review changes, run the live check again, and run the manual steps that are still open in `n8n/README.md` (static data across a restart, a dispatcher delivery, error link rebinding after an editor import, the 09:00 UTC firing).
- Owner: whether the mock notification should write a log line (event id, type, role only); whether to build a signed destination lookup for a real channel; replay of exhausted events (unchanged, DEF-019).
- If a Code node in n8n 2.50.20 does not support one of the assumptions above, change the node and keep the tests.
- Update the overdue row in [security and data minimization](../security-and-data-minimization.md) (outside this task's paths; carried from TASK-OVERDUE).
