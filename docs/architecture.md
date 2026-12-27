# Architecture

LendLoop is a neighbourhood tool-lending board. Neighbours list tools they are willing to lend, request to borrow from each other, and receive notifications and overdue reminders.

## Stack

- Next.js App Router with TypeScript for the web app.
- Clerk for authentication.
- Convex for data and all business rules.
- Self-hosted n8n for notifications and overdue reminders.
- Vitest for unit tests; lint with ESLint; typecheck with `tsc`.

## Planned folder layout

- `app/`, `components/`, `features/`: UI only. No authorization or business rules.
- `convex/`: schema, public functions that authorize every call, `domain/` (pure rules with no framework imports), `lib/` (identity, validators, outbox, signatures), `http.ts` and `crons.ts`.
- `n8n/workflows/`: exported workflow JSON with no secrets.
- `lib/`: small framework-free helpers shared by the web app.
- `tests/`: unit tests, end-to-end tests and fixtures.
- `docs/`: architecture, feature notes and later security and data-minimization notes.

## Dependency direction

UI → Convex API → domain.

n8n talks to Convex only through signed HTTP endpoints. Convex never calls n8n from a mutation; it records an outbox event in the same mutation as the state change.

## Rules that shape the design

- Convex is authoritative: every protected function authenticates, checks ownership or admin role, and validates the state transition. Hidden UI controls are not authorization.
- Owner, role, trusted flag, availability and overdue status are never accepted from the client or from n8n.
- Dates are inclusive date-only ranges in UTC.
- Public data is tool name and category only.
- No secrets in code, fixtures, logs or workflow JSON. `.env.example` lists names only.

## What this setup commit contains

- The Next.js skeleton: root layout, a public placeholder page and global styles.
- `lib/brand.ts` with the product name and tagline.
- Tooling: TypeScript, ESLint, Vitest, exact pinned dependencies and a lockfile.
- CI that installs, lints, typechecks, runs unit tests and builds.
- Documentation, pull request template and changelog.

Convex, Clerk, n8n and all feature logic are added by later tasks.
