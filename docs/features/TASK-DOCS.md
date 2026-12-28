# TASK-DOCS: README, architecture, security, production note and reviewer routes

## Requirement

REQ-040, REQ-041, REQ-042 and REQ-043 (documentation and reviewer routes). Goal, as written in the task: "Finish README, architecture/security/production note, Docker Compose reviewer route and no-Docker route, env names, workflow import/recovery and commands. No paid dependencies or claims of untested Docker."

This task changes documents and local-review files only. No application code, test, dependency or workflow export changed. **It does not claim any of the four requirements is complete.** REQ-040-AC3 was not met by this task; it is met after the follow-up [TASK-FINAL-FOLLOWUP](TASK-FINAL-FOLLOWUP.md). The Docker route is unrun. The clean checkout reproduction of Route A ran on `main` at `a602a6c` and passed. The real Clerk sign-in journeys were extended by the follow-up; no result for them is recorded here.

## Use cases

- A reviewer with Node 24 and no Docker follows the README from `npm ci` to a running app, local Convex and local n8n with the three workflows imported.
- A reviewer with Docker on Linux follows the Compose route to start n8n and import the workflows, and runs Convex on the host.
- A reviewer looks up which environment variable names exist, where each is set, and which command needs which.
- An operator whose n8n lost a workflow, its database or its link to the error workflow finds the recovery step in `n8n/README.md`.
- An owner reads what must change before real use, separate from what the take-home delivers.

## Acceptance criteria

Wording is from the development plan. Evidence is the file that satisfies it; none of it is a claim that a check passed.

| ID | Wording | Evidence | State |
| --- | --- | --- | --- |
| REQ-040-AC1 | Private GitHub repository contains the app source. | The app source tree in this repository. Repository visibility is an owner setting and is not changed or checked here. | Owner to confirm visibility. |
| REQ-040-AC2 | App structure and architecture are documented. | `docs/architecture.md`, `README.md`. | Written. |
| REQ-040-AC3 | No private build prompts, private logs or private planning records are committed. | The tracked file list. `.gitignore` keeps local files out; it is not the control for this criterion. | Met after the follow-up: the repository tracks no guidance files, private prompts, logs or planning records. |
| REQ-041-AC1 | Required workflow JSON files are present in the app repository. | `n8n/workflows/` (three exports). | Present. |
| REQ-041-AC2 | Exports are importable and contain no secrets or populated credentials. | `npm run validate:workflows`; live import checked in earlier tasks on n8n 2.50.20. | Validator to be run on the head. |
| REQ-041-AC3 | Workflow names, purpose and required credential setup are documented. | `n8n/README.md`. | Written. |
| REQ-042-AC1 | Local prerequisites and setup are documented. | `README.md` Prerequisites and Route A. | Written. |
| REQ-042-AC2 | Includes both Docker Compose and no-Docker local routes. | `README.md` Route A and Route B; `docker-compose.yml`. | Documented, and the Docker route was verified on a Linux Docker host on `14f359a` (see Manual evidence). |
| REQ-042-AC3 | Lists environment variables without values. | `README.md` environment variable names; `.env.example`. | Names only. |
| REQ-042-AC4 | Explains architecture, security, data minimization and workflow import. | `docs/architecture.md`, `docs/security-and-data-minimization.md`, `n8n/README.md`. | Written. |
| REQ-042-AC5 | Documents test and verification commands. | `README.md` Tests and checks. | Written. |
| REQ-043-AC1 | Short note describes changes needed before production. | `docs/production-note.md`. | Written. |
| REQ-043-AC2 | Covers hosting, secrets, observability, delivery, retention, backups, abuse controls and operational ownership. | `docs/production-note.md` sections, which also cover audit trail and admin recovery, dependency updates and vulnerability response, email bounces and provider rate limits, replay window and key versioning, and separate secrets per direction. | Reviewer to read against the list. |
| REQ-043-AC3 | Clearly distinguishes current take-home scope from production recommendations. | `docs/production-note.md` (current scope first, then recommendations). | Written. |

The coverage by goal part:

| Goal part | Where | State |
| --- | --- | --- |
| README | `README.md` | Written. |
| Architecture, security, production note | `docs/architecture.md`, `docs/security-and-data-minimization.md`, `docs/production-note.md` | Written. |
| No-Docker route | `README.md` Route A | Written; the pieces were run in earlier tasks (local Convex, local n8n 2.50.20); the sign-in step was not (no Clerk instance). |
| Docker Compose reviewer route | `docker-compose.yml`, `Dockerfile`, `.dockerignore`, `README.md` Route B | Written, then verified on a Linux Docker host on `14f359a`. |
| Environment names | `README.md`, `.env.example` | Names only, no values. |
| Workflow import and recovery | `n8n/README.md` | Written. |
| Commands | `README.md` Tests and checks | Written; each with what it needs. |
| No paid dependencies, no claim of untested Docker | all | Free or self-hosted tiers only; the Docker text records only what was run. |

## What was implemented

- `README.md`: what the app does; prerequisites with versions; Route A (install, env names, local Convex, Clerk development instance, local n8n import, run); Route B (Docker Compose, verified on `14f359a`, with why host networking is used); environment variable names by place; each check command with what it needs; recorded results on `a973859`; checks not run; data minimization; known limits.
- `docker-compose.yml`: n8n 2.50.20 with the required settings, the exports mounted read-only, a named volume, `${NAME:?}` references for the three required names (`LENDLOOP_WEBHOOK_SECRET`, `LENDLOOP_CONVEX_SITE_URL` and `N8N_ENCRYPTION_KEY`), and an optional `web` profile. No secret value. `N8N_ENCRYPTION_KEY` is a required name. `Dockerfile` (Node 24.24.0, no secret baked in, runs as a non-root user) and `.dockerignore` (excludes env files, `.git`, local editor and tool settings and build output).
- `docs/architecture.md`: structure, request flow, rules, environments. Replaces the setup-time text.
- `docs/security-and-data-minimization.md`: adds sign-in and authorization scope, the unrun Clerk journeys, the pending limit wording and a list of limits that affect safety.
- `docs/production-note.md` (renamed from `production.md`): current scope, then recommendations on hosting and TLS, secrets and rotation, observability, delivery, retention and backups, abuse controls, ownership and incidents, privacy and free-tier limits.
- `n8n/README.md`: a setup order, the Compose commands and a recovery table; adds "delivery is at least once" to the known limits.
- Carried-forward corrections: TASK-QUALITY (acceptance criteria wording, coverage table, recorded results, scope of the Clerk journeys), TASK-DISPATCH and TASK-OVERDUE (stale "must be run again" and "not run against a real n8n"), TASK-OUTBOX (the three boundary test files), CHANGELOG (stale results, two merged bullets split).

## Out of scope and known limits

- **Historical:** when this task was originally written, the Docker route had not been run; Route B was verified later on `14f359a` (see Manual evidence).
- At that time, Docker was not installed on the host where these documents were written. The image tags `docker.n8n.io/n8nio/n8n:2.50.20` and `node:24.24.0-bookworm-slim` were not pulled and not checked for existence. `docker compose config --quiet` was not run.
- Convex is not in the Compose file: the backend image was not pinned or tried. Compose uses host networking, which works on Linux only.
- Real Clerk sign-in was not run by this task. The Clerk JWT template steps follow Clerk's documented flow and were not tried by this task. The signed-in journeys were extended later by [TASK-FINAL-FOLLOWUP](TASK-FINAL-FOLLOWUP.md); no result for them is recorded here.
- The README's `npx convex dev` description (local deployment with no account, printed addresses) is from earlier local runs and Convex's documented behaviour, not re-run here.
- Known limits documented, with no code change: admin lists stop at 200 rows; n8n answers 200 before the mock delivery; one 09:00 UTC trigger and no catch-up run; static data de-duplication is for the mock channel only; delivery is at least once, not exactly once; the pending limit counts only requests that start today or later, and expired pending requests can still appear as pending in the owner's incoming list, where approval is refused.
- `.env.example` now lists every name the documented routes use, including the n8n process settings, `N8N_ENCRYPTION_KEY` and `LENDLOOP_LIVE_N8N_URL`. `.github/workflows/**` was not changed.
- No code or test was changed, so no failing test was written first; the existing checks guard the documents only through the workflow validator and the source tests.

## Tests and evidence

These documents were written without running any command. Checks to run on the head: `npm run lint`, `npm run typecheck`, `npm run validate:workflows`, `npm run build`. They cover the repository's code and exports, which this change did not touch, so they show the documents break nothing; they do not test the documents.

Results on commit `a973859` (TASK-QUALITY): unit 5698, Convex 3052, integration 2084, `test:e2e` 48, `test:a11y` 25 and the build passed; `test:e2e:clerk` exited 1 because its settings are missing. These are not results for this task's head.

Manual evidence:

- The clean checkout reproduction of Route A ran on `main` at `a602a6c` and passed.
- Route B was verified on a Linux Docker host (Docker 29.9.2, Docker Compose v5.6.1) on `14f359a`: `docker compose config --quiet` passed, the images built and started, `ss -ltnp` showed ports 5678 and 3000 bound to `127.0.0.1` only, the health checks returned 200, and all three workflow imports succeeded once `/healthz/readiness` returned 200.
- Still to be recorded: a read of `docs/production-note.md` against the list in REQ-043-AC2.
- REQ-040-AC3: the tracked guidance files are removed by [TASK-FINAL-FOLLOWUP](TASK-FINAL-FOLLOWUP.md).
- Real Clerk sign-in journeys with a development instance and three test users: extended by the follow-up; no result is recorded here.

## Follow-ups

- Done: Route B was run on a Linux Docker host on `14f359a`; the README now says to wait for `/healthz/readiness` before the imports.
- Record the result of `npm run test:e2e:clerk` with the Clerk development instance and the three test users, and update the sign-in notes from it.
- Decide whether CI should also run `test:integration` and `validate:workflows`.
- Pin and add a Convex backend image to Compose if a fully containerised route is wanted.
- Before real use, work through [docs/production-note.md](../production-note.md).
