# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Project setup: Next.js App Router TypeScript skeleton, pinned dependencies, test runner, CI and documentation. See [TASK-SETUP-setup](docs/features/TASK-SETUP-setup.md).
- Sign-in and identity: Clerk sign-in link and route, protected dashboard shell, Convex auth configuration, server-derived user mapping and admin allowlist. See [TASK-IDENTITY-identity](docs/features/TASK-IDENTITY-identity.md).
- Lending rules: borrow request state machine, UTC inclusive date and availability rules, stable error codes, runtime validators, and reserved tables and indexes for tools, borrow requests and the notification outbox. See [TASK-DOMAIN-domain](docs/features/TASK-DOMAIN-domain.md).
- Public page: LendLoop name and tagline, and a public list of tools that are available today, showing only name and category, with accessible loading, empty and error states. See [TASK-PUBLIC](docs/features/TASK-PUBLIC.md).
- Listings: signed-in users can add, edit and remove their own tool listings (removal keeps history and is refused while a request is pending or approved), browse active tools with current availability and a category filter, and see their own listings. The owner is always taken from the session, and another user's, missing and removed listings give the same refusal. See [TASK-TOOLS](docs/features/TASK-TOOLS.md).
- Notification events (foundation): a versioned event contract for borrow request transitions with recipient mapping and stable keys (see [automation-contract](docs/automation-contract.md)), an optional strict payload on the notification outbox, and a helper that records one pending event per transition in the same transaction as the state change, without any network call. Delivery and the borrow request mutations that use it come later. See [TASK-OUTBOX](docs/features/TASK-OUTBOX.md).
- Borrowing: a signed-in neighbour can ask to borrow another neighbour's tool for a date range, the tool owner approves or declines, and the borrower or the owner marks the loan returned. Approval rechecks the tool, the start date, overdue loans and overlapping approved loans in the same step, so two approvals can never overlap. A repeated return changes nothing. Every step queues its notification event in the same transaction without calling any service. My requests and Incoming requests show each person only their own side, with no contact data. There is no cancellation and no admin override. See [TASK-BORROW](docs/features/TASK-BORROW.md).
- Admin: an admin (from the server allowlist only) can remove any listing without touching its requests or loans, view all loans with no contact data, and mark a lender trusted. The trusted badge grants no rights and is shown only in the admin view. Normal users and anonymous callers are refused on every admin function, and an admin still cannot decide or return requests they are not part of. A new protected Admin page, with a navigation link shown only to admins. Live signed-in checks are still to be done. See [TASK-ADMIN](docs/features/TASK-ADMIN.md).

- Signed automation contract (foundation): four signed `POST` endpoints for the automation service (overdue query, reminder write-back, event write-back, failure report) with HMAC-SHA-256 signatures, a plus or minus 5 minute replay window, event identity checks, canonical JSON with shared golden test vectors, strict payload schemas, and durable receipts so a repeated write-back returns the prior outcome, a reused key with another body is refused and a conflicting callback is refused. With no signing secret configured every request is refused. Errors are stable codes only. The overdue query returns an empty page and the event write-back does not yet change the outbox; those come with the dispatcher and overdue tasks. New documents: [security and data minimization](docs/security-and-data-minimization.md) and the full transport in [automation-contract](docs/automation-contract.md). Live n8n checks are still to be done. See [TASK-CONTRACT](docs/features/TASK-CONTRACT.md).
- Pending-request limits: a neighbour cannot hold two overlapping pending requests for one tool or more than ten pending requests in all, and My requests and Incoming requests read at most 200 rows, newest first. See [TASK-CONTRACT](docs/features/TASK-CONTRACT.md).
- New script `npm run test:integration` for the Node-runtime contract tests.

### Changed

- Notification event tool names now refuse control, line separator and bidirectional characters, the same rule as a listing name.
- The outbox helper now takes the borrow request id and builds the event from the stored row, so nothing the caller holds can reach the event. See [automation-contract](docs/automation-contract.md).
- `users` gains an optional `trustedLender` flag (absent means false); there is still no stored role. See [TASK-ADMIN](docs/features/TASK-ADMIN.md).
