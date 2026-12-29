# Production note

This note separates what the take-home delivers today from what would be needed before real neighbours use LendLoop. Nothing in the second part has been built, run or tested.

## Part 1: current take-home scope

- Runs locally: Next.js dev server, a local Convex deployment, a local n8n 2.50.20, and optionally a Clerk development instance. All on free or self-hosted tiers, no paid dependency.
- Notification and reminder delivery is a **mock**: a record in n8n's static data. Nothing reaches a person. There is no contact lookup.
- Real Clerk sign-in journeys run against a Clerk development instance with synthetic test users; they were extended to the signed-in flows. They passed 21 of 21 on `bc01eb2`; later commits include code changes, among them the Clerk journey extensions in `c0dbcec` and the design changes in `cf89f3e`.
- The Docker Compose reviewer route was verified on a Linux Docker host on `14f359a`: n8n and the web app start, ports 5678 and 3000 bind to `127.0.0.1` only, and the three workflow imports succeed.
- The 09:00 UTC schedule firing has not been observed; it was exercised by hand.
- Convex enforces every rule and keeps every uniqueness guarantee; n8n only sends and reports back.
- CI runs lint, typecheck, unit, Convex tests and build only.

## Part 2: recommendations before production

### Hosting and TLS

- Host the web app on a platform with managed TLS; use a Convex cloud deployment (separate development and production deployments) and a Clerk production instance with its own domain.
- Run n8n on its own host, behind a reverse proxy that terminates TLS, with the editor not exposed to the internet (VPN or allowlist) and only `/webhook/lendloop/v1/events` reachable from Convex. `N8N_WEBHOOK_URL` and `LENDLOOP_CONVEX_SITE_URL` must be `https`; the code already refuses plain `http` for non-loopback hosts.
- n8n needs `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` for its Code nodes, which exposes the whole environment to every Code node. Dedicate the instance to LendLoop and give it only the variables it needs, or move signing out of Code nodes.
- Remove `N8N_SECURE_COOKIE=false` and host networking from the reviewer Compose file; do not reuse that file.
- The web app already sends a Content Security Policy and the other browser security headers (see [security headers](security-and-data-minimization.md#security-headers)). Before production, send `Strict-Transport-Security` from the TLS proxy, and replace `'unsafe-inline'` in `script-src` with a per-request nonce.

### Secrets and rotation

- Keep secrets in the platform's secret store, never in the repository or exports. Generate `LENDLOOP_WEBHOOK_SECRET` as at least 32 random bytes, and set `N8N_ENCRYPTION_KEY` once and back it up with the n8n data.
- Rotation today is a hard cut: change it in the Convex deployment and in the n8n environment together; requests signed with the old value are refused until both match. There is no second accepted secret. Add one (a current and a previous value accepted for a window) before rotating on a live system.
- **Replay window and key versioning.** The signature carries a version (`v1`) and requests are accepted within plus or minus 300 seconds, but nothing stores seen signatures, so a captured request can be replayed inside the window (idempotency keys make the effect repeat-safe, not impossible). Add a key identifier to the signed headers so two secrets can be live during rotation, and decide whether the window should be shorter or backed by a seen-request check.
- **Separate secrets per direction.** One secret signs both Convex to n8n and n8n to Convex. Use a different secret for each direction so that a leak from one side cannot sign requests for the other, and so each can be rotated alone.
- Rotate Clerk keys per Clerk's guidance; keep `CLERK_SECRET_KEY` out of the browser bundle.

### Observability

- Convex and n8n log no payloads by design. Add metrics and alerts: outbox rows pending past their retry time, exhausted events, failure reports, overdue run failure (`REMINDER_RUN_INCOMPLETE`), no run at 09:00 UTC, and signature refusals.
- n8n execution data is saved as `none` for the notification and overdue workflows to keep tool names and signed bodies out of its database. Alerting must therefore come from Convex's failure records and n8n's process health, not from execution history.

### Delivery

- Replace the mock with a real channel through a new signed contact lookup that returns only the one destination needed, and give that channel its own idempotency key at the provider. Delivery is at least once today, not exactly once.
- n8n answers `200` before the delivery. For a real channel, answer after delivery or bind the write-back to a delivery attempt (an accepted v1 limitation and production prerequisite).
- Add a catch-up for a missed 09:00 UTC run (a second trigger or a check on start); today a down day is skipped.
- Decide how an exhausted event is replayed in the product. Today an operator recovers one by editing its outbox row in the Convex dashboard (see below).
- **Email bounce handling and provider rate limits.** If the channel is email, handle bounces and complaints (stop sending to an address that bounces, and record it), and respect the provider's sending limits with a queue and backoff, so a burst of reminders does not get the account throttled or blocked.

### Retention and backups

- Define retention for `automationReceipts`, `overdueQueryReceipts`, `overdueReminders`, outbox rows, failure reports and returned or declined requests; none are removed today, and the overdue query receipts hold tool names and borrower references.
- Use Convex's backup and export on a schedule and test a restore. Back up n8n's database and the workflow exports; the exports in the repository are the source of truth for the workflows.
- Provide account and data deletion for a person (users, requests, listings), consistent with the privacy notice.

### Abuse controls and rate limits

- Today's limits: 10 pending requests per borrower, no overlapping pending requests per tool, 16384 byte inbound bodies, 200 row lists. There is no rate limit on sign-in, listing creation or request creation.
- Add per-user rate limits on mutations, a cap on listings per user, rate limiting and an allowlist at the proxy in front of the signed endpoints, and automated sign-up protection (Clerk). Inside Convex, the signed endpoints rely on the replay window, receipts and the body limit instead; why a rate limit is not added there is in [Replay window, idempotency and rate limiting](security-and-data-minimization.md#replay-window-idempotency-and-rate-limiting).
- Add paging to the 200 row lists, and a way to reach a lender beyond the newest 200 in the admin page.

### Audit trail and admin recovery

- **Audit trail.** Admin actions (removing a listing, marking a lender trusted) are not recorded as an audit log with who, what and when. Add an append-only record of admin actions and of changes to the admin allowlist, and decide how long to keep it.
- **Exhausted events today: operator recovery.** An operator with access to the Convex deployment can resend an exhausted event by editing its `notificationOutbox` row in the Convex dashboard (status back to `pending`, `attemptCount` and `nextAttemptAt` to `0`, nothing else changed); the 60 second sweep then sends it under its original event id and idempotency key. The steps are in [Recovering an exhausted event](automation-contract.md#recovering-an-exhausted-event). This is a manual database edit: it needs deployment access, is not checked by LendLoop's rules, and leaves no LendLoop audit entry.
- **Admin recovery for production.** There is no in-app replay of exhausted events and no undo for an admin removal. Add an admin-visible, authorized way to replay an exhausted event under its original id and key, and to restore a removed listing, each with an audit entry, so that operators no longer edit rows by hand. Also decide how to regain admin access if the allowlist is lost or wrong (it is a Convex deployment setting).

### Dependency updates and vulnerability response

- Dependencies and the pinned images (n8n, Node) are fixed versions today. Turn on automated dependency update proposals and a vulnerability alert feed for the repository, run `npm audit` in CI, and review and apply security updates on a stated schedule (for example critical ones within days).
- Keep n8n current on supported releases, and re-run the live check and the manual checks in [n8n/README.md](../n8n/README.md) after each n8n upgrade, because the Code node runner behaviour the workflows depend on is version specific.
- Name who triages an advisory, how a fix is shipped and how a leaked or affected secret is rotated.

### Operational ownership and incident handling

- Name an owner for each of: Convex deployment, Clerk instance, n8n host, secret rotation, on-call for failed reminders.
- Write a runbook for: a leaked secret (rotate both sides, review receipts), n8n down at 09:00 UTC, a flood of requests, an exhausted event backlog, and a rollback of a deploy. Keep the workflow exports in version control and re-import them with the steps in [n8n/README.md](../n8n/README.md).
- Run the signed-in Clerk journeys, a screen reader pass and the Docker route once before launch, and add the integration, browser and accessibility checks to CI.

### Privacy and free-tier limits

- The data kept is minimal (see [security and data minimization](security-and-data-minimization.md)): an opaque sign-in identity, listings, requests and their dates. Add a privacy notice and a stated legal basis before collecting real data; Clerk holds the email addresses, not LendLoop.
- Free tiers have limits on function calls, storage, bandwidth, monthly active users and webhook or workflow executions. Check the current limits of Clerk, Convex and the hosting plan against expected use before launch; the 60 second sweep and the daily overdue run are the steady load. No limit was measured here.
- Self-hosted n8n has no licence fee, but its host, backups and upgrades are a running cost and a duty.
