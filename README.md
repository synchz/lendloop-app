# LendLoop

[![LendLoop demo video: browse, borrow request, approval, return and admin](docs/demo/lendloop-demo-preview.png)](docs/demo/lendloop-demo.mp4)

**[Watch the two-minute demo video](docs/demo/lendloop-demo.mp4)**, which walks through the public page, browsing, a borrow request between two neighbours, approval and return, and the admin panel.

Neighbourhood tool-lending board. Neighbours list tools they are willing to lend, ask to borrow from each other for a date range, and the owner approves or declines. When a request changes state, and when an approved loan is past its end date, a self-hosted n8n sends a notification or a daily reminder. In this take-home the "delivery" is a mock record; nothing is sent to a person.

What a visitor and a signed-in neighbour can do:

- **Anyone** sees a public list of tools that are available today: tool name and category only.
- **A signed-in neighbour** adds, edits and removes their own listings, browses other people's tools, asks to borrow for an inclusive UTC date range, and marks a loan returned. The owner approves or declines.
- **An admin** (from a server allowlist) removes any listing, sees all loans, and marks a lender trusted. An admin has no override over other people's requests.
- **n8n** receives a signed event for each request change, and at 09:00 UTC every day asks Convex which approved loans are overdue and records one mock reminder per loan per day.

## Stack

Next.js App Router, TypeScript, Clerk (sign-in), Convex (data and every business rule) and self-hosted n8n 2.50.20. n8n talks to Convex only through signed HTTP endpoints. See [docs/architecture.md](docs/architecture.md).

## Prerequisites

| Need | Version | For |
| --- | --- | --- |
| Node | Node 24 (`engines`: `>=24`) | everything |
| npm | 11 | everything |
| Google Chrome | installed on the machine | `test:e2e`, `test:a11y`, `test:e2e:clerk` (the tests use the installed Chrome, not a downloaded browser) |
| n8n | 2.50.20 (the version the workflows were run on) | the workflows; `npx n8n` or the Docker route |
| A Clerk **development** instance | free tier | real sign-in only |
| Docker with Compose v2 | any current | only the Docker Compose route below |

No paid service is needed. The Clerk, Convex and n8n free or self-hosted tiers are enough; see [docs/production-note.md](docs/production-note.md) for what changes at production scale.

## Route A: no Docker (the route that has been run)

All commands from the repository root.

1. **Install.** `npm ci`
2. **Environment file.** `cp .env.example .env.local` and fill in only the names whose "Where it is set" column says web app. Leave the Convex deployment, n8n and browser-test names empty in `.env.local`: the signing secret and the n8n encryption key must not go into the web app's env file. `.env.local` is ignored by git; never commit values. The names are listed in [Environment variable names](#environment-variable-names).
3. **Local Convex.** Run `npx convex dev`. When it asks, choose the local deployment that needs no account. It prints the deployment URL (put it in `NEXT_PUBLIC_CONVEX_URL` in `.env.local`) and the HTTP actions address. Keep the HTTP actions address for `LENDLOOP_CONVEX_SITE_URL`, which is set in the environment of the n8n process (step 6) and in the environment of the live check command (`npm run test:integration:live`), **not** in `.env.local`. Keep `npx convex dev` running; it pushes `convex/` as you edit.
4. **Backend settings in the Convex deployment** (not in `.env.local`). Use `npx convex env set <NAME> <value>` for `LENDLOOP_WEBHOOK_SECRET` (random, at least 32 bytes), `N8N_WEBHOOK_URL` (`http://127.0.0.1:5678` for a local n8n), `LENDLOOP_ADMIN_CLERK_IDS` (your Clerk user ID, once you have one) and `CLERK_JWT_ISSUER_DOMAIN`.
   **Warning:** a value typed on the command line can stay in your shell history and be visible in the process list while the command runs. For the signing secret, avoid typing it inline: read it from a prompt or a file into a shell variable that is not exported and not echoed, then pass the variable, for example `read -rs LENDLOOP_SECRET` followed by `npx convex env set LENDLOOP_WEBHOOK_SECRET "$LENDLOOP_SECRET"`. The variable expands in your shell, so the value is still passed as an argument and can show in the process list for a moment; it stays out of the history. Check `npx convex env set --help` for an option that reads from a file or from standard input before relying on one. The Convex dashboard (Settings, Environment Variables) is another way that never puts the value on a command line.
5. **Clerk development instance.** Create an application in the Clerk dashboard (free), enable email sign-in, create a JWT template named `convex` as Clerk's Convex guide describes, and copy the publishable key and secret key into `.env.local`. Put the template's issuer domain in `CLERK_JWT_ISSUER_DOMAIN` in the Convex deployment (step 4); only the Convex deployment reads it (`convex/auth.config.ts`). A copy in `.env.local` is optional. Without Clerk keys the app still runs, but every protected route sends the visitor to a sign-in page that says sign-in is not available.
6. **Local n8n.** Start n8n with the settings in [n8n/README.md](n8n/README.md#required-n8n-settings) in its environment (at least `LENDLOOP_WEBHOOK_SECRET` with the same value as Convex, `LENDLOOP_CONVEX_SITE_URL`, `N8N_ENCRYPTION_KEY` (a random value you keep; n8n uses it to encrypt what it stores), `N8N_LISTEN_ADDRESS=127.0.0.1`, `N8N_HOST=127.0.0.1`, `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`, `NODE_FUNCTION_ALLOW_BUILTIN=crypto`, `N8N_RUNNERS_TASK_TIMEOUT=300`, `GENERIC_TIMEZONE=UTC`, `TZ=UTC`), for example `npx n8n@2.50.20`. Listening on loopback only matters: otherwise the editor and its first-run setup page are reachable from the local network, and anyone who reaches them can create the owner account and add Code nodes, which can read the whole environment (including the signing secret). **Create the n8n owner account right after the first start.** Import the three workflows, the error handler first:
   ```bash
   npx n8n@2.50.20 import:workflow --input=n8n/workflows/error-handler.json
   npx n8n@2.50.20 import:workflow --input=n8n/workflows/request-notification.json
   npx n8n@2.50.20 import:workflow --input=n8n/workflows/daily-overdue.json
   ```
   Then open the editor (`http://127.0.0.1:5678`), check each of the two main workflows names **LendLoop error handler** under Settings, then activate all three. Details, recovery and the rebinding steps are in [n8n/README.md](n8n/README.md).
7. **Run the app.** `npm run dev`, then open `http://localhost:3000`.

Sign-in note: the real Clerk sign-in journeys (`npm run test:e2e:clerk`) run against a Clerk development instance with three synthetic test users. They were extended to cover listings, a two-user request, approval, decline and return, the admin page, sign-out, the keyboard and axe on the signed-in pages; they passed 21 of 21 on `bc01eb2` (see the recorded results below); later commits change documentation only. The script refuses live Clerk keys (it names the setting, never the value). On a new device Clerk asks for an email verification code after the password; for test addresses of a development instance (`+clerk_test`) the journeys type Clerk's documented fixed test code. The signed-out pages, the redirects of protected routes and the accessibility checks of the signed-out pages have been run (see [Tests and checks](#tests-and-checks)).

## Route B: Docker Compose for reviewers (verified on Linux Docker)

**Verified on a Linux Docker host (Docker 29.9.2, Docker Compose v5.6.1) on `14f359a`.** See the recorded results below. It is provided for a reviewer who has Docker, and any failure on another host is a documentation defect to report.

What it covers: `docker-compose.yml` runs **n8n 2.50.20** with the required settings and the workflow folder mounted read-only. An optional `web` profile builds the Next.js app from the `Dockerfile`. **Convex is not in the Compose file**: run it on the host as in Route A step 3 (`npx convex dev`), because the Convex backend image is not pinned here and was not tried.

The containers use `network_mode: host` (Linux hosts). That is on purpose: n8n only accepts a plain `http` Convex address on a loopback host, and the Convex address from a container's own network would not be loopback. On macOS and Windows host networking does not work the same way; use Route A for n8n there.

```bash
# 1. Convex on the host (Route A steps 3 and 4), keep it running.
npx convex dev

# 2. Names only in this file. Put the values in your shell or an untracked .env file
#    next to docker-compose.yml: LENDLOOP_WEBHOOK_SECRET, LENDLOOP_CONVEX_SITE_URL,
#    N8N_ENCRYPTION_KEY.
docker compose config --quiet  # checks the file; it fails if a required name is unset
# Do not run plain `docker compose config`: it prints the resolved values,
# including the signing secret and the encryption key.

# 3. n8n
docker compose up -d n8n
# On first boot n8n runs its database migrations. Wait until
# http://127.0.0.1:5678/healthz/readiness returns 200 before the imports below.
# Open http://127.0.0.1:5678 and create the owner account now, before the imports.
docker compose exec n8n n8n import:workflow --input=/workflows/error-handler.json
docker compose exec n8n n8n import:workflow --input=/workflows/request-notification.json
docker compose exec n8n n8n import:workflow --input=/workflows/daily-overdue.json
docker compose restart n8n
# Then in the editor: check the error workflow link of the two main workflows, activate all three.

# 4. Optional: the web app in a container (needs the Clerk and Convex names below as build arguments)
docker compose --profile web up --build web
```

Stop with `docker compose down` (workflow data stays in the `n8n_data` volume; `docker compose down -v` deletes it).

## Environment variable names

Names only. [.env.example](.env.example) is the list to copy; set values locally and never commit them.

| Name | Where it is set | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | web app | Clerk browser key |
| `CLERK_SECRET_KEY` | web app | Clerk server key (private) |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex deployment (a copy in `.env.local` is optional) | Issuer Convex trusts; read only by `convex/auth.config.ts` |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL` | web app | Sign-in path (only `/sign-in` and below are accepted) |
| `NEXT_PUBLIC_CONVEX_URL` | web app | Convex deployment URL |
| `LENDLOOP_CONVEX_SITE_URL` | n8n environment (and the live check command) | Convex HTTP actions address n8n calls; `https`, or `http` for a loopback host only |
| `LENDLOOP_ADMIN_CLERK_IDS` | Convex deployment | Comma-separated admin allowlist |
| `N8N_WEBHOOK_URL` | Convex deployment | n8n address events are posted to; `https`, or `http` for a loopback host only |
| `LENDLOOP_WEBHOOK_SECRET` | Convex deployment and n8n environment, **not** the web app | Shared signing secret, at least 32 bytes (UTF-8). Shorter or unset: every automation request is refused |
| `LENDLOOP_E2E_USER_EMAIL`, `LENDLOOP_E2E_USER_PASSWORD`, `LENDLOOP_E2E_OWNER_EMAIL`, `LENDLOOP_E2E_OWNER_PASSWORD`, `LENDLOOP_E2E_ADMIN_EMAIL`, `LENDLOOP_E2E_ADMIN_PASSWORD` | the environment of `test:e2e:clerk` only (never passed to the app server) | Clerk development test users: an ordinary user (the borrower), a second ordinary user who owns listings, and an admin |
| `LENDLOOP_LIVE_N8N_URL` | the environment of `test:integration:live` | n8n address for the live check; default `http://127.0.0.1:5678`, loopback only |

The n8n process settings are set in the environment of the n8n process and are listed, with their purpose, in [n8n/README.md](n8n/README.md#required-n8n-settings) and in `.env.example`:

| Name | Purpose |
| --- | --- |
| `N8N_ENCRYPTION_KEY` | Key n8n uses to encrypt what it stores. Required by the Docker Compose route. Private. |
| `N8N_BLOCK_ENV_ACCESS_IN_NODE` | `false`, so Code nodes can read the signing secret |
| `NODE_FUNCTION_ALLOW_BUILTIN` | `crypto` |
| `N8N_RUNNERS_TASK_TIMEOUT` | at least `300` |
| `GENERIC_TIMEZONE`, `TZ` | `UTC` |
| `WEBHOOK_URL` | public base address of this n8n |
| `N8N_LISTEN_ADDRESS`, `N8N_HOST` | `127.0.0.1`, so a local n8n listens on loopback only |

## Tests and checks

| Command | What it does | Needs |
| --- | --- | --- |
| `npm run lint` | ESLint | nothing |
| `npm run typecheck` | `tsc --noEmit` | nothing |
| `npm run test:unit` | Every Vitest suite | nothing |
| `npm run test:convex` | Convex function, domain and automation suites | nothing (in-memory Convex test runtime) |
| `npm run test:integration` | Node-runtime contract tests: canonical JSON, signing, the n8n Code nodes run in Node and in a vm context, validator against broken copies | nothing |
| `npm run validate:workflows` | Static check of the three exports (no secrets, no instance id, webhook path, 09:00 UTC schedule, error workflow links, Code nodes compile) | nothing |
| `npm run test:integration:live` | Signed requests to a running local n8n: seven refusals, one valid event, then the repeat answered `duplicate` | local n8n 2.50.20 with the three workflows active; `LENDLOOP_WEBHOOK_SECRET` and `LENDLOOP_CONVEX_SITE_URL` in n8n and in the command's environment; local Convex. Exits 1 and names the missing prerequisite; never skips |
| `npm run test:e2e` | Browser journeys that need no sign-in | Chrome; builds and starts the app on a free port with every Clerk and Convex setting forced empty |
| `npm run test:a11y` | axe-core (WCAG 2.0 and 2.1 A and AA), labels, focus, live status | Chrome; builds the app |
| `npm run test:e2e:clerk` | Real Clerk sign-in journeys: sign-in, navigation, the `/admin` refusal, skip links, 360 px; listings (add, browse, filter, edit, remove); two users (request, approve, decline, return, both scoped views); the admin lists and the trusted-lender mark; sign-out; keyboard and axe on the signed-in pages | Clerk development instance, Convex deployment, three test users (names above). Exits 1 and names the missing settings, or the settings that hold a live Clerk key; never skips. Passed 21 of 21 on `bc01eb2`; later commits change documentation only. |
| `npm run build` | Production build | nothing |

CI (`.github/workflows/ci.yml`) runs install, lint, typecheck, unit, Convex tests and build. It does not run the browser, live or Clerk checks.

### Recorded results

Keyless gates passed on the latest release commit (verified on `17197fc` and re-verified on the final main HEAD; only documentation changed after `bc01eb2`): lint, typecheck, `test:unit` (5,723 tests across 129 files), `test:convex` (3,052 tests across 76 files), `test:integration` (2,084 tests across 21 files), `validate:workflows`, build, `test:e2e` (48 tests), `test:a11y` (25 tests) and `npm audit` (0 vulnerabilities).

Real Clerk and local Convex browser E2E (`npm run test:e2e:clerk`): 21 of 21 passed on `bc01eb2`. It covers the owner, borrower and admin journeys, real JWT issuer and audience verification, keyboard focus and automated WCAG A/AA checks. Later commits change documentation only.

Live checks against local Convex and n8n 2.50.20 on `c0dbcec` (the 9 of 9 live integration check on `a602a6c`; code under `convex/` and `n8n/` has had no runtime change since), see [n8n/README.md](n8n/README.md):

- Convex dispatcher to n8n delivery, and signed duplicate resends.
- Worker crash lease recovery (120 s) and exponential backoff exhaustion after 5 attempts, with the failure inspected through `admin:listDeliveryFailures`.
- The imported, active workflow was confirmed to use `0 9 * * *` in UTC; the 09:00 UTC firing itself was not observed. Static data persistence across an n8n restart, editor import with Error workflow rebinding, and a live 409 callback state conflict.
- The public loading state and the minimal `publicTools:list` response.

Route B (Docker Compose) on a Linux Docker host (Docker 29.9.2, Docker Compose v5.6.1) on `14f359a`:

- `docker compose config --quiet` passed.
- The `Dockerfile` (`node:24.24.0-bookworm-slim`) built, and `docker.n8n.io/n8nio/n8n:2.50.20` started, with `docker compose --profile web up -d --build`.
- `ss -ltnp` showed ports `5678` (n8n) and `3000` (Next.js) bound to `127.0.0.1` only, with no `0.0.0.0` or `::` listener.
- `http://127.0.0.1:5678/healthz` and `/healthz/readiness` returned 200 (`{"status":"ok"}`), and `http://127.0.0.1:3000/` returned 200 (`<title>LendLoop</title>`).
- The three workflow imports (`error-handler.json`, `request-notification.json`, `daily-overdue.json`) succeeded once `/healthz/readiness` returned 200, after the first-boot migrations finished.

### Not run

- Manual screen reader pass (NVDA, VoiceOver or JAWS): not run. This is an accepted exception. Automated keyboard and axe-core WCAG A/AA checks ran instead, and full WCAG conformance is not claimed.
- Live execution of the manual Convex dashboard recovery procedure for an exhausted outbox row. It was verified by code inspection against `convex/schema.ts` and `convex/automation.ts`.

## Data minimization

Public data is tool name and category only. Every other surface carries the least its job needs, and nothing that identifies a person by contact detail. A user row holds only the sign-in issuer and subject, a creation time and an admin-set trusted flag. The field-by-field table, signing and secret handling are in [Security and data minimization](docs/security-and-data-minimization.md). The signed HTTP contract is in [Automation contract](docs/automation-contract.md).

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

## Documentation

- [Architecture](docs/architecture.md)
- [Security and data minimization](docs/security-and-data-minimization.md)
- [Production note](docs/production-note.md)
- [Automation contract](docs/automation-contract.md)
- [n8n workflows](n8n/README.md)
- [Feature notes](docs/features/README.md)
- [Changelog](CHANGELOG.md)
