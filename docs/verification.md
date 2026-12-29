# Verification

Every check command, what it needs, and the results recorded so far. Why the Vitest count is large is explained in the [reviewer guide](../README.md#why-there-are-so-many-tests).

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
| `npm run test:e2e:clerk` | Real Clerk sign-in journeys: sign-in, navigation, the `/admin` refusal, skip links, 360 px; listings (add, browse, filter, edit, remove); two users (request, approve, decline, return, both scoped views); the admin lists and the trusted-lender mark; sign-out; keyboard and axe on the signed-in pages | Clerk development instance, Convex deployment, three test users (names in [Environment](environment.md#environment-variable-names)). Exits 1 and names the missing settings, or the settings that hold a live Clerk key; never skips. Passed 21 of 21 on `bc01eb2`; later commits include code changes, among them the Clerk journey extensions in `c0dbcec` and the design changes in `cf89f3e`. |
| `npm run build` | Production build | nothing |

CI (`.github/workflows/ci.yml`) runs install, lint, typecheck, unit, Convex tests and build. It does not run the browser, live or Clerk checks.

## Recorded results

Keyless gates passed on the latest release commit (verified on `17197fc` and re-verified on the final main HEAD; commits after `bc01eb2` include later documentation and code changes, among them `c0dbcec` and `cf89f3e`): lint, typecheck, `test:unit` (5,723 tests across 129 files), `test:convex` (3,052 tests across 76 files), `test:integration` (2,084 tests across 21 files), `validate:workflows`, build, `test:e2e` (48 tests), `test:a11y` (25 tests) and `npm audit` (0 vulnerabilities).

Re-measured on `aaafc2f`: `npx vitest run` ran 5,823 tests in 131 files, all passing. The split by folder is in the [reviewer guide](../README.md#why-there-are-so-many-tests).

Real Clerk and local Convex browser E2E (`npm run test:e2e:clerk`): 21 of 21 passed on `bc01eb2`. It covers the owner, borrower and admin journeys, real JWT issuer and audience verification, keyboard focus and automated WCAG A/AA checks. Later commits include code changes, among them the Clerk journey extensions in `c0dbcec` and the design changes in `cf89f3e`.

Live checks against local Convex and n8n 2.50.20 on `c0dbcec` (the 9 of 9 live integration check on `a602a6c`; code under `convex/` and `n8n/` has had no runtime change since), see [n8n/README.md](../n8n/README.md):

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

## Not run

- Manual screen reader pass (NVDA, VoiceOver or JAWS): not run. This is an accepted exception. Automated keyboard and axe-core WCAG A/AA checks ran instead, and full WCAG conformance is not claimed.
- Live execution of the manual Convex dashboard recovery procedure for an exhausted outbox row. It was verified by code inspection against `convex/schema.ts` and `convex/automation.ts`.
