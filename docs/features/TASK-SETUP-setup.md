# TASK-SETUP: Project setup

## Requirement

REQ-040: Deliver maintainable application source. This task delivers the repository skeleton and documentation, with no feature logic.

## Use cases

- A developer clones the repository, runs `npm ci` and gets the same dependency versions as everyone else.
- A developer runs lint, typecheck, unit tests and build with one command each.
- A contributor opens a pull request and fills in the template, which mirrors this note's sections.
- A developer copies `.env.example` to a local, ignored file and fills in values without risk of committing them.

## Acceptance criteria

- REQ-040-AC1: Private GitHub repository contains the app source.
- REQ-040-AC2: App structure and architecture are documented.
- REQ-040-AC3: No private build prompts, private logs or private planning records are committed.

## What was implemented

- Next.js 16 App Router skeleton with a root layout and a public placeholder page showing the product name and tagline.
- `lib/brand.ts` with the product name and tagline constants used by the layout and page.
- Strict TypeScript, flat ESLint config using `eslint-config-next`, Vitest config for `tests/unit/`.
- Dependencies pinned to exact versions with an npm lockfile, so `npm ci` installs the same tree everywhere. The package is private and the lockfile resolves only from the public npm registry. Node 24 is the supported runtime.
- Scripts: `dev`, `lint`, `typecheck`, `test:unit`, `build`.
- `.env.example` with variable names only; `.gitignore` ignores `.env`, `.env.*` (except `.env.example`), build output, logs and local settings.
- CI workflow running install, lint, typecheck, unit tests and build on pull requests and pushes to `main`, with read-only permissions, no secrets and no persisted checkout credentials.
- Pull request template, `README.md`, `docs/architecture.md`, this note, the feature index and `CHANGELOG.md`. Documentation describes the structure, the dependency direction and the scripts, and its relative links resolve.

## Out of scope and known limits

- No authentication, data access, business rules or notifications.
- No Convex, Clerk or n8n setup yet; only their environment variable names are listed.
- No end-to-end, accessibility, Convex or workflow tests yet; their scripts are added with the tooling they need.
- The placeholder page has no data and no interactive controls.
- GitHub Actions are referenced by major version tag (`@v4`) rather than by commit SHA.
- The hosted CI workflow has not run yet; the checks have only been run locally.
- The root contributor guidance file and the path-scoped rule files were kept by the repository bootstrap step. They were removed from the repository later by [TASK-FINAL-FOLLOWUP](TASK-FINAL-FOLLOWUP.md), and `.gitignore` keeps local copies untracked.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:unit`
- `npm run build`

Results are recorded by the checks run on the commit. Unit test files in `tests/unit/`:

- `brand.test.ts`: the product name and tagline constants.
- `repo-config.test.ts`: `package.json` is private, every dependency is an exact version, the required scripts exist, `.env.example` lists the expected names with no values, and `.gitignore` ignores local environment files while keeping the example.
- `repo-boundary.test.ts`: repository checks over tracked files only, so ignored local files cannot affect the result. It covers:
  - Skeleton source files exist and are non-empty.
  - The package is private, the lockfile matches `package.json`, direct dependencies resolve to their exact pins and every resolved package comes from the public npm registry.
  - Node 24 and strict TypeScript are configured, and unit test discovery is limited to `tests/unit/`.
  - CI shape: installs from the lockfile before the checks, runs every check script, uses no secrets, privileged triggers or ignored failures, does not persist checkout credentials, and pins actions by version tag or commit SHA.
  - Documentation: architecture sections and folders, working relative links, README links and script list, feature index, changelog entry, matching section order in this note, the index and the pull request template, and the acceptance criteria lines in this note.
  - Environment and ignore rules: `.env.example` has names only with no browser-exposed secrets or owner, role or trusted-flag inputs, only `.env.example` is tracked among environment files, and the ignore rules for `.env`, `.env.*`, `!.env.example`, build output, logs and local settings are present.
  - No tracked log files or local settings file, and no secret-shaped values in any tracked text file other than `package-lock.json`.

## Follow-ups

- Add Convex, Clerk and n8n setup and the matching test scripts in later tasks.
- Add local setup details to the README once those pieces exist.
- Consider pinning GitHub Actions to commit SHAs once the hosted workflow is running.
- Upgrade ESLint to a supported release that works with the current Next.js lint config.
