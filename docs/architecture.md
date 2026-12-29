# Architecture

LendLoop is a neighbourhood tool-lending board. Neighbours list tools they are willing to lend, request to borrow from each other, and receive notifications and overdue reminders. In this take-home the notification and reminder "delivery" is a mock record; nothing is sent to a person.

## Stack

- Next.js App Router with TypeScript for the web app.
- Clerk for authentication.
- Convex for data and all business rules.
- Self-hosted n8n (2.50.20 was used for every live check) for notifications and overdue reminders.
- Vitest for unit, Convex and integration tests; Playwright with axe-core for browser and accessibility checks; ESLint; `tsc`.

## Planned folder layout

The first skeleton held only the web app, with Convex, Clerk and n8n added by later tasks. All of them are now present, and the layout below describes the repository as it stands.

- `app/`: routes. `app/(public)` (the public list), `app/(auth)/sign-in`, and `app/(app)` for the protected pages: `dashboard`, `tools` (and `tools/[toolId]/request`), `my-listings`, `my-requests`, `incoming-requests`, `admin`. `proxy.ts` sends a signed-out visitor away from protected paths.
- `components/`, `features/`: UI only. No authorization or business rules.
- `lib/`: small framework-free helpers (brand, sign-in path rules, Convex address check).
- `convex/`: `schema.ts`; public functions (`publicTools`, `tools`, `requests`, `loans`, `admin`) that authorize every call; `automation.ts` (internal functions: dispatcher, overdue selection, write-back application); `http.ts` (the four signed endpoints); `crons.ts` (the 60 second outbox sweep); `auth.config.ts`; `domain/` (pure rules, no framework imports); `lib/` (identity, validators, outbox, signatures).
- `n8n/workflows/`: three exported workflows with no secrets. `n8n/README.md` documents them.
- `scripts/`: `validate-workflows.mjs` (static check, and `--live` check) and `e2e-clerk.mjs`.
- `tests/`: unit, Convex, integration, browser (`e2e`, `accessibility`) tests and fixtures.
- `docs/`: this file, [security and data minimization](security-and-data-minimization.md), the [automation contract](automation-contract.md), the [production note](production-note.md) and the [feature notes](features/README.md).

## Dependency direction

UI → Convex API → domain.

n8n talks to Convex only through signed HTTP endpoints. A Convex mutation never calls n8n: it records an outbox event in the same transaction as the state change, and a separate internal action posts it.

## Request flow

1. A signed-in neighbour acts in the browser. The Convex client sends the Clerk token. Every public function reads the identity from `ctx.auth.getUserIdentity()`, maps it to a `users` row, checks ownership or the admin allowlist (`LENDLOOP_ADMIN_CLERK_IDS`), and validates the state transition (`pending → approved → returned`, `pending → declined`).
2. The mutation changes the request and, in the same transaction, writes one `pending` row to `notificationOutbox` with a strict payload (no contact data).
3. A scheduled sweep (every 60 seconds) finds due outbox rows and schedules the dispatcher. The dispatcher takes a short lease, signs the payload and posts it to n8n at `N8N_WEBHOOK_URL`. It retries only network errors, timeouts and retryable statuses, up to five attempts, then marks the event exhausted.
4. n8n verifies the signature, time window, event id and schema before any side effect, records a mock notification, and writes the outcome back to Convex through the signed event write-back endpoint. Convex applies it to the outbox row and stores a receipt, so a repeat returns the stored outcome.
5. Every day at 09:00 UTC an n8n schedule calls the signed overdue query. Convex selects approved loans whose end date is before the server's UTC date, reserves each returned loan for 30 minutes, and answers with a deterministic reminder key per loan. n8n records a mock reminder and writes each outcome back; Convex keeps one reminder row per loan and UTC day.
6. A failed n8n run is reported by the error workflow to the signed failure endpoint; an admin sees exhausted events and failure reports in the Delivery failures section of the admin page, which reads `admin:listDeliveryFailures`.

## Rules that shape the design

- Convex is authoritative: every protected function authenticates, checks ownership or admin role, and validates the state transition. Hidden UI controls are not authorization.
- Owner, role, trusted flag, availability and overdue status are never accepted from the client or from n8n.
- Dates are inclusive date-only ranges in UTC. Overdue reminders run at 09:00 UTC, one per loan per day. There is no catch-up run.
- Public data is tool name and category only.
- No secrets in code, fixtures, logs or workflow JSON. `.env.example` lists names only.
- Request and admin lists read at most 200 rows, newest first, with no paging.
- Delivery is at least once, not exactly once. Uniqueness is enforced in Convex (outbox key, receipts, one reminder per loan and day); n8n's memory only avoids repeating mock work.

## Environments

- **Local, no Docker:** `npm run dev`, `npx convex dev` (local deployment), local n8n, optional Clerk development instance. This is the route that has been run.
- **Docker Compose:** n8n (and optionally the web app) in containers on a Linux host, Convex on the host. **Verified** on `14f359a`. See [Route B in the setup guide](setup.md#route-b-docker-compose-for-reviewers-verified-on-linux-docker).
- **Production:** not built. See the [production note](production-note.md).

## Verification

CI runs install, lint, typecheck, unit, Convex tests and build. The integration, workflow validator, browser, accessibility, live and Clerk checks are run by hand; see [Verification](verification.md#tests-and-checks).
