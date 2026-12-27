# LendLoop

Neighbourhood tool-lending board. Next.js App Router + TypeScript, Clerk auth, Convex for data and all business rules, self-hosted n8n for notifications and overdue reminders.

## Layout

- `app/`, `components/`, `features/`: UI only. No authorization or business rules.
- `convex/`: schema, public functions (authorize every call), `domain/` (pure rules, no framework imports), `lib/` (identity, validators, outbox, signatures), `http.ts`, `crons.ts`.
- `n8n/workflows/`: exported workflow JSON (no secrets).
- `tests/`: E2E and fixtures. `docs/`: architecture, security and data minimization, production note.

Dependency direction: UI → Convex API → domain; n8n talks to Convex only through signed HTTP endpoints.

## Commands

- Dev: `npm run dev` · Convex: `npx convex dev` · n8n: `npx n8n`
- Lint `npm run lint` · Typecheck `npm run typecheck` · Unit `npm run test:unit` · Convex tests `npm run test:convex` · E2E `npm run test:e2e` · Workflow check `npm run validate:workflows` · Build `npm run build`

## Required checks before review

Lint, typecheck, unit, Convex tests, workflow validator and build pass on the exact commit under review. Report skipped checks as not run.

## Rules

- Convex is authoritative: every protected query/mutation authenticates, checks ownership or admin role and validates the state transition. Hidden UI controls are not authorization.
- Never accept owner ID, role, trusted flag, availability or overdue status from the client or from n8n.
- Dates are inclusive date-only ranges in UTC. Overdue reminders run at 09:00 UTC, one per loan per day.
- Public data is tool name and category only.
- No secrets in code, fixtures, logs or workflow JSON; `.env.example` lists names only.
- Work from an approved task: stay inside its paths, write tests first, and never push, merge or change repository visibility without owner approval.
