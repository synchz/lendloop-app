# TASK-SETUP: Project setup

## Requirement

REQ-040: the repository, its structure and its documentation are in place so later features can be built on a consistent, reproducible base. This covers a minimal Next.js App Router TypeScript skeleton, exact pinned dependencies with an npm lockfile, an environment example with names only, ignore rules, test runner scripts, continuous integration and product documentation. No feature logic.

## Use cases

- A developer clones the repository, runs `npm ci` and gets the same dependency versions as everyone else.
- A developer runs lint, typecheck, unit tests and build with one command each.
- A contributor opens a pull request and fills in the template, which mirrors this note's sections.
- A developer copies `.env.example` to a local, ignored file and fills in values without risk of committing them.

## Acceptance criteria

- REQ-040-AC1: The app skeleton installs from the lockfile and passes lint, typecheck, unit tests and build on Node 24.
- REQ-040-AC2: Dependencies are pinned to exact versions, `.env.example` lists names only, and local environment files are ignored.
- REQ-040-AC3: Architecture, README, feature note, feature index, changelog, pull request template and CI workflow exist and describe the repository accurately.

## What was implemented

- Next.js 16 App Router skeleton with a root layout and a public placeholder page showing the product name and tagline.
- `lib/brand.ts` with the product name and tagline constants used by the layout and page.
- Strict TypeScript, flat ESLint config using `eslint-config-next`, Vitest config for `tests/unit/`.
- Scripts: `dev`, `lint`, `typecheck`, `test:unit`, `build`.
- `.env.example` with variable names only; `.gitignore` extended for TypeScript build info.
- CI workflow running install, lint, typecheck, unit tests and build on pull requests and pushes to `main`.
- Pull request template, `README.md`, `docs/architecture.md`, this note, the feature index and `CHANGELOG.md`.

## Out of scope and known limits

- No authentication, data access, business rules or notifications.
- No Convex, Clerk or n8n setup yet; only their environment variable names are listed.
- No end-to-end, accessibility, Convex or workflow tests yet; their scripts are added with the tooling they need.
- The placeholder page has no data and no interactive controls.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run build`

Results are recorded by the checks run on the commit. Unit tests cover the brand constants and the repository configuration (exact version pins, required scripts, names-only `.env.example`, ignore rules).

## Follow-ups

- Add Convex, Clerk and n8n setup and the matching test scripts in later tasks.
- Add local setup details to the README once those pieces exist.
