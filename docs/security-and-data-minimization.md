# Security and data minimization

This note records, field by field, what each part of LendLoop shows or sends, and how the signed automation contract keeps secrets and personal data out of requests, logs and stored rows. The rule behind all of it: **public data is tool name and category only**, and every other surface carries the least that its job needs.

Related: [automation contract](automation-contract.md), [architecture](architecture.md), [TASK-CONTRACT](features/TASK-CONTRACT.md).

## What LendLoop stores about people

A `users` row holds only `issuer`, `subject` (the opaque identity from the sign-in provider), `createdAt` and the optional admin-set `trustedLender` flag. There is no name, email address, phone number, address or role. Roles are never stored: the admin role comes from the server allowlist `LENDLOOP_ADMIN_CLERK_IDS` on every call. The automation service never receives a name, email address or phone number from LendLoop.

## Field-level decisions by surface

| Surface | Who can see it | Fields | Notes |
| --- | --- | --- | --- |
| Public list (`publicTools:list`) | Anyone, signed in or not | `name`, `category` | Only tools that are available today. No id, owner, condition, description, availability flag or request data. |
| Browse tools and My listings (`tools:listActive`, `tools:listMine`) | Signed-in users (My listings: the owner's own listings) | `id`, `name`, `category`, `condition`, `description`, `available`; My listings adds `locked` | No owner reference and no contact data. |
| My requests and Incoming requests (`requests:listMine`, `requests:listIncoming`) | The borrower, or the tool owner | `id`, `toolName`, `category`, `startDate`, `endDate`, `status`, `overdue`; Incoming adds `borrowerRef` | `toolName` and `category` are the snapshot taken when the request was made. `borrowerRef` is a short hash label (for example `Neighbour 0A1B2C3`). It is not a secret and not a guarantee of anonymity: it is a short, unsalted hash, so someone who already holds the owner and borrower ids could recompute it and compare. It carries no id, subject or contact detail, and the ids are never sent to the client. Each list reads at most 200 rows, newest first. |
| Admin views (`admin:listListings`, `admin:listLoans`, `admin:listLenders`) | Admins only | listings: `id`, `name`, `category`, `lenderId`, `lenderRef`, `lenderTrusted`; loans: `id`, `toolName`, `category`, `startDate`, `endDate`, `status`, `lenderRef`, `borrowerRef`; lenders: `id`, `ref`, `trustedLender` | References are short, unsalted hash labels (not a secret; see the note on `borrowerRef` above). No subject, issuer or contact data. Each list is bounded at 200 rows, newest first, and a list that was cut short says so on the page; there is no paging, so older rows are not shown. The trusted badge appears only here. `admin:isAdmin` also tells an allowlisted admin who has no profile yet that setup is needed (`setupRequired`), and grants nothing: the lists still refuse that caller. |
| Outbound event to n8n (`/webhook/lendloop/v1/events`) | The automation service | `schemaVersion`, `eventId`, `eventType`, `occurredAt`, `request` (`id`, `toolName`, `category`, `startDate`, `endDate`, `status`), `recipient` (`userId`, `role`), `idempotencyKey` | An allowlist enforced when the event is built and again by the stored validator. The recipient is a user reference and a role, never contact data. Text in `toolName` may not hold control or bidirectional characters. |
| Inbound overdue query answer | The automation service | `schemaVersion`, `reminderDateUtc`, `items`, `nextCursor`; each item holds `reminderKey`, `requestId`, `toolName`, `endDate` and `recipientUserId` | `reminderDateUtc` is the server's date. An item is only what a reminder needs: the deterministic key, the request id, the tool name as it was when the request was made, the due date and the borrower's user reference. No lender, no contact detail. |
| Inbound write-backs and failure reports | Convex stores them | Reminder: `requestId`, `reminderDateUtc`, `outcome`, optional `providerRef`, `errorCode`. Event: `eventId`, `outcome`, optional `providerRef`, `errorCode`. Failure: `eventId`, `failureClass`, `errorCode`, optional `workflowId`, `executionId`, `correlationId`. | Identifiers and stable codes only. No message text, no raw payload, no stack trace, no recipient. Unknown keys are refused. |
| Receipts (`automationReceipts`) | Server only | `operation`, `idempotencyKey`, `eventId`, `canonicalPayloadHash`, `responseStatus`, `outcome`, `createdAt`, and for event write-backs `effectVersion` | A hash of the body, not the body. |
| Overdue query receipts (`overdueQueryReceipts`) | Server only | `eventId`, `canonicalPayloadHash`, `reminderDateUtc`, `items` (the fields above), `nextCursor`, `createdAt` | One row per answered query, so a retry of the same query gets the same page. A hash of the body, not the body; no header or signature. Because it holds the tool name and the borrower's user reference, the table is as sensitive as the answer itself and no admin view reads it. Receipts are not removed yet. |

Each event carries only the fields the workflow for it needs, so the stored event, the outbox and the workflow execution data stay free of contact details. There is no signed contact lookup endpoint: delivery is a mock that records the recipient role, event type and event id only, and nothing is sent to a person. A real channel would need a signed lookup that returns only the one destination needed; that endpoint does not exist yet.

## What n8n and the client can never decide

No automation body, and no client argument, may supply an owner, role, trusted flag, availability or overdue status. The inbound schemas have no such field and refuse unknown keys. Overdue status is derived by Convex from the stored end date and the server's UTC clock. The reminder date n8n reports is checked against the server's date and the loan's end date. See [automation contract](automation-contract.md#receipts-idempotency-and-conflicts).

## Signing and secret handling

- **One shared secret**, `LENDLOOP_WEBHOOK_SECRET`, signs requests in both directions (HMAC-SHA-256 over the version, timestamp, event id, method, exact path and canonical body). It exists only as an environment variable in the Convex deployment and in the environment of the n8n process (the Code nodes read it from there; no n8n credential holds it). It must be at least 32 bytes in UTF-8, or it counts as not configured. `.env.example` lists the name with no value. It is not in the web app's environment, in code, in fixtures, in logs or in workflow exports.
- **Fail closed.** With the variable unset or blank, every inbound request is refused with `AUTOMATION_NOT_CONFIGURED`. The code reads it from the environment only, in one function.
- **Verification before any side effect**: media type, size, header formats, timestamp window of plus or minus 300 seconds, constant-time signature comparison, canonical body, event id match and strict schema, in that order. A request for another route, method, timestamp or body does not verify.
- **Replay.** The timestamp window limits how long a captured request is usable. Inside the window, a replay of a write-back returns the stored outcome and changes nothing; a reused key with another body is refused. The overdue query is not read only: each loan it returns is reserved for the reminder date, so it is idempotent by event id and keeps a receipt (`overdueQueryReceipts`). A repeat of the same query returns its stored page, but only for loans whose reservation is still held by that query; a late replay hands out nothing whose reservation ended, that already has an outcome, or that a later query took over. A query sent again with a fresh timestamp and signature (a re-signed retry) is checked against the 300 second window on its own timestamp, like any request.
- **Rotation.** Change the value in both places together; requests signed with the old value are refused until both match. There is no second accepted secret. Use a random value of at least 32 bytes.
- **Tests never hold a key.** The golden vectors contain no signing key; each test run draws a fresh random one. Only published SHA-256 and HMAC-SHA-256 test vectors (FIPS 180-2, RFC 4231) are used for the primitives.

## Errors and logs

- Every failure answers `{ ok: false, code }` with a stable upper case code. It never contains a secret, a signature, a header, a stack trace, a message or any part of the request. Convex functions throw only the stable code too.
- No function in the transport code logs. Nothing writes a signature, a secret or a canonical body anywhere.
- Rows written by the endpoints hold ids, stable codes and times. Workflow execution data must follow the same rule: the workflows send only the fields above and the error workflow reports only the failure fields above.
- Unexpected errors are `INTERNAL_ERROR` (500) and are never described.

## Limits that bound abuse

- Each borrower may hold at most 10 pending requests across all tools, and not two overlapping pending requests for one tool. Different borrowers may overlap. **The limit counts only pending requests that start today (UTC) or later.** Declined, approved and returned requests do not count, and neither does a pending request whose start date is before today (UTC): it has expired and can no longer be approved. **An expired pending request can still appear as pending** in the borrower's list and in the owner's incoming list; approving it is refused.
- My requests and Incoming requests read at most 200 rows. Admin lists read at most 200 rows, newest first; the admin page says when a list was cut short, and there is no paging yet.
- An inbound body is at most 16384 bytes and 32 levels deep.

## Authentication and authorization (current scope)

- Sign-in is Clerk. Convex trusts one issuer (`CLERK_JWT_ISSUER_DOMAIN`, `https` only, audience `convex`); with it missing or not `https`, no token is accepted. `proxy.ts` and the layout only decide where a visitor goes; they are not authorization. Convex authenticates every protected function.
- The real Clerk sign-in journeys (`npm run test:e2e:clerk`) run against a Clerk development instance with three synthetic test users (two ordinary users and an admin). They were extended to drive listings, a two-user request with approval, decline and return, the admin lists and trusted-lender mark, the refusal of an ordinary user at `/admin`, sign-out, the keyboard and axe on the signed-in pages; **this note records no result for them and does not claim they passed.** Without every setting they fail with the missing setting names. With a live Clerk key (a publishable or secret key of a production instance) they refuse to start, name the setting and never print its value. What is covered without them: view unit tests, the signed-out browser journeys and the redirect of every protected route. There is no test bypass in the app: the journeys use the real sign-in form, and Clerk's new-device check takes Clerk's documented fixed code for test addresses of a development instance. The test user credentials stay in the test process and are not passed to the app server. A failed test can leave an ARIA snapshot of the page, which could hold what was typed into the sign-in form. To keep credentials out of what a failed run leaves behind: trace, video and screenshot are off; `scripts/e2e-clerk.mjs` starts Playwright with `PLAYWRIGHT_NO_COPY_PROMPT=1`, which disables Playwright's fallback page snapshot; `signInAs` (`tests/e2e/clerk/support.ts`) avoids locator assertions while credentials are on the sign-in form, so no assertion snapshot can capture them, and moves the page to `about:blank` if signing in fails; and `scripts/e2e-clerk.mjs` deletes Playwright's `test-results` directory after every run, passed or failed.
- **Test users and the admin allowlist.** Clerk accepts its documented fixed verification code for `+clerk_test` addresses, so the email check protects nothing for those users and only their password does. A `+clerk_test` test user must never be on the admin allowlist (`LENDLOOP_ADMIN_CLERK_IDS`) of a deployment that others can reach; keep the test admin on a development deployment used only for these journeys.
- Admin is a server allowlist (`LENDLOOP_ADMIN_CLERK_IDS`), read on every call. An admin cannot decide or return requests they are not part of.

## Known limits that affect safety

- **Delivery is at least once, not exactly once.** Convex makes each outcome and each reminder unique; the same event can still be posted to n8n more than once after a lost answer.
- **n8n answers `200` before the mock delivery.** Convex marks the event `sent` on that answer; if n8n stops before the write-back, there is no delivery record.
- **One 09:00 UTC trigger and no catch-up run.** A day on which n8n is down gets no reminder later.
- **Static data de-duplication in n8n is for the mock channel only**, is lost with a fresh n8n database and is not safe for concurrent runs.
- **Admin lists, My requests and Incoming requests stop at 200 rows**, newest first, with no paging.
- **Expired pending requests still show as pending** in the owner's incoming list; approval is refused.
- Hash labels for neighbours and lenders are short and unsalted, so they are not a secret.
- No rate limiting beyond the pending-request caps and the body size limit. See the [production note](production-note.md).

## Not covered here

- Checks that need a real n8n. On head `729fe66` (n8n 2.50.20, local Convex) the live check passed 9 of 9 scenarios and the signed write-backs of the overdue run were accepted, so the Code nodes sign and verify as the contract says. Still manual: that the deployed secret is set in both places and nowhere else, that no secret, signature, payload or address is in the n8n execution data or logs, and the validator on a fresh export from a configured n8n. See [n8n/README.md](../n8n/README.md).
- `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`, which the Code nodes need to read the secret, lets every Code node on that n8n read the whole environment. Use an n8n that runs only LendLoop.
- Transport security (TLS) and access control of the n8n host and the Convex deployment, which belong to deployment.
