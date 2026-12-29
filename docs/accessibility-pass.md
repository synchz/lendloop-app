# Accessibility tree pass

A scripted pass over the accessibility tree of every LendLoop page, signed out and signed in. It complements the axe-core scans (`npm run test:a11y`, and the axe journeys in `npm run test:e2e:clerk`), which check WCAG 2.0 and 2.1 A and AA rules. The raw output of each page is in [`docs/evidence/a11y-pass/`](evidence/a11y-pass/).

- Date: 2026-12-29 (UTC)
- Commit: `7532f9d` on `polish/security-ux` (base `57bc4d9`)
- Browser: the installed Google Chrome, headless, through Playwright 1.66.1, against a production build (`next build`, `next start`)
- Task: TASK-REVIEW-SECURITY-UX

## What is checked

The checks live in `tests/accessibility/support.ts`. For each loaded page:

| Check | How |
| --- | --- |
| Accessibility tree | `page.ariaSnapshot()` of `<body>`, saved as text |
| Form controls have an accessible name | Every visible `input`, `select` and `textarea` has a label, `aria-label`, `aria-labelledby` text or `title` |
| Headings are ordered | Exactly one `h1`, it comes first, and no level is skipped on the way down |
| Landmarks exist | One `main`; signed-in pages also a banner and a navigation |
| Images have alt | Every `img` has an `alt` attribute |
| Buttons and links have names | Every `button`, `a[href]`, `role=button` and `role=link` has text, `aria-label`, `aria-labelledby` text, `title` or an image with alt |
| Skip link first | From the top of the freshly loaded page, the first Tab press focuses `Skip to main content` |
| Focus is visible | Each element reached in the first 12 Tab presses has a computed outline or box shadow |
| No CSP violation | No `securitypolicyviolation` event and no console message about the Content Security Policy |

## Commands

Signed out (part of `npm run test:a11y`; the app is built and started without any Clerk or Convex setting):

```bash
LENDLOOP_A11Y_EVIDENCE_DIR="$PWD/docs/evidence/a11y-pass" npm run test:a11y
```

Signed in (part of `npm run test:e2e:clerk`, with a Clerk development instance, its three test users and a local Convex deployment, as described in [verification](verification.md)):

```bash
LENDLOOP_A11Y_EVIDENCE_DIR="$PWD/docs/evidence/a11y-pass" npm run test:e2e:clerk
```

Without `LENDLOOP_A11Y_EVIDENCE_DIR` the same checks run and nothing is written. The signed-in trees are taken only after sign-in, on app pages; the test users' email addresses are replaced with `<redacted>` and tool ids in request form addresses with `<id>` before writing.

## Results

Every check passed on every page.

| Page | File | Controls | Headings | Landmarks (main, banner, nav) | First Tab |
| --- | --- | --- | --- | --- | --- |
| `/` | `signed-out-public.txt` | 0 | h1, h2 | 1, 0, 0 | Skip to main content |
| `/sign-in` (no keys) | `signed-out-sign-in.txt` | 0 | h1 | 1, 0, 0 | Skip to main content |
| Each protected route, signed out (6 files, ends on `/sign-in`) | `signed-out-redirect-*.txt` | 0 | h1 | 1, 0, 0 | Skip to main content |
| `/dashboard` | `signed-in-dashboard.txt` | 0 | h1, 4 h2 | 1, 1, 1 | Skip to main content |
| `/tools` | `signed-in-browse-tools.txt` | 1 | h1 | 1, 1, 1 | Skip to main content |
| `/my-listings` | `signed-in-my-listings.txt` | 4 | h1, 2 h2 | 1, 1, 1 | Skip to main content |
| `/my-requests` | `signed-in-my-requests.txt` | 0 | h1 | 1, 1, 1 | Skip to main content |
| `/incoming-requests` | `signed-in-incoming-requests.txt` | 0 | h1 | 1, 1, 1 | Skip to main content |
| `/tools/<id>/request` | `signed-in-request-form.txt` | 2 | h1 | 1, 1, 1 | Skip to main content |
| `/admin`, ordinary user (refused) | `signed-in-admin-refused.txt` | 0 | h1 | 1, 1, 1 | Skip to main content |
| `/admin`, admin | `signed-in-admin.txt` | 0 | h1, 3 h2 | 1, 1, 1 | Skip to main content |

The exact counts, outlines and Tab orders are in each file. Lists on the signed-in pages hold what the test users had at the time of the run, so the number of buttons varies between runs.

## Findings

- No missing label, skipped heading, unnamed button or link, image without alt, missing skip link, invisible focus or CSP violation was found.
- The signed-out pages have a `main` landmark but no banner or navigation. They are single-purpose pages with one link out, so this is expected and axe reports no `region` violation.
- Every tree ends with an empty `alert` outside the landmarks: the route announcer Next.js adds for client-side navigation. It is expected.
- In a first signed-in run, the request form failed "first Tab reaches the skip link" because the test opened it by clicking a link, and the browser's Tab starting point stayed where the link had been, so the first Tab reached the start date. This is browser behaviour after a client-side navigation, not a page defect; the pass now loads the form fresh. The same run showed that a date input keeps focus across its day, month and year parts; the Tab walk now counts it once.
- The pass checks app pages only, after sign-in, so it did not see the sign-in form itself. A later probe of that form found that the first policy blocked Clerk's sign-in checks on ports other than 443 (a CSP message for each port, sign-in itself unaffected). The policy now allows any port on Clerk's protection host in `connect-src`, and a Clerk journey fails on any CSP message from the sign-in form to the dashboard.
- Changes made in the same task that affect accessibility: Decline and Mark returned now open a named confirmation group that receives focus and gives focus back on Cancel; a load error now offers a Try again button after its alert.
- Changed after this pass, in a review follow-up: the confirmation group is now described by its question (`aria-describedby`), and after a Decline or Mark returned that went through, focus moves to the updated request card instead of being lost with the button. The Clerk two-user journey checks both focus moves.

## Limits

- Names are checked from labels and attributes, not with the full accessible name computation; axe covers the rest.
- The Tab walk stops at the first repeated name (for example the second "Browse tools" link on the dashboard), so it covers the top of each page.
- No manual screen reader pass was made.
- The tree pass is supplementary to the axe scans and the keyboard journeys. Its focus walk covers only the first 12 Tab presses and can stop early on a repeated name, so it is no substitute for exhaustive keyboard or screen reader validation.
