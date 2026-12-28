# LendLoop

Neighbourhood tool-lending board: neighbours list tools they are willing to lend, request to borrow from each other, and receive automated notifications and reminders.

## Stack

Next.js App Router, TypeScript, Clerk, Convex and self-hosted n8n. See [docs/architecture.md](docs/architecture.md).

## Prerequisites

- Node 24
- npm

## Install

```bash
npm ci
```

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm run lint` | Lint with ESLint |
| `npm run typecheck` | Typecheck with `tsc` |
| `npm run test:unit` | Run every Vitest suite (identity, domain, Convex functions, automation contract and integration tests) |
| `npm run test:convex` | Run the Convex function and domain suites, including the automation endpoints (`tests/automation`) |
| `npm run test:integration` | Run the Node-runtime contract tests: canonical JSON and signing against the shared golden vectors |
| `npm run validate:workflows` | Validate the exported n8n workflow JSON |
| `npm run test:integration:live` | Run the live integration tests |
| `npm run test:e2e` | Browser journeys that need no sign-in, keys or deployment (Playwright with the installed Chrome; builds and starts the app on a free port) |
| `npm run test:a11y` | Accessibility checks: axe-core with the WCAG 2.0 and 2.1 A and AA rules, labels, focus and live status |
| `npm run test:e2e:clerk` | Real Clerk sign-in journeys. Fails with a message, and never skips, until the Clerk test instance, a Convex deployment and two test users are set in the environment |
| `npm run build` | Production build |

Environment variable names are listed in `.env.example`. Local Convex and n8n setup is documented as those pieces are added. `LENDLOOP_WEBHOOK_SECRET` is the shared signing secret: set it in the Convex deployment environment and in the automation service's credential store, never in code or in the web app's local env file. It must be at least 32 bytes (UTF-8); a shorter value counts as not configured. With it unset or too short, the signed endpoints refuse every request. `N8N_WEBHOOK_URL` must use `https`; plain `http` is accepted only for a loopback host (`localhost`, `127.0.0.0/8`, `[::1]`), and any other `http` address counts as not configured, so nothing is sent to it.

The browser tests need Google Chrome installed on the machine (they use `channel: "chrome"`, not a downloaded browser). `test:e2e` and `test:a11y` force every Clerk and Convex setting empty, so they exercise the public and signed-out routes only. The signed-in screens are covered by view unit tests and by `test:e2e:clerk`, which has not been run because no Clerk test instance exists yet; see [TASK-QUALITY](docs/features/TASK-QUALITY.md).

## Data minimization

Public data is tool name and category only. Every other surface carries the least its job needs, and nothing that identifies a person by contact detail. The field-level decisions are:

- **Public list**: `name` and `category` of tools that are available today. No id, owner, condition, description or request data.
- **Signed-in views**: listings show `id`, `name`, `category`, `condition`, `description` and availability (My listings adds a lock flag). Requests show the tool name and category as they were when the request was made, the dates, the status and an overdue flag. An owner sees a short hashed label for each borrower, never an id, name or contact detail. Each request list reads at most 200 rows, newest first.
- **Admin views**: the same fields plus hashed labels for the lender and borrower and the trusted mark. No subject, issuer or contact data. Each admin list holds at most 200 rows, newest first; when a list is cut short the page says so, and there is no paging yet. The hashed label is a short, unsalted hash, not a secret: it holds no id or contact detail, but someone who already holds the ids could recompute it.
- **Automation events** (Convex to n8n): `schemaVersion`, `eventId`, `eventType`, `occurredAt`, the request's `id`, tool name, category, dates and status, the recipient as a user reference and role, and the idempotency key. No name, email address or phone number. Each workflow receives only the fields it needs.
- **Automation write-backs** (n8n to Convex): ids, an outcome and stable codes. No message text, payload or recipient. Owner, role, trusted flag, availability and overdue status are never accepted from n8n or the client; Convex derives them.
- **Errors, logs and stored rows** carry stable codes only. No secret, signature, stack trace or request body is ever logged or returned.

Pending requests are limited so one account cannot flood another's incoming list: at most 10 pending requests per borrower, and no two overlapping pending requests for one tool. A pending request whose start date is before today (UTC) has expired, can no longer be approved, and counts toward neither limit.

The full table, signing and secret handling are in [Security and data minimization](docs/security-and-data-minimization.md). The signed HTTP contract (headers, canonical JSON, endpoints, receipts and conflicts) is in [Automation contract](docs/automation-contract.md).

## Documentation

- [Architecture](docs/architecture.md)
- [Security and data minimization](docs/security-and-data-minimization.md)
- [Automation contract](docs/automation-contract.md)
- [Feature notes](docs/features/README.md)
- [Changelog](CHANGELOG.md)
