# TASK-REVIEW-DOCS: Reviewer guide, shorter README, threat model and failure path

## Requirement

Review follow-up, documentation part. Make the public repository easy for a reviewer to skim and to find their way around, and document the security model and the n8n failure path. The first change was documentation only: no application, Convex, workflow export or test code changes. A later review follow-up removed three unused constants from `convex/domain/automationContract.ts` and added an anchor check to `tests/unit/repo-boundary.test.ts` (see Review follow-ups). No workflow export changed.

## Use cases

- A reviewer opens the README and sees, on one screen, what LendLoop is, the demo video, the live demo and how to run it.
- A reviewer wants to know which files hold the business rules, the authorization and the signing, and reads one line about each.
- A reviewer sees 5,823 tests for a small app and wants to know why.
- A security reviewer wants each asset, threat and control tied to the file that implements the control.
- A reviewer wants to see what happens when a notification cannot be delivered, and where the failure becomes visible.
- An operator follows the full Route A or Route B steps, which now live in `docs/setup.md`.

## Acceptance criteria

| ID | Wording | What was done | State |
| --- | --- | --- | --- |
| RD-AC1 | The README keeps its first lines: the title, the inline video and the sentence about the demo and the download link. | Lines 1 to 5 of `README.md` are byte for byte those of `aaafc2f`. | Met |
| RD-AC2 | A short summary, the live demo link, a quick start of about five commands that points to Route A and Route B, and a short list of links. | Summary paragraph kept, live demo link added, a four-command quick start with the keyless checks, and a Links list. | Met |
| RD-AC3 | A reviewer guide with a real path and one line for each key file. | `README.md` "Where to look first": every domain file, the identity and authorization helpers, the four guarded Convex modules, `convex/lib/signatures.ts`, `convex/http.ts`, `convex/automation.ts`, `convex/schema.ts` and the three workflow exports. Each path is a link, and the link checker resolves every one. | Met |
| RD-AC4 | An honest explanation of the test count, with measured numbers, and no claim of property-based testing unless a library for it is used. | `README.md` "Why there are so many tests", with the counts measured on `aaafc2f`. `package.json` has no property-testing library, and the README says so. | Met |
| RD-AC5 | Long detail moved into `docs/`, no fact removed, every anchor other documents link to still works or the link is updated, and every relative link resolves. | Prerequisites, Route A, the sign-in note and Route B moved to `docs/setup.md`; both environment tables to `docs/environment.md`; the full check table, CI note, recorded results and checks not run to `docs/verification.md`. The two links in `docs/architecture.md` now point to the new places. | Met |
| RD-AC6 | A threat model table (Asset, Threat, Control, File) grounded in the code, linked from the README. | `docs/security-and-data-minimization.md` "Threat model", twelve rows, each checked against the named files. | Met |
| RD-AC7 | A Mermaid sequence diagram of the failure path in `n8n/README.md`, accurate to the code, linked from the README. | `n8n/README.md` "Failure path". It names the admin query `admin:listDeliveryFailures` as the place failures are shown, because no page calls it yet. | Met |
| RD-AC8 | A search for dead code and template leftovers. Remove only what is truly unused and safe, and record what was found. | Nothing removed. Findings are listed below. | Met |
| RD-AC9 | This note, a changelog line and the feature index entry. | This file, `CHANGELOG.md` under Unreleased, `docs/features/README.md`. | Met |

## What was implemented

### README

The first five lines are unchanged. Then: the existing summary paragraph, the live demo link, a quick start, a list of links, "What it does" and "Stack" (unchanged), the reviewer guide, a short "Tests and checks" list that still names every `npm run` script (a unit test requires that), "Data minimization" and "Known limits". One known limit was added: delivery failures are read through `admin:listDeliveryFailures` and no page shows them yet.

### Where the moved content went

| Section of the README on `aaafc2f` | Now in |
| --- | --- |
| Prerequisites | [Setup](../setup.md#prerequisites) |
| Route A: no Docker | [Setup](../setup.md#route-a-no-docker-the-route-that-has-been-run) |
| Sign-in note | [Setup](../setup.md#route-a-no-docker-the-route-that-has-been-run), after step 7 |
| Route B: Docker Compose for reviewers | [Setup](../setup.md#route-b-docker-compose-for-reviewers-verified-on-linux-docker) |
| Environment variable names, n8n process settings | [Environment](../environment.md#environment-variable-names) |
| Tests and checks (full table), CI | [Verification](../verification.md#tests-and-checks); a short list stays in the README |
| Recorded results | [Verification](../verification.md#recorded-results) |
| Not run | [Verification](../verification.md#not-run) |
| Documentation (list of links) | README "Links" |

Text was moved as it was. The only wording changes are links: "see the recorded results below" became a link to the recorded results, and "the names below" or "names above" became a link to the environment page. A script compared every line of the old README with the new files; the only lines not found word for word are those link changes, two headings that moved up a level, and the old Documentation list.

### Threat model

`docs/security-and-data-minimization.md` gains a "Threat model" section. Rows: listings, requests and loans; the admin role; owner data behind the public page; three rows for the automation endpoints (forged request, replay, oversized body); ownership, availability and overdue state supplied by n8n; secrets; user text; stored personal data; outbound events; another neighbour's incoming list. Every control names its file and was checked against the code on this branch.

### Failure path

`n8n/README.md` gains a "Failure path" section with a Mermaid sequence diagram: the request mutation and its outbox row, the 60 second sweep, the signed POST to n8n, the dispatcher retries and exhaustion (`convex/domain/dispatch.ts`), the write-back from n8n with its three tries, the run that fails in **Fail if not written back**, the error workflow posting to `/api/automation/v1/failures`, the `automationFailures` row, and the admin query `admin:listDeliveryFailures`. Notes under the diagram name the code and the recovery step.

### Link fixes

- `docs/architecture.md`: the Route B and "Tests and checks" links now point to `setup.md` and `verification.md`.
- `n8n/README.md`: "see the README" for the Docker Compose route now links to Route B in `docs/setup.md`.
- `docs/features/TASK-OVERDUE.md`: one anchor pointed at a heading that does not exist (`#the-query-is-idempotent-by-event-id-decision-0017`); it now points at `#the-query-is-idempotent-by-event-id`. It was already broken on `aaafc2f`.

### Dead-code search

Searched: every export in `app/`, `components/`, `features/`, `lib/`, `convex/`, `scripts/` and `proxy.ts` against every tracked source and test file, every component and helper file for an import, and the tree for framework template leftovers.

- **No unused file.** Every source file is imported by at least one other file or is a route file.
- **No template leftovers.** There is no `public/` folder, no default Next.js page or asset and no placeholder text.
- **Unused constants, left in place:** `EVENT_ID_MAX` (128), `PROVIDER_REF_MAX` (128) and `ERROR_CODE_MAX` (64) in `convex/domain/automationContract.ts` are exported and used nowhere, not even in tests. The same limits are written as literals in the regular expressions `SAFE_ID` (`convex/domain/events.ts`), `PROVIDER_REF` (`convex/domain/automationContract.ts`) and `SAFE_CODE` (`convex/domain/dispatch.ts`). A review follow-up removes them (see Follow-ups).
- **Small duplicate helpers, left in place:** a private `compare` function in `convex/publicTools.ts`, `convex/tools.ts` and `convex/requests.ts`, and a private `readCtx` cast in `convex/tools.ts`, `convex/requests.ts` and `convex/admin.ts`. Each is a few lines and private to its module; merging them is a `convex/` change.
- **Exported but used only in their own file:** 51 names, mostly types, plus a few constants, validators and script functions (for example the row types in `convex/admin.ts` and `DispatchSummary` in `convex/automation.ts`). They are used, so they are not dead code.

## Out of scope and known limits

- No change to `app/`, `components/`, `features/`, `lib/`, `convex/`, the workflow exports or any test.
- The unused constants and duplicate helpers above are recorded, not removed.
- The Mermaid diagram was checked by reading it against the code, not by rendering it here. GitHub renders Mermaid blocks.
- Older feature notes (for example TASK-DOCS and TASK-SETUP) still name README sections as they were when those tasks ran. They are records of those tasks and were not rewritten; the table above shows where each section is now.
- The live demo link was not opened from the environment where this change was made.
- When this note was written, no page showed delivery failures. The admin page now has a Delivery failures section, and the diagram and the known limit name it (see [TASK-REVIEW-N8N](TASK-REVIEW-N8N.md)).

## Tests and evidence

Run on the working tree of this change, based on `aaafc2f`. Only Markdown files changed.

| Command | Result |
| --- | --- |
| `npm run lint` | Exit 0, no findings |
| `npm run typecheck` | Exit 0 |
| `npx vitest run` | Exit 0, 5,823 passed in 131 files, the same counts as on `aaafc2f`. This includes `tests/unit/repo-boundary.test.ts` (33 passed), which checks the README links, the `npm run` script list, the relative links in `README.md`, `CHANGELOG.md` and `docs/`, and the feature index. |
| `npm run build` | Exit 0 on an exported copy of the same tree. In the working checkout used for this change, `node_modules` is a link to a folder outside the project root, and Turbopack refuses to resolve `next` from there (exit 1, "Could not find the Next.js package"). That is a property of that checkout, not of the change. |
| Link and anchor check (a script that resolves every relative link and every `#anchor` against the GitHub heading ids) | 238 relative links in 29 Markdown files, none broken |
| Relocation check (every line of the old README looked up in the new README and the three new documents) | Every line found, except the link and heading changes listed above |

Test counts measured on `aaafc2f` with `npx vitest run` and a count of the test calls in `tests/`: 416 `it.each`, 8 `describe.each` and 2,454 plain `it(` or `test(` calls (2,380 in the Vitest folders, 74 in the Playwright folders). A plain text search for `it(` or `test(` that also matches `RegExp.test(` finds 2,482; the 28 extra matches are regular expression calls, not tests. `package.json` lists no property-testing library.

## Follow-ups

- Done in a review follow-up: `EVENT_ID_MAX`, `PROVIDER_REF_MAX` and `ERROR_CODE_MAX` are removed.
- Done on the delivery failures branch: the last step of the diagram in `n8n/README.md` and the README known limit now name the admin page's Delivery failures section.
- Done in a review follow-up: the link test in `tests/unit/repo-boundary.test.ts` now also checks that each `#anchor` in a relative link matches a heading in the target file.
- Done in a review follow-up: the README section "Why there are so many tests" now starts with the business scenarios, the authorization boundaries and the integration coverage, and gives the count after them.
- A reviewer journey check once the live demo is redeployed: open the live demo, play the video, follow every README link and check that the Mermaid diagrams render on GitHub.

## Review follow-ups

After review of `57bc4d9`:

- The stale statement that later commits changed documentation only is corrected in `docs/setup.md`, `docs/verification.md` and `docs/production-note.md`: commits after `bc01eb2` include code changes, among them `c0dbcec` and `cf89f3e`.
- In the failure path diagram, the admin query `admin:listDeliveryFailures` is drawn to its own participant, a Convex query, not to the HTTP actions.
- The threat model now says that the uniform `TOOL_NOT_FOUND` applies when a listing is edited or removed, and that a borrow request for a removed listing gives `TOOL_REMOVED`. It also names `admin:isAdmin` as the query any signed-in user may call to check their own role.
- The three unused constants are removed, and the link test checks anchors.
