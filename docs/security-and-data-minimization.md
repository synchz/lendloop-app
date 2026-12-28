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
| My requests and Incoming requests (`requests:listMine`, `requests:listIncoming`) | The borrower, or the tool owner | `id`, `toolName`, `category`, `startDate`, `endDate`, `status`, `overdue`; Incoming adds `borrowerRef` | `toolName` and `category` are the snapshot taken when the request was made. `borrowerRef` is a short hash label (for example `Neighbour 0A1B2C3`) that cannot be turned back into an id or a subject. Each list reads at most 200 rows, newest first. |
| Admin views (`admin:listListings`, `admin:listLoans`, `admin:listLenders`) | Admins only | listings: `id`, `name`, `category`, `lenderId`, `lenderRef`, `lenderTrusted`; loans: `id`, `toolName`, `category`, `startDate`, `endDate`, `status`, `lenderRef`, `borrowerRef`; lenders: `id`, `ref`, `trustedLender` | References are hash labels. No subject, issuer or contact data. Each list is bounded at 200 rows. The trusted badge appears only here. |
| Outbound event to n8n (`/webhook/lendloop/v1/events`) | The automation service | `schemaVersion`, `eventId`, `eventType`, `occurredAt`, `request` (`id`, `toolName`, `category`, `startDate`, `endDate`, `status`), `recipient` (`userId`, `role`), `idempotencyKey` | An allowlist enforced when the event is built and again by the stored validator. The recipient is a user reference and a role, never contact data. Text in `toolName` may not hold control or bidirectional characters. |
| Inbound overdue query answer | The automation service | `schemaVersion`, `reminderDateUtc`, `items`, `nextCursor` | `reminderDateUtc` is the server's date. In this version `items` is empty. The overdue task fixes the item fields to what a reminder needs and no more. |
| Inbound write-backs and failure reports | Convex stores them | Reminder: `requestId`, `reminderDateUtc`, `outcome`, optional `providerRef`, `errorCode`. Event: `eventId`, `outcome`, optional `providerRef`, `errorCode`. Failure: `eventId`, `failureClass`, `errorCode`, optional `workflowId`, `executionId`, `correlationId`. | Identifiers and stable codes only. No message text, no raw payload, no stack trace, no recipient. Unknown keys are refused. |
| Receipts (`automationReceipts`) | Server only | `operation`, `idempotencyKey`, `eventId`, `canonicalPayloadHash`, `responseStatus`, `outcome`, `createdAt` | A hash of the body, not the body. |

Each event carries only the fields the workflow for it needs. The delivery side looks contact details up through a signed endpoint when it must send a message, so that the stored event, the outbox and the workflow execution data stay free of them.

## What n8n and the client can never decide

No automation body, and no client argument, may supply an owner, role, trusted flag, availability or overdue status. The inbound schemas have no such field and refuse unknown keys. Overdue status is derived by Convex from the stored end date and the server's UTC clock. The reminder date n8n reports is checked against the server's date and the loan's end date. See [automation contract](automation-contract.md#receipts-idempotency-and-conflicts).

## Signing and secret handling

- **One shared secret**, `LENDLOOP_WEBHOOK_SECRET`, signs requests in both directions (HMAC-SHA-256 over the version, timestamp, event id, method, exact path and canonical body). It exists only as an environment variable in the Convex deployment and as an n8n credential. `.env.example` lists the name with no value. It is not in the web app's environment, in code, in fixtures, in logs or in workflow exports.
- **Fail closed.** With the variable unset or blank, every inbound request is refused with `AUTOMATION_NOT_CONFIGURED`. The code reads it from the environment only, in one function.
- **Verification before any side effect**: media type, size, header formats, timestamp window of plus or minus 300 seconds, constant-time signature comparison, canonical body, event id match and strict schema, in that order. A request for another route, method, timestamp or body does not verify.
- **Replay.** The timestamp window limits how long a captured request is usable. Inside the window, a replay of a write-back returns the stored outcome and changes nothing; a reused key with another body is refused. The read-only overdue query has no receipt, since replaying it reads the same data it would read anyway.
- **Rotation.** Change the value in both places together; requests signed with the old value are refused until both match. There is no second accepted secret. Use a random value of at least 32 bytes.
- **Tests never hold a key.** The golden vectors contain no signing key; each test run draws a fresh random one. Only published SHA-256 and HMAC-SHA-256 test vectors (FIPS 180-2, RFC 4231) are used for the primitives.

## Errors and logs

- Every failure answers `{ ok: false, code }` with a stable upper case code. It never contains a secret, a signature, a header, a stack trace, a message or any part of the request. Convex functions throw only the stable code too.
- No function in the transport code logs. Nothing writes a signature, a secret or a canonical body anywhere.
- Rows written by the endpoints hold ids, stable codes and times. Workflow execution data must follow the same rule: the workflows send only the fields above and the error workflow reports only the failure fields above.
- Unexpected errors are `INTERNAL_ERROR` (500) and are never described.

## Limits that bound abuse

- Each borrower may hold at most 10 pending requests across all tools, and not two overlapping pending requests for one tool. Different borrowers may overlap. Declined, approved and returned requests do not count.
- My requests and Incoming requests read at most 200 rows. Admin lists read at most 200 rows.
- An inbound body is at most 16384 bytes and 32 levels deep.

## Not covered here

- Live checks that n8n's Code node produces the same canonical JSON, SHA-256 and HMAC as the golden vectors, that a workflow export holds credential references only, and that the deployed secret is set in both places. These are manual checks for the workflow tasks.
- Transport security (TLS) and access control of the n8n host and the Convex deployment, which belong to deployment.
