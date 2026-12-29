# LendLoop

https://github.com/user-attachments/assets/049f99f6-f4e9-4ef2-8024-ce0a14bf6856

The demo above (about two minutes, with narration) walks through the public page, browsing, adding a listing, a borrow request with the date checks, decline, approval and return, the overdue reminder, and the admin panel with its delivery failures section.

### Short clips

**n8n in action** (under a minute): the three workflows, a request notification run, and a failed write-back going to the error workflow and showing under Delivery failures.

https://github.com/user-attachments/assets/7498a4c5-4d70-441b-a1ed-89cd20b1f063

**Architecture** (under a minute): Next.js, Clerk, Convex and n8n, signed webhooks, retries and idempotent write-backs, and role checks in Convex.

https://github.com/user-attachments/assets/1d3adbe0-f6f4-47c7-b58a-f26ee472fda4

Neighbourhood tool-lending board. Neighbours list tools they are willing to lend, ask to borrow from each other for a date range, and the owner approves or declines. When a request changes state, and when an approved loan is past its end date, a self-hosted n8n sends a notification or a daily reminder. In this take-home the "delivery" is a mock record; nothing is sent to a person.

**Live demo:** https://lendloop.187.127.210.74.sslip.io

## Quick start

Needs Node 24 and npm 11. From the repository root:

```bash
npm ci
cp .env.example .env.local   # set NEXT_PUBLIC_CONVEX_URL to the URL the next command prints
npx convex dev               # choose the local deployment that needs no account; keep it running
npm run dev                  # in a second terminal
```

Then open `http://localhost:3000`. Without Clerk keys the app still runs, but every protected route sends the visitor to a sign-in page that says sign-in is not available. Sign-in (Clerk), the backend settings and n8n are steps 4 to 6 of [Route A](docs/setup.md#route-a-no-docker-the-route-that-has-been-run). The Docker Compose route is [Route B](docs/setup.md#route-b-docker-compose-for-reviewers-verified-on-linux-docker).

The checks that need no keys: `npm run lint`, `npm run typecheck`, `npx vitest run` and `npm run build`.

## Links

- [Setup: prerequisites, Route A and Route B](docs/setup.md)
- [Environment variable names](docs/environment.md)
- [Verification: check commands, recorded results and checks not run](docs/verification.md)
- [Architecture](docs/architecture.md)
- [Security and data minimization](docs/security-and-data-minimization.md), with the [threat model](docs/security-and-data-minimization.md#threat-model)
- [n8n workflows](n8n/README.md), with the [failure path diagram](n8n/README.md#failure-path)
- [Automation contract](docs/automation-contract.md)
- [Production note](docs/production-note.md)
- [Feature notes](docs/features/README.md)
- [Changelog](CHANGELOG.md)

## What it does

What a visitor and a signed-in neighbour can do:

- **Anyone** sees a public list of tools that are available today: tool name and category only.
- **A signed-in neighbour** adds, edits and removes their own listings, browses other people's tools, asks to borrow for an inclusive UTC date range, and marks a loan returned. The owner approves or declines.
- **An admin** (from a server allowlist) removes any listing, sees all loans, and marks a lender trusted. An admin has no override over other people's requests.
- **n8n** receives a signed event for each request change, and at 09:00 UTC every day asks Convex which approved loans are overdue and records one mock reminder per loan per day.

## Stack

Next.js App Router, TypeScript, Clerk (sign-in), Convex (data and every business rule) and self-hosted n8n 2.50.20. n8n talks to Convex only through signed HTTP endpoints. See [docs/architecture.md](docs/architecture.md).

## Reviewer guide

### Where to look first

Business rules are pure functions in `convex/domain/` (no framework imports). The Convex functions around them handle identity, storage and transport.

| Path | What it shows |
| --- | --- |
| [`convex/domain/stateMachine.ts`](convex/domain/stateMachine.ts) | Borrow request states: pending to approved or declined (owner only), approved to returned (owner or borrower); no cancellation. |
| [`convex/domain/availability.ts`](convex/domain/availability.ts) | Request window, overlap with approved loans, overdue blocking and the pending-request limits. |
| [`convex/domain/dates.ts`](convex/domain/dates.ts) | UTC `YYYY-MM-DD` dates, inclusive ranges and day arithmetic that does not use the `Date` parser. |
| [`convex/domain/listing.ts`](convex/domain/listing.ts) | When an owner may edit or remove a listing, and soft removal by an admin that leaves requests untouched. |
| [`convex/domain/text.ts`](convex/domain/text.ts) | Free text: NFC, trimmed, length in code points, control and bidirectional characters refused, overlong values refused (never truncated). |
| [`convex/domain/catalog.ts`](convex/domain/catalog.ts) | Categories, conditions, statuses and numeric limits (name 2 to 80, description 500, loan 14 days, 10 pending requests). |
| [`convex/domain/errors.ts`](convex/domain/errors.ts) | The stable error codes every refusal uses. |
| [`convex/domain/dispatch.ts`](convex/domain/dispatch.ts) | Outbox retry policy: which answers are retried, backoff with deterministic jitter, 5 attempts, and the `N8N_WEBHOOK_URL` rule. |
| [`convex/domain/overdue.ts`](convex/domain/overdue.ts) | What counts as overdue, the reminder key and the 30 minute reservation of a loan handed to n8n. |
| [`convex/domain/events.ts`](convex/domain/events.ts) | Notification event contract v1: recipient per event type, dedupe key, event id and the payload allowlist. |
| [`convex/domain/automationContract.ts`](convex/domain/automationContract.ts) | Automation contract v1: paths, headers, the 300 second window, the 16384 byte cap, strict inbound parsers and receipt rules. |
| [`convex/domain/canonicalJson.ts`](convex/domain/canonicalJson.ts) | Canonical JSON v1, the exact bytes both sides sign. |
| [`convex/domain/authorization.ts`](convex/domain/authorization.ts) | Admin allowlist parsing and the role derived from the signed-in subject. |
| [`convex/lib/identity.ts`](convex/lib/identity.ts) | The caller comes from the Clerk session only; `requireViewer`, `ensureViewer` and `requireAdminAccess`, with the allowlist `LENDLOOP_ADMIN_CLERK_IDS` read on every call. |
| [`convex/tools.ts`](convex/tools.ts), [`convex/requests.ts`](convex/requests.ts), [`convex/loans.ts`](convex/loans.ts), [`convex/admin.ts`](convex/admin.ts) | Where those helpers guard each query and mutation, and where ownership is checked against the stored row. |
| [`convex/lib/signatures.ts`](convex/lib/signatures.ts) | HMAC-SHA-256 signing and the order of checks before any side effect. |
| [`convex/http.ts`](convex/http.ts) | The four signed `POST` routes n8n calls; every response is a stable code. |
| [`convex/automation.ts`](convex/automation.ts) | The dispatcher, the leases, the idempotent write-backs and the failure reports. |
| [`convex/schema.ts`](convex/schema.ts) | Tables and indexes. No role or contact field on `users`; receipt tables for idempotency. |
| [`n8n/workflows/request-notification.json`](n8n/workflows/request-notification.json) | Verifies the signed event, records a mock notification and writes the outcome back, signed. |
| [`n8n/workflows/daily-overdue.json`](n8n/workflows/daily-overdue.json) | 09:00 UTC run that pages through the overdue query and writes back one reminder per loan. |
| [`n8n/workflows/error-handler.json`](n8n/workflows/error-handler.json) | Sanitises a failed run to ids and a stable code and reports it to Convex. |

Then read the [threat model](docs/security-and-data-minimization.md#threat-model) and the [failure path](n8n/README.md#failure-path).

### Why there are so many tests

Start with what the tests cover, not with the count:

- **Business scenarios.** `tests/requests`, `tests/loans` and `tests/tools` run the real Convex queries and mutations in memory (`convex-test`): listing a tool, requesting it, approving, declining, marking returned, overlapping dates, the pending-request limit, expired requests and overdue reminders.
- **Authorization boundaries.** The same suites and `tests/admin` call functions as the wrong user: a caller who is not a party to a request gets `REQUEST_NOT_FOUND`, only the owner decides, and only an allowlisted admin reaches the admin functions.
- **Integration.** `tests/automation`, `tests/dispatch` and `tests/integration` cover the signed contract between Convex and n8n, including the JavaScript of the n8n Code nodes and shared golden vectors. The Playwright suites drive a browser; the Clerk journeys take two users from listing to return against a local Convex deployment.

`npx vitest run` on `aaafc2f` runs 5,823 tests in 131 files, all passing. That is a lot for an app of this size. The reason is that most tests are table-driven boundary and edge cases. Few of them are separate feature scenarios.

- `tests/` holds 416 `it.each` tables, 8 `describe.each` blocks and 2,454 plain `it(` or `test(` calls. 74 of the plain calls are in the Playwright suites (`tests/e2e`, `tests/accessibility`), which are outside the Vitest run. The other 2,380 plain calls and the 416 tables give 5,823 tests: each table row is its own test.
- The tables cover signing, canonical JSON, contract parsing, the state machine, dates and text limits, one row per boundary value or malformed input.
- The largest folder, `tests/integration`, runs the JavaScript of the n8n Code nodes in Node, and again in a `node:vm` context with the n8n task runner's replaced functions. The same golden-vector suite runs in both Node and the edge runtime.
- There is no property-based testing; no property-testing library is installed.

Tests per folder: integration 2,084, domain 1,227, unit 687, automation 385, dispatch 383, requests 246, overdue 236, tools 176, admin 154, outbox 114, loans 47, identity 42, public 42.

## Tests and checks

The full table, with what each command needs, is in [Verification](docs/verification.md#tests-and-checks).

- Need nothing: `npm run lint`, `npm run typecheck`, `npm run test:unit` (every Vitest suite), `npm run test:convex`, `npm run test:integration`, `npm run validate:workflows`, `npm run build`.
- Need Chrome: `npm run test:e2e`, `npm run test:a11y`.
- Need a running local n8n and Convex: `npm run test:integration:live`.
- Need a Clerk development instance and three test users: `npm run test:e2e:clerk`.
- Local development server: `npm run dev`.

CI (`.github/workflows/ci.yml`) runs install, lint, typecheck, unit, Convex tests and build. It does not run the browser, live or Clerk checks. Recorded results and the checks not run are in [Verification](docs/verification.md#recorded-results).

## Data minimization

Public data is tool name and category only. Every other surface carries the least its job needs, and nothing that identifies a person by contact detail. A user row holds only the sign-in issuer and subject, a creation time and an admin-set trusted flag. The field-by-field table, the threat model, signing and secret handling are in [Security and data minimization](docs/security-and-data-minimization.md). The signed HTTP contract is in [Automation contract](docs/automation-contract.md).

Pending requests are limited so one account cannot flood another's incoming list: at most 10 pending requests per borrower and no two overlapping pending requests for one tool. **The limit counts only pending requests that start today (UTC) or later.** A pending request whose start date has passed has expired: it counts toward neither limit and approval of it is refused. **Expired pending requests can still appear as pending** in the borrower's list and in the owner's incoming list, where approving them is refused.

## Known limits

- Admin lists, and the request lists, stop at 200 rows, newest first. The page says when a list is cut short. There is no paging.
- n8n answers `200` before the mock delivery. If n8n stops between the answer and the write-back, Convex has the event as `sent` with no delivery record.
- The event write-back is not bound to a delivery attempt: a late `failed` or `exhausted` callback about an earlier attempt can act on a later one in flight. This is an accepted v1 limitation and production prerequisite.
- There is one 09:00 UTC trigger and no catch-up run. If n8n is down at 09:00 UTC that day's reminders are not sent later; the next day's run covers every loan overdue then.
- Static data de-duplication in n8n is for the mock channel only. Delivery is at least once, not exactly once: Convex makes every outcome and reminder unique, but a real channel would need its own idempotency.
- `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` lets every Code node on that n8n read its whole environment. Run an n8n for LendLoop alone.
- The request lists compute the overdue flag inside a Convex query, so it can lag until the list is read again.
- Delivery is a mock. There is no signed contact lookup, so no real channel exists.
- Delivery failures (exhausted events and failed n8n runs) are shown to admins in the Delivery failures section of the admin page, read only; see the [failure path](n8n/README.md#failure-path). Recovering an exhausted event is still a manual step in the Convex dashboard.
