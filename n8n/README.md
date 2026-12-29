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
       yes -> Respond accepted (200) -> Mock delivery and write-back (Code) -> Fail if not written back (Code)
       no  -> Respond refused (the status and code from the check)
```

- **Verify request** runs before anything else and has no side effect. In the order the contract fixes: the secret is configured; media type; body at most 16384 bytes; header formats and signature version; body is valid UTF-8; `X-LendLoop-Timestamp` within plus or minus 300 seconds; the HMAC-SHA-256 signature, compared in constant time, over `v1\n<timestamp>\n<event id>\nPOST\n/webhook/lendloop/v1/events\n<canonical JSON>`; the body is already canonical JSON; the body's `eventId` equals `X-LendLoop-Event-Id`; the body is the event schema (`schemaVersion` 1, the four event types, no unlisted key, recipient role and request status that match the event type, and an idempotency key and event id derived from the type and request id). A refusal is `{ "ok": false, "code": "<CODE>" }` with the status Convex uses for the same code, and nothing is delivered or stored.
- **Respond accepted** answers `200 { "ok": true, "outcome": "accepted" }`, or `"duplicate"` for an event that was already handled. It runs only after verification passed.
- **Mock delivery and write-back** records one mock notification (recipient role, event type, event id; no contact data, nothing is sent), remembers the event's idempotency key, then sends the signed write-back `POST /api/automation/v1/events/writeback` with `outcome` `sent`, or `failed` with `errorCode` `MOCK_DELIVERY_FAILED`. The command key is `wb:<event id>:<outcome>`, so every retry sends the same body. This node **always finishes normally**. When the run must fail it returns the item with a failure marker, `failure: { code, eventId }`, instead of raising the error (see [Static data and failed runs](#static-data-and-failed-runs-found-in-the-live-check)).
- **Fail if not written back** is the last node. It passes the items on when none carries a marker. When one does, it ends the run as failed with the error text `<CODE> <event id>` (the stable code of the marker, then the event id; a code or id of another shape is not copied, and the code becomes `WORKFLOW_ERROR`). The error workflow reads exactly that shape. The node reads no static data and sends nothing.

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
- **Static data and the nodes that stop the run.** Every stop of **Process page** (`OVERDUE_STATE_INVALID`, `OVERDUE_PAGE_LIMIT`, `AUTOMATION_NOT_CONFIGURED`, `OVERDUE_QUERY_REJECTED`, `OVERDUE_QUERY_RETRIES_EXHAUSTED`, `OVERDUE_RESPONSE_INVALID`, `OVERDUE_CURSOR_REPEATED`) happens before the node reads or changes static data. After that point the node does not stop: a failed item is only counted. **Finish run** never touches static data. So nothing that was recorded is lost when a run ends as failed: the reminder records of the pages that were handled were returned by node runs that finished normally. This needs no extra node, and tests pin it (see [Static data and failed runs](#static-data-and-failed-runs-found-in-the-live-check)).

### Error handler

```
Error Trigger -> Sanitize failure -> Report failure -> Stop if not reported
```

- **Sanitize failure** keeps workflow id, execution id, the event id if the failure named one, a failure class (`transient`, `permanent`, `unknown`), a stable error code and a correlation id. It drops headers, signatures, payloads, messages, stack traces, urls and addresses. The error message is read only if it is exactly one of the workflow's own codes, optionally followed by one id, optionally followed by the suffix that n8n 2.50.20 appends to an error thrown in a Code node (a space, `[line `, digits, `]`, for example `WRITEBACK_REJECTED evt_x_1 [line 11]`). The suffix is dropped and never copied. Any other text, before, between or after these parts, makes the message `WORKFLOW_ERROR` with class `unknown`. Only the stable code and the id are copied.
- **Report failure** sends one signed `POST /api/automation/v1/failures`. It never throws and does not retry.
- **Stop if not reported** ends the run quietly after a report, and fails the run (`REPORT_FAILED`) if there was none, so the problem stays visible in n8n.
- **Loop guard.** The error workflow has no error workflow of its own, no node that starts a workflow, and its only trigger is the Error Trigger. A failure in it starts nothing.

Stable failure codes: `WRITEBACK_RETRIES_EXHAUSTED`, `OVERDUE_QUERY_RETRIES_EXHAUSTED` (transient); `WRITEBACK_REJECTED`, `WRITEBACK_CONFLICT`, `MOCK_DELIVERY_FAILED`, `OVERDUE_QUERY_REJECTED`, `OVERDUE_RESPONSE_INVALID`, `OVERDUE_CURSOR_REPEATED`, `OVERDUE_PAGE_LIMIT`, `OVERDUE_STATE_INVALID`, `AUTOMATION_NOT_CONFIGURED` (permanent); `REMINDER_RUN_INCOMPLETE`, `WORKFLOW_ERROR` (unknown).

## Failure path

How a request notification that cannot be delivered ends up as a visible failure. Two kinds of failure reach the admin view: an outbox event that Convex gave up on (exhausted), and a failure report that the error workflow sent after a failed n8n run. Both are shown to admins in the **Delivery failures** section of the admin page (`/admin`), which reads the admin-only Convex query `admin:listDeliveryFailures`.

```mermaid
sequenceDiagram
    autonumber
    participant R as Convex request mutation
    participant D as Convex dispatcher
    participant N as n8n request notification
    participant E as n8n error handler
    participant H as Convex HTTP actions
    participant Q as Convex query admin:listDeliveryFailures
    participant A as Admin page (Delivery failures)

    R->>R: change the request and insert a pending outbox row, in one transaction
    Note over D: the 60 s sweep schedules the dispatcher when a row is due
    D->>N: signed POST /webhook/lendloop/v1/events (10 s timeout)
    alt network error, timeout, 408, 425, 429, 500, 502, 503 or 504
        D->>D: row back to pending, next try after 30 s, 2 min, 10 min, 30 min, each plus or minus 10 percent
        Note over D: a valid Retry-After on 429 or 503 can lengthen the wait, up to 60 min. After the 5th attempt the row is exhausted.
    else any other non-2xx answer, including a refusal by Verify request
        D->>D: row exhausted at once
    else 200 accepted
        N-->>D: 200 accepted
        D->>D: row sent
        N->>N: record the mock notification
        N->>H: signed POST /api/automation/v1/events/writeback (at most 3 tries)
        alt write-back refused (4xx, or 409 after a failed mock delivery) or tries used up
            N->>N: Fail if not written back ends the run with the code and the event id
            N->>E: n8n starts the error workflow
            E->>E: Sanitize failure keeps ids, a class and a stable code
            E->>H: signed POST /api/automation/v1/failures (one try)
            H->>H: verify the signature, store an automationFailures row
        end
    end
    A->>Q: open /admin, which subscribes to the admin-only query
    Q-->>A: Delivery failures section: exhausted events and workflow failure reports, newest first
```

- The retry rules are in `convex/domain/dispatch.ts` (`classifyStatus`, `BACKOFF_BASE_MS`, `DISPATCH.MAX_ATTEMPTS`) and the dispatcher is `dispatchPending` in `convex/automation.ts`. A row that waits because `N8N_WEBHOOK_URL` or the secret is not set goes back to `pending` without counting the attempt, and is not listed as a failure.
- The error workflow link is `settings.errorWorkflow` (`LendLoopErrors01`); see [Linking the error workflow](#linking-the-error-workflow). The daily overdue workflow uses the same error workflow and the same failure endpoint.
- If the failure report itself does not get through, **Stop if not reported** fails the error handler run, so the failure stays visible in n8n.
- An exhausted event is recovered by hand: see `An event is exhausted in Convex` under [Setup order and recovery](#setup-order-and-recovery).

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
| `N8N_LISTEN_ADDRESS` and `N8N_HOST` | `127.0.0.1` for a local n8n | The editor and its first-run setup page listen on this machine only. Otherwise they are reachable from the local network, and whoever creates the owner account first can add Code nodes, which can read the whole environment, including the signing secret. Matches `docker-compose.yml`. |
| `N8N_ENCRYPTION_KEY` | a random value you keep (name only here; never commit it) | n8n encrypts what it stores in its database with it. Set it once and keep it with the n8n data; a new key cannot read old data. Required by `docker-compose.yml`. |

Create the n8n owner account right after the first start, before anything else reaches the editor.

Setting `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` lets every Code node on that n8n read every environment variable. Use an n8n instance for LendLoop alone, and pass it only the variables it needs. Secret values go in the environment or a secret store of the host; never in the exports, in `.env.example` or in the repository. The variable names are in `.env.example`.

**No n8n credentials are used.** The exports hold no credential references, because Code nodes cannot read n8n credentials and the signature is computed in the node. Required credential setup is therefore the environment above, and nothing else.

### How the Code nodes run in n8n 2

n8n 2 runs Code nodes in a JavaScript task runner. Before the code of each node, the runner replaces `Object.getPrototypeOf`, `Reflect.getPrototypeOf`, `Object.setPrototypeOf`, `Reflect.setPrototypeOf`, `Object.defineProperty` and `Object.defineProperties` with stubs (the first two return `{}`, the next two `false`, the last two `{}`). Code that asks for a prototype or defines a property gets a wrong answer without an error.

The Code nodes here therefore must not call those functions, or `Error.captureStackTrace` and `Error.prepareStackTrace`. The shared block decides whether an object is plain from its `Object.prototype.toString` tag and from the getter of `Object.prototype.__proto__`, which the runner leaves alone. The first version used `Object.getPrototypeOf` for this; inside n8n every object then failed the check, so every signed request was refused with `INVALID_PAYLOAD` and every outgoing signature failed with `SIGNING_FAILED`, while the same code worked in plain Node. The tests run each node inside a `node:vm` context with the six replacements applied first, and a test scans the nodes for the names above. When changing a Code node, keep the shared block identical in all four nodes that carry it.

### Static data and failed runs (found in the live check)

**What happened.** After the task runner fix, the live check against local n8n 2.50.20 and a local anonymous Convex passed 8 of 9 scenarios, among them "valid event is accepted" (`200`, `accepted`). One failed: "the same event again is a duplicate, with no second delivery" (the repeat was not answered as a duplicate within 10 seconds). The valid event of the live check names a request that Convex does not know. n8n accepts it, Convex refuses the write-back (`404 EVENT_NOT_FOUND`), the delivery node ended the run with `WRITEBACK_REJECTED <event id>`, the error workflow ran and Convex stored a failure report (with error code `WORKFLOW_ERROR`, not `WRITEBACK_REJECTED`: the sanitizer accepted only a message that is exactly a code and an id, and the message n8n handed to the error workflow was not of that shape; found later and fixed, see [The error text n8n hands to the error workflow](#the-error-text-n8n-hands-to-the-error-workflow-found-in-the-live-check)). The report itself is intended. But the static data of `LendLoopNotify01` stayed empty, so the repeat was treated as a new event and delivered again (a second mock record).

**Cause.** The task runner returns the changed static data to n8n only when the Code node finishes normally. When the node ends with an error, **the static data changes of that node are lost in n8n 2.50.20.** The delivery node remembered the event in static data and then ended the run by throwing, for every failed run: `WRITEBACK_REJECTED`, `WRITEBACK_CONFLICT`, `WRITEBACK_RETRIES_EXHAUSTED`, `MOCK_DELIVERY_FAILED`, `AUTOMATION_NOT_CONFIGURED`. So a failed run forgot its event. The same event sent again after a run that ended well was answered `duplicate` (checked with a signed event whose outbox row exists in Convex: first `accepted`, then `duplicate`, static data holding the event with the write-back done and one mock record). The offline tests ran the node in plain Node, where a throwing node keeps what it changed in the object it was given, so they could not show this.

**Fix.**

1. **Mock delivery and write-back** never throws. It does all its work, keeps its static data, and returns one item per event. An item of a failed event carries `failure: { code, eventId }` (a stable code and the event id). With the secret or the address missing it returns the marker for the first event, and has stored nothing.
2. The new last node, **Fail if not written back**, throws `<CODE> <event id>` for the first item that carries a marker, so the run still ends as failed and the error workflow still reports it. The error text keeps the exact shape the sanitizer reads, so the report carries the stable code and the event id.
3. The static check fails if the delivery node throws, or if the node after it is not a Code node that throws (a test per case).
4. The daily overdue workflow was checked the same way. Its static data is changed only after every stop of **Process page**, and **Finish run** never touches it, so no record is lost. Tests pin both facts (every throwing path of Process page leaves the static data unchanged; the records of earlier pages are kept when a later page fails; Finish run leaves static data unchanged). No node was added there.

**Shown by a live run.** The fix rests on this: the static data that the delivery node returned is saved when the run ends, although a later node throws. The live check after the fix shows it: the repeat of the valid event, whose run ends as failed, is answered `duplicate` (see the results below). Manual check 8 below, a look into the n8n database, has not been done.

**Live results** (n8n 2.50.20, local anonymous Convex deployed from commit 3895966):

- Before the static data fix: 8 of 9 scenarios passed (bad signature, stale timestamp, future timestamp, mismatched event id, changed body, schema version 2, unknown event type, valid event accepted). The repeat of the valid event failed as described.
- After the static data fix: `npm run test:integration:live` passed **9 of 9** scenarios. In that run the stored report for the valid event still had error code `WORKFLOW_ERROR`, failure class `unknown` and event id `fail_149` (see the next section).
- After the sanitizer fix, on head `729fe66` (n8n 2.50.20, local anonymous Convex): `npm run test:integration:live` passed **9 of 9** scenarios (15:39 IST). The stored failure report for the valid event now carries error code `WRITEBACK_REJECTED`, class `permanent` and the event id of that event.
- Verification run 2 on the same head failed the "timestamp from the future is refused" scenario (and the valid event then came back as `duplicate`). Cause: a test defect, not a product defect. The probe used a timestamp 301 seconds ahead; when a wall-clock second passed between building it and the check in n8n, the difference was exactly 300, which the inclusive window correctly accepts. Every negative scenario also reused the valid event, so the accepted probe was a real delivery and turned the later valid event into a duplicate. The live script now probes at plus and minus 360 seconds and gives every negative scenario its own request id (so its own event id and idempotency key). Verification run 3 on `729fe66` passed all eight checks (integration 2004 tests, unit 5496, Convex 2986). Both numbers come from before this change.

### The error text n8n hands to the error workflow (found in the live check)

**What happened.** With the static data fix in place, all 9 live scenarios passed, but the failure report stored in Convex for the valid event (`automationFailures`) had error code `WORKFLOW_ERROR`, failure class `unknown` and event id `fail_149`. It should have been `WRITEBACK_REJECTED`, class `permanent` and the event id. The report was stored and nothing leaked; it was only less useful than intended.

**Cause.** The execution data of the error workflow showed the message of the Error Trigger as `WRITEBACK_REJECTED evt_borrow_request_created_livef5108a976a0d [line 11]`. **n8n 2.50.20 appends ` [line N]` to the message of an error thrown in a Code node.** "Sanitize failure" accepted only an exact code, optionally followed by one id. The suffix made the message not of that shape, so it fell back to `WORKFLOW_ERROR`. The offline tests handed the sanitizer the bare message, so they could not show it.

**Fix.** "Sanitize failure" now accepts the known code, optionally one id, and then optionally exactly one suffix: a space, `[line `, one or more digits, `]`. The suffix is dropped. The rule that only a stable code and an id are copied is unchanged, and any other text (before, between or after) still gives `WORKFLOW_ERROR` with class `unknown`.

**Tests** (`tests/integration/workflows/error-handler.test.ts`): the live message gives code, class and event id, and nothing of the suffix in the output; a code with the suffix and no id; six codes with an id and the suffix; several digit counts; the same under the task runner's replaced functions; a report that Convex's parser accepts; and 26 messages that stay `WORKFLOW_ERROR` (text after the suffix, a second suffix, a malformed suffix such as a missing digit, a letter, a sign, a changed case, an extra space or no space, a suffix before the code or the id, a suffix without a code, an unknown code with the suffix).

**Open.** The suffix is what n8n 2.50.20 does. Another n8n version may word it differently; such a message would again become `WORKFLOW_ERROR` (fail closed), and the stable code would not be lost from the failing run itself, only from its report.

### The daily overdue workflow, run live

The daily overdue workflow ran in local n8n 2.50.20 against the local Convex, with a temporary every-minute schedule set in that local n8n only. The committed schedule is `0 9 * * *` in UTC and was not changed.

- **Run 218 (15:54 IST):** fetched page 1 with 50 items and a cursor, then page 2 with 8 items and no cursor. 58 loans were recorded as sent.
- **Rerun 219 on the same day (15:55 IST):** fetched one empty page and created no new reminder row.
- **Convex after both runs:** `overdueReminders` holds 61 rows for `2026-12-28`, all `sent`, with no duplicate key.
- **Export round trip:** after the committed daily workflow was imported again, the exports of all three workflows matched the committed files in id, name, nodes, connections, settings and pinData.

Not observed: the 09:00 UTC firing itself. The committed schedule is checked in the tests and by the validator only.

Verified locally against n8n 2.50.20: a delivery sent by the Convex dispatcher itself, static data persistence across an n8n restart, and the rebinding of the error workflow link after an import through the editor. The Docker Compose route (Route B) was verified on a Linux Docker host (Docker 29.9.2, Docker Compose v5.6.1) on `14f359a`: n8n 2.50.20 and the web app started, ports `5678` and `3000` were bound to `127.0.0.1` only, and all three workflow imports succeeded once `/healthz/readiness` returned 200.

Two changes were made to the overdue workflow after the review of `729fe66`, and they have not been run live: an item whose stored record is `final` is now counted as failed (not as a duplicate), and only a 409 with the code `CALLBACK_STATE_CONFLICT` is a benign conflict on a reminder write-back; any other 409 is counted as failed.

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

An export from n8n carries more than the committed files hold. Before committing it, remove `meta` (it holds an identifier derived from the instance), `staticData` (the remembered keys) and `pinData`, and set `active` to `false`. Then run `npm run validate:workflows`: it fails on an exported `meta` block or any `instanceId`, on a secret-looking value, a populated Authorization header, a signature value, a URL with credentials for a non-local host, pinned or static data, a changed webhook path, a schedule that is not 09:00 UTC, a missing or looping error workflow link, a delivery node that throws or is not followed by a Code node that throws (the failed-run rule above), and a Code node that does not compile.

## Linking the error workflow

`settings.errorWorkflow` in the notification and overdue exports is `LendLoopErrors01`, the id of the error handler. The handler has no such setting.

Ids can change on import. The CLI keeps the id in the file (and overwrites a workflow that has the same id). Importing through the editor, or into an instance that already uses the id, can give a workflow a new one, and then the link points at nothing. To bind it again:

1. In n8n open the error handler and note its id (in the address of the editor).
2. Open each of the other two workflows, then **Settings**, then **Error workflow**, and choose **LendLoop error handler**.
3. Export the two workflows again, so `settings.errorWorkflow` in the files holds the new id, and keep the three ids distinct. `npm run validate:workflows` checks that the two links equal the handler's id and that the handler has no link.

Do not select the handler as the error workflow of itself or of anything it starts.

## Setup order and recovery

**Setup, from nothing.** There is no n8n credential to create. The setup is: (1) set the environment of the n8n process (see [Required n8n settings](#required-n8n-settings); values from your shell or secret store, names in `.env.example`); (2) start n8n and create the owner account right away (with `N8N_LISTEN_ADDRESS` and `N8N_HOST` set to `127.0.0.1`); (3) import the error handler, then the two others; (4) confirm the **Error workflow** setting of the two others is **LendLoop error handler**; (5) activate all three; (6) restart n8n if you activated from the CLI; (7) run `npm run validate:workflows` and, with the same `LENDLOOP_WEBHOOK_SECRET` and `LENDLOOP_CONVEX_SITE_URL` in the command's environment, `npm run test:integration:live`.

**In the Docker Compose route** (verified on `14f359a`; see [Route B](../docs/setup.md#route-b-docker-compose-for-reviewers-verified-on-linux-docker)) the same commands run inside the container, with the exports mounted at `/workflows`. Wait for `http://127.0.0.1:5678/healthz/readiness` to return 200 first, because the first boot runs database migrations:

```bash
docker compose exec n8n n8n import:workflow --input=/workflows/error-handler.json
docker compose exec n8n n8n import:workflow --input=/workflows/request-notification.json
docker compose exec n8n n8n import:workflow --input=/workflows/daily-overdue.json
docker compose restart n8n
```

**Recovery.**

| Problem | What to do |
| --- | --- |
| Every request is refused with `AUTOMATION_NOT_CONFIGURED` | The secret is missing, shorter than 32 bytes, or `N8N_BLOCK_ENV_ACCESS_IN_NODE` is not `false`. Fix the n8n environment and restart n8n. |
| Signature refusals after a change of secret | The value differs between the Convex deployment and n8n. Set both to the same value together. There is no second accepted secret. |
| A workflow is missing, edited by hand or corrupted | Import the committed export again. The CLI keeps the id and overwrites a workflow with the same id. Then check the error workflow link and activate it. |
| The error workflow link points at nothing after an import | Follow [Linking the error workflow](#linking-the-error-workflow). |
| n8n was down at 09:00 UTC | There is no catch-up. The next day's run reminds about every loan overdue then. Do not run the schedule by hand to make up a missed day unless the reminder date is acceptable: the date is always the server's date. |
| The n8n database was lost | Import the three exports again. The memory of handled events and reminders is gone, so a repeat of an old event can create a second mock record; Convex's receipts still keep every write-back and every reminder unique. |
| Events stay `pending` in Convex | Check `N8N_WEBHOOK_URL` in the Convex deployment (https, or http for loopback) and that the workflow is active. |
| An event is `exhausted` in Convex | There is no in-app replay; recover it in the Convex dashboard (full steps: [Recovering an exhausted event](../docs/automation-contract.md#recovering-an-exhausted-event)). Take its `eventId` from `admin:listDeliveryFailures`, fix the cause first (n8n down, `N8N_WEBHOOK_URL`, `LENDLOOP_WEBHOOK_SECRET`), then edit its `notificationOutbox` row, ideally the whole document in one save: set `attemptCount` to `0` (required: a row at 5 attempts is exhausted again at once) and `nextAttemptAt` to `0`, check the lease fields are unset, change nothing else, and set `status` to `"pending"` **last**. An `exhausted` row is never claimed, but a `pending` row still at 5 attempts can be picked up by the 60 s sweep and exhausted again at once with `LEASE_EXPIRED`. The sweep sends it within 60 seconds under the original `eventId` and `idempotencyKey`; if this workflow already holds the key it answers `duplicate` and delivers nothing again. |

## Mock behaviour

Nothing is sent to a person. The "delivery" of a notification is a record: the recipient role, the event type and the event id, kept in the workflow's static data (the last 50). The "delivery" of a reminder is a record of the reminder key and a time. The reminder key is `<requestId>:<YYYY-MM-DD>`, so a reminder record does contain the request id and the reminder date. Neither kind of record holds a name, an address, a user reference or a tool name; the notification record holds no date. There is no console logging in any Code node by design (no data in logs). To watch a run, enable saving of execution data for it in n8n for a short time; the output of the delivery nodes is the event id, the outcome and the number of tries. A real channel would replace the mock step and look up contact details through a signed endpoint that returns only the one destination needed; that endpoint does not exist yet.

## Retry and recovery

| Where | Retries | Never retried |
| --- | --- | --- |
| Write-back of an event, and of a reminder | A network error, a timeout (10 seconds per request), 429 and 500, 502, 503, 504, at most 3 tries, waits 2 s and 10 s (reminders 1 s and 4 s). Same event id, key and body each time; a fresh timestamp and signature. | Every other status, in particular every 4xx. A **409** is final. On a reminder write-back only a 409 with the code `CALLBACK_STATE_CONFLICT` is a benign conflict (counted, the run goes on); any other 409, for example `IDEMPOTENCY_KEY_REUSED`, is counted as failed and the run ends as failed. |
| Overdue query | The same, at most 5 tries, waits 2 s, 5 s, 15 s and 45 s, and only within 30 minutes of the first try. The same event id and body each time. | Every 4xx, including 409. |
| Failure report | None. One try. | |

What happens after the last try:

- **Event write-back not delivered** (`WRITEBACK_RETRIES_EXHAUSTED`): the run fails and is reported. The event stays remembered as "delivered, write-back pending". Convex has already marked the event `sent` when it got the webhook answer, so the write-back mainly adds the outcome. A later repeat of the same event (a lost answer) resumes only the write-back, without a second mock notification.
- **Event write-back refused** (4xx): the run fails with `WRITEBACK_REJECTED`, or `WRITEBACK_CONFLICT` for a 409, and is reported. It is not retried and not repeated. A `failed` write-back for an event that Convex already marked `sent` is a 409; that is how a delivery failure after acceptance reaches the failure report.
- **Reminder write-back not delivered:** the item is counted as failed, the other items go on, and the run ends as failed (`REMINDER_RUN_INCOMPLETE`). Convex reserved the loan for 30 minutes. After that a new query offers it again; the workflow then resumes only the write-back. A reminder is recorded once per loan and UTC day by Convex.
- **Reminder write-back refused for good** (a 4xx, or a 409 that is not `CALLBACK_STATE_CONFLICT`): the item is counted as failed and remembered as `final`. It is not retried. If Convex offers the same loan again on a later run, the item is counted as failed again (not as a duplicate), so that run also ends as failed with `REMINDER_RUN_INCOMPLETE`. An item whose record is `done` is counted as a duplicate and does not fail the run.
- **Rerun on the same UTC day:** every reminder write-back has the same key and body as before, so Convex replays its stored result and creates no second record. Loans that already have an outcome today are not offered at all.

A failed reminder counts as that day's reminder and is offered again the next day (see the [automation contract](../docs/automation-contract.md#a-failed-reminder)).

## What the workflows remember

The notification workflow keeps, in workflow static data, one entry per event idempotency key (event id, time, write-back state) and the last 50 mock records. The overdue workflow keeps one entry per reminder key (time, write-back state) and the last 50 mock reminders. Entries older than 30 days (events) or 3 days (reminders) are dropped, and each map is capped at 5000 entries.

Limits of this memory, which are n8n's:

- Static data is saved **when an execution ends**, and only for production executions (an active workflow), not for manual runs. A crash before the end loses that run's entries.
- It is **not safe for concurrent executions**. Two identical events that arrive at the same moment can both be processed. Convex still records one outcome per event (write-backs are idempotent) and one reminder per loan and day, so the effect is a second mock record, not a second recorded outcome.
- It survives a restart only if n8n keeps its database (by default a file in the n8n user folder). A fresh database forgets everything; Convex's receipts still make the write-backs safe.
- **The static data changes of a Code node that throws are lost in n8n 2.50.20.** The task runner returns them only when the node finishes normally. That is why the delivery node does not throw (see [Static data and failed runs](#static-data-and-failed-runs-found-in-the-live-check)). That n8n saves, at the end of a run that fails in a later node, the static data that an earlier node returned is shown by the live check (the repeat of a failed event is answered `duplicate`); looking into the n8n database is manual check 8.

Convex is where uniqueness is enforced (outbox key, receipts, one reminder per loan and day). The memory in n8n only avoids repeating mock work.

## Known limits

- **The de-duplication in static data is for the mock channel only.** It stops a second mock record. A real delivery channel would need its own idempotency at the provider; this memory is lost with a fresh n8n database and is not safe for concurrent runs.
- **n8n answers `200` before the mock delivery.** Convex marks the event `sent` on that answer. If n8n stops between the answer and the write-back, the event is `sent` in Convex with no delivery record.
- **One 09:00 UTC trigger and no catch-up run.** If n8n is down at 09:00 UTC, no run starts for that day and nothing runs the missed day later. The next day's run reminds about every loan that is overdue then.
- **Delivery is at least once, not exactly once.** A lost answer or a retry can make Convex post, and n8n handle, the same event again. Convex keeps one outcome per event and one reminder per loan and UTC day; only the mock record can repeat.
- **`N8N_BLOCK_ENV_ACCESS_IN_NODE=false` lets every Code node on that n8n read the whole environment.** Run n8n for LendLoop alone and pass it only the variables it needs.
- **`Date.now()` inside a Convex query can be cached.** A query that reads the clock may return a result computed at an earlier time until its inputs change. The overdue selection therefore reads the clock in the HTTP action and passes the time in. The request lists (`requests:listMine`, `requests:listIncoming`) compute their overdue flag from the clock inside the query, so that flag can lag until the list is read again.

## Data in n8n

The workflows set `saveDataSuccessExecution` to `none` for all three, and `saveDataErrorExecution` to `none` for the notification and overdue workflows, whose runs hold a signed webhook request or tool names and borrower references. The error handler keeps its failed runs (its data is the sanitized failure; the Error Trigger input of such a run holds the raw error text, for the n8n administrator only). Manual executions and progress are not saved. Failures are visible in Convex (`admin:listDeliveryFailures`) and, for a report that did not get through, as a failed run of the error handler.

## Checks

| Command | What it covers |
| --- | --- |
| `npm run validate:workflows` | The static check above. Exits non-zero on any problem. |
| `npm run test:integration` | Parses the exports, runs the Code node sources in Node with a mocked n8n context (signature valid, bad, stale, future, mismatched event id, changed body; canonical JSON against `tests/integration/contracts/golden-vectors.json`; sanitizing; retry classification; the 409 rule; paging; reruns), runs the same nodes again inside a `node:vm` context with the task runner's replaced functions (valid event, mismatched event id, schema version 2, signed write-back, query and failure report, duplicate), and runs the validator against broken copies. |
| `npm run test:integration:live` | Needs a running local n8n with the three workflows imported and active, and `LENDLOOP_WEBHOOK_SECRET` and `LENDLOOP_CONVEX_SITE_URL` set for n8n and for the command. `LENDLOOP_LIVE_N8N_URL` is the n8n address (default `http://127.0.0.1:5678`, loopback only). It sends signed requests to the webhook: seven refusals (bad signature, stale and future timestamp, mismatched event id, changed body, other schema version, unknown event type) and one valid event, then repeats it until the answer is `duplicate`. The stale and future probes sit 360 seconds outside the 300 second window, and each refusal scenario is its own event (its own request id), so an accepted refusal probe can never turn the valid event into a duplicate. If a prerequisite is missing it prints which one and exits with 1; it never skips. |

The valid event of the live check names a request that Convex does not know. n8n accepts it, and its write-back is refused by Convex with `EVENT_NOT_FOUND` (404). That exercises the final-4xx path and the error workflow, so a failure report for it appears in Convex, with error code `WRITEBACK_REJECTED` and the event id (see [The error text n8n hands to the error workflow](#the-error-text-n8n-hands-to-the-error-workflow-found-in-the-live-check)). The repeat of that event must still be answered `duplicate`: the run ends as failed, and the event stays remembered (see [Static data and failed runs](#static-data-and-failed-runs-found-in-the-live-check)).

### Manual checks that no automated test covers

These need a real n8n and are recorded with the exact n8n version:

1. Import the three files, export them again and compare (ids, `settings.errorWorkflow`, nodes unchanged). Done on n8n 2.50.20: id, name, nodes, connections, settings and pinData matched for all three workflows.
2. In n8n, confirm that `$env`, `require('crypto')`, `Buffer`, `this.helpers.httpRequest` (with `returnFullResponse`, `ignoreHttpStatusErrors`, `disableFollowRedirect`) and `$getWorkflowStaticData` work in a Code node with the settings above, and that the raw body is available from the webhook's binary data. The live check also shows that an object body is parsed and signed inside the task runner (see [How the Code nodes run in n8n 2](#how-the-code-nodes-run-in-n8n-2)).
3. Send the valid and the refused requests through the webhook (the live check does this), then a signed event for a real outbox row from Convex.
4. Run the overdue workflow by hand and by its schedule at 09:00 UTC, with several pages, and run it again on the same UTC day; confirm one reminder record per loan and day. Done by hand on n8n 2.50.20 with a temporary every-minute schedule (runs 218 and 219, see above): two pages, then a same-day rerun with no new row. The 09:00 UTC firing was not observed.
5. Make a run fail (for example a wrong secret on the Convex side) and confirm the failure report in Convex has only ids and a stable code, and that no secret, signature, payload or address appears in the n8n execution data or logs. The first half was done on head `729fe66`: the stored failure report (`automationFailures`) for the valid event of the live check holds the event id, the class `permanent` and the stable code `WRITEBACK_REJECTED`, and nothing else. **Not done:** the second half, a look through the n8n execution data and logs.
6. The error text that the Error Trigger delivers for an error thrown in a Code node is the message followed by ` [line N]` in n8n 2.50.20 (seen in the live check: `WRITEBACK_REJECTED evt_borrow_request_created_livef5108a976a0d [line 11]`), and the sanitizer reads exactly that. After the fix the live check was run again on head `729fe66`, and the stored failure report (`automationFailures`) has error code `WRITEBACK_REJECTED`, class `permanent` and the event id, not `WORKFLOW_ERROR` and `fail_<execution id>`. Repeat this when the n8n version changes.
7. Confirm static data is kept across an n8n restart. Done on local Convex and n8n 2.50.20 on `c0dbcec`. Still not observed: the 09:00 UTC firing itself. Docker Compose Route B was verified separately on `14f359a`.
8. After a run that ends as failed (for example the event of the live check), confirm in the n8n database that the static data of `LendLoopNotify01` holds the event and its mock record, and that the same event sent again is answered `duplicate` with no second mock record.
