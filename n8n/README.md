# n8n workflows

Three workflows connect LendLoop to self-hosted n8n. Convex stays authoritative: n8n never decides who owns a tool, who is overdue or what state a request is in. It receives signed events, asks signed questions, sends mock notifications and reminders, and reports the outcome back, signed.

The exports are in [`workflows/`](workflows). They hold no secrets, no credentials, no pinned or static data and no addresses. The contract they follow (headers, canonical JSON, endpoints, receipts and conflicts) is in the [automation contract](../docs/automation-contract.md).

## The workflows

| File | Name | Id | What it does |
| --- | --- | --- | --- |
| `request-notification.json` | LendLoop request notification | `LendLoopNotify01` | Receives the signed event Convex sends when a borrow request changes state, checks it, records a mock notification and writes the outcome back. |
| `daily-overdue.json` | LendLoop daily overdue reminders | `LendLoopOverdue1` | At 09:00 UTC every day asks Convex which loans are overdue, records a mock reminder for each and writes each outcome back. |
| `error-handler.json` | LendLoop error handler | `LendLoopErrors01` | Runs when one of the other two fails. Keeps only a stable code, a class and ids, and reports them to Convex. |

The ids are fixed strings so the links between the workflows are in the files (see [Linking the error workflow](#linking-the-error-workflow)).

### Request notification

```
Webhook (POST /webhook/lendloop/v1/events)
  -> Verify request (Code)
  -> Accepted? (If)
       yes -> Respond accepted (200) -> Mock delivery and write-back (Code)
       no  -> Respond refused (the status and code from the check)
```

- **Verify request** runs before anything else and has no side effect. In the order the contract fixes: the secret is configured; media type; body at most 16384 bytes; header formats and signature version; body is valid UTF-8; `X-LendLoop-Timestamp` within plus or minus 300 seconds; the HMAC-SHA-256 signature, compared in constant time, over `v1\n<timestamp>\n<event id>\nPOST\n/webhook/lendloop/v1/events\n<canonical JSON>`; the body is already canonical JSON; the body's `eventId` equals `X-LendLoop-Event-Id`; the body is the event schema (`schemaVersion` 1, the four event types, no unlisted key, recipient role and request status that match the event type, and an idempotency key and event id derived from the type and request id). A refusal is `{ "ok": false, "code": "<CODE>" }` with the status Convex uses for the same code, and nothing is delivered or stored.
- **Respond accepted** answers `200 { "ok": true, "outcome": "accepted" }`, or `"duplicate"` for an event that was already handled. It runs only after verification passed.
- **Mock delivery and write-back** records one mock notification (recipient role, event type, event id; no contact data, nothing is sent), remembers the event's idempotency key, then sends the signed write-back `POST /api/automation/v1/events/writeback` with `outcome` `sent`, or `failed` with `errorCode` `MOCK_DELIVERY_FAILED`. The command key is `wb:<event id>:<outcome>`, so every retry sends the same body.

### Daily overdue

```
Every day 09:00 UTC (Schedule Trigger, cron "0 9 * * *", workflow timezone UTC)
  -> Start run (Code)
  -> Process page (Code) -> More pages? (If) -- yes --> Process page
                                             -- no  --> Finish run (Code)
```

- **Process page** sends one signed `POST /api/automation/v1/overdue/query` `{ schemaVersion, eventId, limit: 50, cursor? }`. Each query, that is each page, gets a **new event id** (`ovq-<run id>-p<page>`); never a fixed per-day id. A retry of the same query resends the same event id and body, and Convex answers with the stored page. A query is retried only within 30 minutes of its first try (and in practice within the 200 second budget of the node).
- Every item must have exactly the five contract fields, and its `reminderKey` must be `<requestId>:<reminderDateUtc>`; any other item is not sent and fails the run. The key is checked against what the workflow remembers **before** anything is recorded: an item that was already handled is skipped, an item whose write-back did not get through is resumed (no second mock reminder).
- The write-back is `POST /api/automation/v1/reminders/writeback` `{ schemaVersion, eventId, idempotencyKey: reminderKey, requestId, reminderDateUtc, outcome, errorCode? }`. Its `eventId` is derived from the reminder key (`rem_<requestId>_<date>`), so a repeat of it is the same body and Convex replays the stored result.
- **More pages?** follows `nextCursor` until it is `null`. A short or empty page that still carries a cursor is not the end. A cursor that comes back unchanged stops the run (`OVERDUE_CURSOR_REPEATED`), and so does a run of more than 200 pages.
- **Finish run** ends the run as failed (`REMINDER_RUN_INCOMPLETE`) if any item failed, was invalid or was left undone for lack of time, so the error workflow reports it.

### Error handler

```
Error Trigger -> Sanitize failure -> Report failure -> Stop if not reported
```

- **Sanitize failure** keeps workflow id, execution id, the event id if the failure named one, a failure class (`transient`, `permanent`, `unknown`), a stable error code and a correlation id. It drops headers, signatures, payloads, messages, stack traces, urls and addresses. The error message is read only if it is exactly one of the workflow's own codes (optionally followed by one id); any other message becomes `WORKFLOW_ERROR` with class `unknown`.
- **Report failure** sends one signed `POST /api/automation/v1/failures`. It never throws and does not retry.
- **Stop if not reported** ends the run quietly after a report, and fails the run (`REPORT_FAILED`) if there was none, so the problem stays visible in n8n.
- **Loop guard.** The error workflow has no error workflow of its own, no node that starts a workflow, and its only trigger is the Error Trigger. A failure in it starts nothing.

Stable failure codes: `WRITEBACK_RETRIES_EXHAUSTED`, `OVERDUE_QUERY_RETRIES_EXHAUSTED` (transient); `WRITEBACK_REJECTED`, `WRITEBACK_CONFLICT`, `MOCK_DELIVERY_FAILED`, `OVERDUE_QUERY_REJECTED`, `OVERDUE_RESPONSE_INVALID`, `OVERDUE_CURSOR_REPEATED`, `OVERDUE_PAGE_LIMIT`, `OVERDUE_STATE_INVALID`, `AUTOMATION_NOT_CONFIGURED` (permanent); `REMINDER_RUN_INCOMPLETE`, `WORKFLOW_ERROR` (unknown).

## Required n8n settings

The Code nodes read the secret and the Convex address from n8n environment variables and sign with Node's `crypto`. Both need an explicit setting in n8n 2.

| Setting (n8n process) | Value | Why |
| --- | --- | --- |
| `LENDLOOP_WEBHOOK_SECRET` | the shared signing secret, at least 32 bytes | Signs and verifies in both directions. Same value as in the Convex deployment. A shorter, blank or missing value makes every request fail closed. |
| `LENDLOOP_CONVEX_SITE_URL` | the Convex HTTP actions address, `https`, or `http` for a loopback host only | Where write-backs, queries and failure reports go. No path, query or credentials. |
| `N8N_BLOCK_ENV_ACCESS_IN_NODE` | `false` | n8n 2 blocks `$env` in Code nodes by default. Without this the secret cannot be read and every request is refused with `AUTOMATION_NOT_CONFIGURED`. |
| `NODE_FUNCTION_ALLOW_BUILTIN` | `crypto` | Lets a Code node use `require('crypto')` for HMAC-SHA-256. No other module is used. If n8n runs its code in an external task runner, set it (and the two variables above) for that runner as well. |
| `N8N_RUNNERS_TASK_TIMEOUT` | at least `300` (seconds) | One page of the overdue run has a time budget of 200 seconds. |
| `GENERIC_TIMEZONE` and `TZ` | `UTC` | The workflows also set their own timezone to UTC, so the schedule is 09:00 UTC. |
| `WEBHOOK_URL` | the public base address of this n8n | The Convex setting `N8N_WEBHOOK_URL` must be this n8n's origin (`https`, or `http` for loopback). |

Setting `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` lets every Code node on that n8n read every environment variable. Use an n8n instance for LendLoop alone, and pass it only the variables it needs. Secret values go in the environment or a secret store of the host; never in the exports, in `.env.example` or in the repository. The variable names are in `.env.example`.

**No n8n credentials are used.** The exports hold no credential references, because Code nodes cannot read n8n credentials and the signature is computed in the node. Required credential setup is therefore the environment above, and nothing else.

## Webhook and endpoints

| Direction | Method and path | Signed with |
| --- | --- | --- |
| Convex to n8n | `POST <n8n>/webhook/lendloop/v1/events` | `signAutomationRequest`, path `/webhook/lendloop/v1/events` |
| n8n to Convex | `POST <convex site>/api/automation/v1/overdue/query` | path `/api/automation/v1/overdue/query` |
| n8n to Convex | `POST <convex site>/api/automation/v1/reminders/writeback` | path `/api/automation/v1/reminders/writeback` |
| n8n to Convex | `POST <convex site>/api/automation/v1/events/writeback` | path `/api/automation/v1/events/writeback` |
| n8n to Convex | `POST <convex site>/api/automation/v1/failures` | path `/api/automation/v1/failures` |

Only the production webhook address (`/webhook/...`, workflow active) is used. The test address (`/webhook-test/...`) does not keep static data and is not part of the contract.

## Import and export

n8n is installed outside this repository (the pinned version is recorded with the evidence of each run). Commands run on the host of n8n, from the repository root:

```bash
# Import. The error handler first, so the other two can link to it.
n8n import:workflow --input=n8n/workflows/error-handler.json
n8n import:workflow --input=n8n/workflows/request-notification.json
n8n import:workflow --input=n8n/workflows/daily-overdue.json

# Activate (the exports are inactive). Use the editor, or the CLI command of your n8n version
# (see `n8n --help`); restart n8n after a CLI change so the webhook and the schedule register.

# Export after a change made in the editor.
n8n export:workflow --id=LendLoopErrors01   --pretty --output=n8n/workflows/error-handler.json
n8n export:workflow --id=LendLoopNotify01   --pretty --output=n8n/workflows/request-notification.json
n8n export:workflow --id=LendLoopOverdue1   --pretty --output=n8n/workflows/daily-overdue.json
```

An export from n8n carries more than the committed files hold. Before committing it, remove `meta` (it holds an identifier derived from the instance), `staticData` (the remembered keys) and `pinData`, and set `active` to `false`. Then run `npm run validate:workflows`: it fails on a secret-looking value, a populated Authorization header, a signature value, a URL with credentials for a non-local host, pinned or static data, a changed webhook path, a schedule that is not 09:00 UTC, a missing or looping error workflow link, and a Code node that does not compile.

## Linking the error workflow

`settings.errorWorkflow` in the notification and overdue exports is `LendLoopErrors01`, the id of the error handler. The handler has no such setting.

Ids can change on import. The CLI keeps the id in the file (and overwrites a workflow that has the same id). Importing through the editor, or into an instance that already uses the id, can give a workflow a new one, and then the link points at nothing. To bind it again:

1. In n8n open the error handler and note its id (in the address of the editor).
2. Open each of the other two workflows, then **Settings**, then **Error workflow**, and choose **LendLoop error handler**.
3. Export the two workflows again, so `settings.errorWorkflow` in the files holds the new id, and keep the three ids distinct. `npm run validate:workflows` checks that the two links equal the handler's id and that the handler has no link.

Do not select the handler as the error workflow of itself or of anything it starts.

## Mock behaviour

Nothing is sent to a person. The "delivery" of a notification is a record: the recipient role, the event type and the event id, kept in the workflow's static data (the last 50). The "delivery" of a reminder is a record of the reminder key and a time. Neither holds a name, an address, a user reference, a tool name or a date. There is no console logging in any Code node by design (no data in logs). To watch a run, enable saving of execution data for it in n8n for a short time; the output of the delivery nodes is the event id, the outcome and the number of tries. A real channel would replace the mock step and look up contact details through a signed endpoint that returns only the one destination needed; that endpoint does not exist yet.

## Retry and recovery

| Where | Retries | Never retried |
| --- | --- | --- |
| Write-back of an event, and of a reminder | A network error, a timeout (10 seconds per request), 429 and 500, 502, 503, 504, at most 3 tries, waits 2 s and 10 s (reminders 1 s and 4 s). Same event id, key and body each time; a fresh timestamp and signature. | Every other status, in particular every 4xx. A **409** (`CALLBACK_STATE_CONFLICT`, `IDEMPOTENCY_KEY_REUSED`) is final. |
| Overdue query | The same, at most 5 tries, waits 2 s, 5 s, 15 s and 45 s, and only within 30 minutes of the first try. The same event id and body each time. | Every 4xx, including 409. |
| Failure report | None. One try. | |

What happens after the last try:

- **Event write-back not delivered** (`WRITEBACK_RETRIES_EXHAUSTED`): the run fails and is reported. The event stays remembered as "delivered, write-back pending". Convex has already marked the event `sent` when it got the webhook answer, so the write-back mainly adds the outcome. A later repeat of the same event (a lost answer) resumes only the write-back, without a second mock notification.
- **Event write-back refused** (4xx): the run fails with `WRITEBACK_REJECTED`, or `WRITEBACK_CONFLICT` for a 409, and is reported. It is not retried and not repeated. A `failed` write-back for an event that Convex already marked `sent` is a 409; that is how a delivery failure after acceptance reaches the failure report.
- **Reminder write-back not delivered:** the item is counted as failed, the other items go on, and the run ends as failed (`REMINDER_RUN_INCOMPLETE`). Convex reserved the loan for 30 minutes. After that a new query offers it again; the workflow then resumes only the write-back. A reminder is recorded once per loan and UTC day by Convex.
- **Rerun on the same UTC day:** every reminder write-back has the same key and body as before, so Convex replays its stored result and creates no second record. Loans that already have an outcome today are not offered at all.

A failed reminder counts as that day's reminder and is offered again the next day (see the [automation contract](../docs/automation-contract.md#a-failed-reminder)).

## What the workflows remember

The notification workflow keeps, in workflow static data, one entry per event idempotency key (event id, time, write-back state) and the last 50 mock records. The overdue workflow keeps one entry per reminder key (time, write-back state) and the last 50 mock reminders. Entries older than 30 days (events) or 3 days (reminders) are dropped, and each map is capped at 5000 entries.

Limits of this memory, which are n8n's:

- Static data is saved **when an execution ends**, and only for production executions (an active workflow), not for manual runs. A crash before the end loses that run's entries.
- It is **not safe for concurrent executions**. Two identical events that arrive at the same moment can both be processed. Convex still records one outcome per event (write-backs are idempotent) and one reminder per loan and day, so the effect is a second mock record, not a second recorded outcome.
- It survives a restart only if n8n keeps its database (by default a file in the n8n user folder). A fresh database forgets everything; Convex's receipts still make the write-backs safe.
- Whether changes made in an execution that then fails are saved depends on n8n and is one of the manual checks below.

Convex is where uniqueness is enforced (outbox key, receipts, one reminder per loan and day). The memory in n8n only avoids repeating mock work.

## Data in n8n

The workflows set `saveDataSuccessExecution` to `none` for all three, and `saveDataErrorExecution` to `none` for the notification and overdue workflows, whose runs hold a signed webhook request or tool names and borrower references. The error handler keeps its failed runs (its data is the sanitized failure; the Error Trigger input of such a run holds the raw error text, for the n8n administrator only). Manual executions and progress are not saved. Failures are visible in Convex (`admin:listDeliveryFailures`) and, for a report that did not get through, as a failed run of the error handler.

## Checks

| Command | What it covers |
| --- | --- |
| `npm run validate:workflows` | The static check above. Exits non-zero on any problem. |
| `npm run test:integration` | Parses the exports, runs the Code node sources in Node with a mocked n8n context (signature valid, bad, stale, future, mismatched event id, changed body; canonical JSON against `tests/integration/contracts/golden-vectors.json`; sanitizing; retry classification; the 409 rule; paging; reruns), and runs the validator against broken copies. |
| `npm run test:integration:live` | Needs a running local n8n with the three workflows imported and active, and `LENDLOOP_WEBHOOK_SECRET` and `LENDLOOP_CONVEX_SITE_URL` set for n8n and for the command. `LENDLOOP_LIVE_N8N_URL` is the n8n address (default `http://127.0.0.1:5678`, loopback only). It sends signed requests to the webhook: eight refusals (bad signature, stale and future timestamp, mismatched event id, changed body, other schema version, unknown event type) and one valid event, then repeats it until the answer is `duplicate`. If a prerequisite is missing it prints which one and exits with 1; it never skips. |

The valid event of the live check names a request that Convex does not know. n8n accepts it, and its write-back is refused by Convex with `EVENT_NOT_FOUND` (404). That exercises the final-4xx path and the error workflow, so a failure report for it appears in Convex.

### Manual checks that no automated test covers

These need a real n8n and are recorded with the exact n8n version:

1. Import the three files, export them again and compare (ids, `settings.errorWorkflow`, nodes unchanged).
2. In n8n, confirm that `$env`, `require('crypto')`, `Buffer`, `this.helpers.httpRequest` (with `returnFullResponse`, `ignoreHttpStatusErrors`, `disableFollowRedirect`) and `$getWorkflowStaticData` work in a Code node with the settings above, and that the raw body is available from the webhook's binary data.
3. Send the valid and the refused requests through the webhook (the live check does this), then a signed event for a real outbox row from Convex.
4. Run the overdue workflow by hand and by its schedule at 09:00 UTC, with several pages, and run it again on the same UTC day; confirm one reminder record per loan and day.
5. Make a run fail (for example a wrong secret on the Convex side) and confirm the failure report in Convex has only ids and a stable code, and that no secret, signature, payload or address appears in the n8n execution data or logs.
6. Confirm the shape of the error text that the Error Trigger delivers for an error thrown in a Code node, because the sanitizer reads only an exact code.
7. Confirm static data is kept across an n8n restart.
