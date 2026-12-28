# TASK-FINAL-FOLLOWUP: guidance files out of the repository, neutral comments, signed-in journeys and small fixes

## Requirement

- REQ-040 (repository contents), acceptance criterion REQ-040-AC3: no private build prompts, private logs or private planning records are committed.
- REQ-044 (browser journeys and accessibility), acceptance criteria REQ-044-AC3 (critical user flows have browser tests) and REQ-044-AC4 (keyboard, labels, focus, contrast and status announcements are checked), for the signed-in pages.
- The signed-in flows the journeys drive: REQ-003 and REQ-010 (sign-in, sign-out, protected routes), REQ-011 to REQ-013 (listings and discovery), REQ-014 to REQ-019 (requests, decisions, returns and the scoped views) and REQ-021 (admin).

This follow-up comes after the final gate. It removes the tracked guidance files, rewords code and test comments that cited internal record numbers, extends the real Clerk journeys from sign-in and navigation to the signed-in flows, and fixes a few small carried-forward items. **The real Clerk journeys need real settings and are run by the coordinator, who records the result; this note does not claim they passed.**

## Use cases

- An employer receives the repository and finds only product files: no contributor guidance files, private prompts, logs or planning records.
- A reader of the code and tests sees each rule stated in plain words, not as a reference to a record they cannot open.
- The owner lists a tool, sees it in My listings and in Browse tools, edits it and removes it; a listing with an open request cannot be edited or removed.
- A neighbour narrows Browse tools to one category and is told how many tools are shown.
- A borrower asks for an owner's tool through the request form; the owner approves it and declines a second request; one of them marks the loan returned; each sees only their own side, with the right statuses.
- An admin sees the listings, all loans and the lenders, marks and clears a trusted lender and removes a listing; an ordinary user is refused.
- A signed-out visitor who opens a protected page is sent to sign-in.
- A keyboard user reaches the skip link, the navigation, the account menu and the main controls of every signed-in page, and always sees where focus is.
- A screen reader or speech-control user can tell two "Mark returned" buttons for one tool apart by their dates.

## Acceptance criteria

| ID | Wording | What this follow-up does | State |
| --- | --- | --- | --- |
| REQ-040-AC3 | No private build prompts, private logs or private planning records are committed. | The root contributor guidance file and the four path-scoped rule files are deleted; `.gitignore` keeps local copies of such files untracked; `tests/unit/repo-boundary.test.ts` checks that none is tracked and that git ignores them. | Met after this follow-up, once the deletion is committed: the repository tracks no guidance files, private prompts, logs or planning records. |
| REQ-044-AC3 | Critical user flows have browser tests. | `tests/e2e/clerk` now drives listings, discovery, the two-user request flow, the admin page and sign-out through the real UI with real Clerk sessions. | Written. Run by the coordinator with the real settings; the result is recorded there. |
| REQ-044-AC4 | Keyboard, labels, focus, contrast and status announcements are checked. | Keyboard and focus checks and axe (WCAG 2.0 and 2.1 A and AA, light scheme) on every signed-in page, including the request form and `/admin`. The return button names its date range. The admin lender buttons' accessible names now start with their visible labels (WCAG 2.5.3). | Written. Run by the coordinator; the result is recorded there. What a screen reader announces is not checked by these tests (see below). |

## What was implemented

### Guidance files

- Deleted the tracked root contributor guidance file and the four path-scoped rule files (convex, n8n workflows, tests, UI). Their rules are unchanged in substance and still hold; the code, tests and documents already state them.
- `.gitignore`: under the local editor and tool settings comment, the local guidance file names and the local tool settings folder are ignored, so local copies stay untracked. The existing ignore of the local settings file still works.
- `tests/unit/repo-boundary.test.ts`: new checks that no such file is tracked, that the ignore entries sit under that comment with no negation, and that `git check-ignore` really ignores them (including the local settings file). The existing checks are kept.
- A test title in `tests/automation/idempotency.test.ts` that named the guidance file now says "project rule".

### Neutral comments

- Every code and test comment and test title that cited an internal record number now states the rule itself: the pending-request limits per borrower, the limits on admin powers, idempotency by event id, the 32-byte minimum for the signing secret, https everywhere with http for loopback only, and the callback not bound to a delivery attempt (an open owner decision). Behaviour, assertions and test logic are unchanged. A search for such numbers outside Markdown finds nothing.
- Test titles that said "concurrent" in `tests/requests/requests-decisions.test.ts`, `tests/loans/loans.test.ts` and `tests/automation/idempotency-edge.test.ts` now say "in turn", because the Convex test runtime runs mutations one after the other. The tests are unchanged.

### Real Clerk journeys (`tests/e2e/clerk`)

- `support.ts`: shared helpers. `signInAs` fills the real sign-in form; after the password it waits for the dashboard or for Clerk's new-device check ("Enter verification code"), and there types Clerk's documented fixed code for test addresses of a development instance, then waits for `/dashboard`. This is Clerk's own test flow; no sign-in protection is turned off or bypassed. A missing setting fails with its name, never its value. Each user gets a separate browser context. Tool names carry a timestamp, and dates are a few days ahead in UTC.
- `journeys.spec.ts`: the existing journeys, kept. Two corrections so they can pass with a real session: the `/admin` refusal counts buttons inside `<main>` only (the header always has the account menu button), and the admin journey opens Browse tools first so the admin's profile row exists.
- `listings.spec.ts`: My listings shows its loading state first (recorded by the page itself from the first parsed node) and then the list or the empty state; the owner adds a listing, sees it in My listings and in Browse tools (with no request link on their own tool), edits it and removes it; the category filter narrows the list, every row shown has the chosen category, the "N tools shown." status matches, and "All categories" brings the full list back.
- `two-users.spec.ts`: owner and borrower in separate contexts. The borrower requests through the request form; the listing is then locked (note shown, Edit and Remove disabled); the owner approves in Incoming requests; a second, later request is declined; the borrower marks the loan returned in My requests; both scoped views show Returned and Declined and offer no more actions; neither view shows the other person's side; the owner can then remove the listing.
- `admin.spec.ts`: the test makes its own rows first, then the admin sees rows in Listings, All loans and Trusted lenders, marks and clears the trusted mark of the owner (leaving it as it was found), and removes the listing, whose loan stays in All loans. An ordinary user at `/admin` gets the alert and no lists or buttons. The admin page has no list of delivery failures, so none is checked.
- `sign-out.spec.ts`: after signing out through the account menu, every protected route ends on sign-in with no navigation or account menu.
- `keyboard.spec.ts`: on Browse tools, the request form, My listings, My requests, Incoming requests and Admin, the first Tab reaches the skip link, which shows with a focus indicator; Tab reaches the navigation links and the account menu; Enter on the skip link moves to the main content; the next Tab lands inside it; then the main controls of the page are reached in order, each with a focus indicator.
- `axe.spec.ts`: axe-core with the same WCAG 2.0 and 2.1 A and AA rules as `tests/accessibility`, in the light scheme, on the dashboard, Browse tools, My listings, My requests, Incoming requests, `/admin` (refused and as admin) and the request form, each after it has loaded.
- `scripts/e2e-clerk.mjs` and `.env.example`: `LENDLOOP_E2E_OWNER_EMAIL` and `LENDLOOP_E2E_OWNER_PASSWORD` are required settings, listed by name only.

### Browser test hygiene (`playwright.config.ts`)

- `trace`, `video` and `screenshot` are all `"off"`, so no recording can hold a credential.
- In clerk mode the app server gets an explicit environment: the public Clerk and Convex settings, `CLERK_SECRET_KEY`, `NODE_ENV`, `PATH` and `NEXT_TELEMETRY_DISABLED`. Playwright merges the test process's environment under this object, so every other name, including the `LENDLOOP_E2E_*` credentials, is listed as undefined there, which removes it from the server's environment. A unit test checks this with synthetic values.

### Small fixes

- `ReturnLoanButton` takes optional `startDate` and `endDate`. With both, its accessible name is "Mark returned: <tool>, <start> to <end>"; it still starts with the visible label "Mark returned". My requests and Incoming requests pass the dates. Unit tests updated and extended (half a range is left out; "undefined" is never shown).
- Admin lender buttons (WCAG 2.5.3, axe rule `label-content-name-mismatch`, reported by the axe journey on `/admin`): the accessible names did not contain the visible labels. "Mark trusted" was named "Mark <reference> as a trusted lender" and is now "Mark trusted for <reference>"; "Remove mark" was named "Remove the trusted lender mark from <reference>" and is now "Remove mark for trusted lender <reference>". Each name now starts with its visible label and still names the lender. `tests/unit/admin-views.test.ts`, `tests/unit/admin-views-states.test.ts` and `tests/e2e/clerk/admin.spec.ts` use the new names. The other buttons on `/admin` already match: "Remove" is named "Remove listing <tool> by <reference>", and "Confirm remove" and "Cancel" have no separate name.
- README Route A step 3: `LENDLOOP_CONVEX_SITE_URL` is set in the n8n process environment and in the environment of the live check command, not in `.env.local`. The `.env.example` header now says it lists names only and where real values go.
- TASK-DOCS: the clean checkout reproduction result, the REQ-040-AC3 row and the Clerk lines are brought up to date. The Docker route stays marked not run.
- README, the security note and the production note no longer say the Clerk journeys cannot run; they say the journeys were extended and that the coordinator records the result.

## Out of scope and known limits

- **The real Clerk journeys were not run as part of this change.** They need a Clerk development instance, a Convex deployment and the three test users; the coordinator runs `npm run test:e2e:clerk` and records the result. Selectors follow the coordinator's first real run and the views' source; anything the first full run shows otherwise is to be fixed then.
- **Screen reader output cannot be checked by Playwright.** The tests check roles, names, live regions present in the page, focus and axe rules, not what a screen reader announces. A manual screen reader pass is still needed.
- The keyboard checks confirm that a focus indicator is present (an outline of at least 2 px, or a focus ring shadow on third-party controls); they do not measure its contrast against every background.
- The journeys write rows to the test Convex deployment. Each test removes the listings it adds, and every request it opens is decided or returned. A run that fails midway can leave a listing or a pending request behind; tool names carry a timestamp, so later runs are not affected, but a borrower with ten pending requests left over would hit the pending limit.
- Declined and returned requests and removed listings stay in the deployment, as they do for real users.
- The admin page has no list of delivery failures (that list exists only as an admin query), so no browser test covers it.
- The test titles that say "simultaneous" in `tests/dispatch/callback.test.ts` and `tests/automation/idempotency.test.ts` run in turn too; they are outside this follow-up's list and are unchanged.
- The Docker route is still not run.

## Tests and evidence

Check results on the uncommitted working tree of this follow-up (base `a602a6c`). They are not results for a commit; the commit under review needs its own run.

- `npm run lint`: passed.
- `npm run typecheck`: passed.
- `npm run test:unit`: 5710 passed (129 files).
- `npm run test:convex`: 3052 passed (76 files).
- `npm run test:integration`: 2084 passed (21 files).
- `npm run validate:workflows`: passed (3 workflows).
- `npm run build`: passed.
- `npm run test:e2e`: 48 passed.
- `npm run test:a11y`: 25 passed.
- `npm run test:e2e:clerk`: the result is recorded by the coordinator, not here.

The build and the two browser runs ran before a last change to the sign-out helper in `tests/e2e/clerk/support.ts` and to this note; neither is part of what they test. Lint, typecheck and unit ran again after it.

The results above were taken before the admin lender button names changed. That change touches `features/admin/admin-view.tsx` and the admin view tests and journey, so lint, typecheck, unit, build, `test:e2e` and `test:a11y` need a new run, and the axe journey on `/admin` is checked again in the coordinator's `test:e2e:clerk` run.

New and changed tests:

- `tests/unit/repo-boundary.test.ts`: no guidance file tracked, the ignore entries and their place, and git really ignoring them.
- `tests/unit/return-button-and-browser-config-edge.test.ts`: the return button with and without dates; trace, video and screenshot off; the clerk-mode server environment keeps the app settings and removes the test credentials and every other name.
- `tests/unit/browser-tests-config.test.ts`: the owner settings are required and named when missing; every file of the Clerk journeys (not only one) reads credentials from the environment, holds no literal address or credential, prints nothing, names a missing setting and never skips.
- `tests/unit/requests-views.test.ts`: the return button's name with dates in both views.
- `tests/unit/admin-views.test.ts` and `tests/unit/admin-views-states.test.ts`: the admin lender buttons' new names ("Mark trusted for <reference>", "Remove mark for trusted lender <reference>").
- `tests/e2e/clerk/*.spec.ts`: the journeys above. Listed with `playwright test --list --project=clerk` in clerk mode (21 tests in 7 files); not run.

## Follow-ups

- Coordinator: run `npm run test:e2e:clerk` with the real settings, record the result and the commit, and fix any selector the first full run shows to be wrong.
- A manual screen reader pass on the signed-in pages.
- If a list of delivery failures is added to the admin page, add it to the admin journey.
- Rename the "simultaneous" test titles the same way, if wanted.
- Run the Docker route once on a host with Docker.
