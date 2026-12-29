# TASK-REVIEW-SECURITY-UX: Security headers, form limits, confirmations, reminder line, admin counts and the accessibility pass

## Requirement

Review follow-up, security and UX part. Add the browser security headers the live site does not send, confirm and document the replay and abuse controls of the signed endpoints, give the forms the same length and date limits as the server, run a scripted accessibility pass and fix what it finds, improve weak empty and error states, ask for confirmation before the final steps Decline and Mark returned, show the latest overdue reminder, and make every admin count use singular and plural forms. Change only what is needed; the server stays the only authority.

## Use cases

- A visitor's browser refuses to frame the site, to sniff a MIME type or to run a script from a host the app does not use.
- A security reviewer reads why the signed endpoints have no rate limit and which controls bound a replay.
- A neighbour typing a long tool name is stopped at 80 characters by the form instead of learning it from the server.
- An owner presses Decline by mistake and can still cancel.
- A borrower with an overdue loan sees that a reminder was recorded two days ago.
- An admin reads "1 listing shown." rather than a count without its singular form.
- A neighbour whose list failed to load can try again without hunting for the reload button.
- A keyboard or screen reader user reaches the skip link first on every page, and every control has a name.

## Acceptance criteria

| ID | Wording | What was done | State |
| --- | --- | --- | --- |
| RSU-AC1 | The app sends X-Content-Type-Options, Referrer-Policy, X-Frame-Options or frame-ancestors, Permissions-Policy and a CSP, with Clerk and Convex still working, and keyless mode still working. | `lib/security-headers.ts`, applied to every path in `next.config.ts`. Recorded with `curl -I` without keys and with a Clerk development instance and a local Convex deployment; the signed-in journeys passed under the policy. | Met locally; live check pending deploy |
| RSU-AC2 | The replay window and idempotency of the webhook endpoints are confirmed from code and tests and documented; rate limiting is added only if simple and safe. | Confirmed and written up in [Replay window, idempotency and rate limiting](../security-and-data-minimization.md#replay-window-idempotency-and-rate-limiting), with two new threat model rows. No rate limit added; the reason is recorded there and in the production note. | Met |
| RSU-AC3 | The listing form inputs carry `maxLength` matching the server's limits; date inputs are checked. | Name `maxLength` 80, description 500, from `LIMITS`. The date pickers get `min` and `max` from the browser's UTC date: start from today to 90 days ahead, end from the start to the last day of a 14 day loan. | Met |
| RSU-AC4 | A scripted accessibility tree pass on the pages reachable without sign-in, and on the signed-in pages if the Clerk journeys can reach them, with output saved and summarised, and real issues fixed. | `tests/accessibility/a11y-tree-pass.spec.ts` and `tests/e2e/clerk/a11y-tree-pass.spec.ts`, output in `docs/evidence/a11y-pass/`, summary in [accessibility pass](../accessibility-pass.md). Every page passes. | Met |
| RSU-AC5 | Empty, loading and error states are reviewed per view and improved only where weak, keeping `role="status"` and `role="alert"`. | Every "Could not load" alert gains a Try again button. The empty Browse tools list and the empty Incoming requests list point to My listings; an empty category suggests All categories. Loading states were already clear. | Met |
| RSU-AC6 | Decline asks for confirmation, following the confirm-group pattern, with sensible names and focus; Mark returned too if sensible. | Both do. The confirmation replaces the buttons, is named (`Confirm decline of request for …`, `Confirm return of …`), receives focus when it opens, and gives focus back to the button on Cancel. | Met |
| RSU-AC7 | The latest sent reminder for an overdue approved loan is shown on My requests, and on Incoming requests if simple, computed from `receivedAt`; only `sent` counts; data minimization kept; tests added. | `lastReminderAt` on `requests:listMine` and `requests:listIncoming`, shown as "Reminder recorded 2 days ago (2026-12-26 09:00 UTC)." and, for the owner, "Reminder to the borrower recorded …". Convex and view tests added. | Met |
| RSU-AC8 | Admin counts pluralise correctly; a listings count is added if there is none. | The text "1 listings" is not in the code or in its history. Listings and lenders gain a count line next to the existing loans count, all through one `shownCount` helper. | Met |
| RSU-AC9 | Unused constants `EVENT_ID_MAX`, `PROVIDER_REF_MAX` and `ERROR_CODE_MAX` are removed if unused everywhere. | Searched in `convex/`, `tests/`, `scripts/`, `n8n/` and the docs: no use. Removed. | Met |
| RSU-AC10 | This note, a changelog line and the feature index entry. | This file, `CHANGELOG.md` under Unreleased, `docs/features/README.md`. | Met |

## What was implemented

### Security headers

`securityHeaders(env)` in `lib/security-headers.ts` returns:

- `Content-Security-Policy`: `default-src 'self'`; `base-uri 'self'`; `object-src 'none'`; `frame-ancestors 'none'`; `form-action 'self'`; `script-src 'self' 'unsafe-inline'`, the Clerk Frontend API, `https://challenges.cloudflare.com` and `https://*.protect.clerk.com`; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: https://img.clerk.com`; `font-src 'self'`; `connect-src 'self'`, the Clerk Frontend API, Clerk telemetry, `https://*.protect.clerk.com:*` (any port) and the Convex origins; `frame-src 'self'`, Turnstile and `https://*.protect.clerk.com`; `worker-src 'self' blob:`. `'unsafe-eval'` is added only outside a production build, for `next dev`.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`.

The Clerk Frontend API host is decoded from `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (the base64 after `pk_test_` or `pk_live_`, ending in `$`) and accepted only if it is a plain host name. The Convex origins come from `NEXT_PUBLIC_CONVEX_URL`: the URL's origin and the matching `wss` (or `ws` for a local `http` deployment). Without keys neither appears.

Why `next.config.ts` and not Clerk's helper: `proxy.ts` calls `clerkMiddleware` only when Clerk keys are present, so its `contentSecurityPolicy` option would leave keyless mode without a policy. Clerk's default policy also allows scripts from any `https:` or `http:` host, and its strict mode needs a nonce on every page, which would stop the public page from being prerendered. `next.config.ts` sends the same headers in both modes. Next.js computes these headers at build time, the same moment it inlines `NEXT_PUBLIC_*` into the browser bundle, so the policy always matches the Clerk instance and Convex deployment the bundle talks to.

Why any port for `*.protect.clerk.com` in `connect-src`: during sign-in, Clerk's client checks fetch a `/probe` address on that host over 443 and also over 8443, 18443, 2082 and 992. A CSP source without a port allows only the default port, so the first policy blocked the four other ports, and Chrome logged a CSP message for each. Sign-in still worked, because the 443 fetch succeeds and Clerk cancels the others, but the console was not clean. The port wildcard applies only to that Clerk host and only to `connect-src`; scripts and frames from it are still allowed on 443 only.

Trade-off: `script-src` keeps `'unsafe-inline'` because the prerendered pages carry Next.js inline scripts without a nonce. Scripts from any other host are refused. A nonce-based policy is a follow-up.

### Replay window, receipts and rate limiting

Checked in the code and the tests, then documented: the 300 second window (`STALE_TIMESTAMP`), receipts per operation and key (`automationReceipts`) and per overdue query (`overdueQueryReceipts`), `409 IDEMPOTENCY_KEY_REUSED` for a reused key with another body, and the 16384 byte limit. Nothing is written for an unverified request. A rate limit inside Convex would need a write per unverified request, so the production note lists rate limiting as a follow-up for the proxy.

### Form limits

`ListingForm` sets `maxLength={LIMITS.TOOL_NAME_MAX}` (80) on the name and `maxLength={LIMITS.TOOL_DESCRIPTION_MAX}` (500) on the description. The browser counts UTF-16 code units and the server counts code points after trimming, so for characters outside the Basic Multilingual Plane (most emoji) the hint stops a little earlier than the server would; the server is still the authority. `RequestFormView` sets `min` and `max` on both date inputs from `dateBounds(today, startDate)`, where `today` is the browser's UTC date passed in by the container.

### Confirmation for Decline and Mark returned

`components/confirm-group.tsx` renders the existing `.confirm-group` style as a named `role="group"` with `tabIndex={-1}`, focuses itself when it opens, and on close gives focus back to the button that opened it if focus would otherwise be lost. The Decline and Mark returned buttons get their element id from `useId`, so no request id reaches the page. The view state is a `PendingConfirm` (`{ id, action: "decline" | "return" }`) held by `useActionRunner`, cleared after any action. The existing listing removal confirmation is unchanged.

Review follow-up: the group is described by its question (`aria-describedby` on the paragraph, id from `useId`). Each request card (`features/requests/request-card.tsx`) has an id from `useId` and `tabIndex={-1}`, and is passed to the confirmation as a fallback. After a Decline or Mark returned that went through, the button that opened the step is gone, so focus moves to the card, where the new status is read. A Convex mutation resolves only after the queries show its result, so the step closes after the row has changed. On Cancel or a refusal, focus still goes back to the button.

### Latest overdue reminder

`requests:listMine` and `requests:listIncoming` return `lastReminderAt` on every row: for an overdue loan, the `receivedAt` of its `overdueReminders` row with outcome `sent` and the newest reminder date (`reminderDateUtc`), else `null`. The query reads through the index `by_request_outcome_date` (`requestId`, `outcome`, `reminderDateUtc`) with `requestId` and `outcome = "sent"` as equality bounds, with the newest reminder date first, and takes the first row. Both conditions are index bounds, so the lookup reads one row whatever the number of newer unsuccessful rows, and none for a loan with no sent reminder. "Latest" still means the newest reminder date, not the newest write-back time. Rows that are not overdue read no reminders. `failed`, `skipped` and `reserved` rows never count. No reminder key, date, outcome, provider reference or error code is returned. The view shows the time as "… ago" from the browser clock (`useNow`, refreshed every minute), with the UTC date and time alongside in a `<time>` element. The row type marks the field optional, so a web build ahead of the Convex functions shows nothing rather than failing.

### Admin counts

`shownCount(count, one, many)` gives "1 listing shown.", "2 listings shown." and the same for loans and lenders. A count line is shown only when the list is not empty, as plain text (not a live region), like the existing loans count.

### Empty and error states

| View | Before | After |
| --- | --- | --- |
| Public list | Loading, empty, unavailable and error states, all clear | Error gains Try again |
| Browse tools | Empty: "No tools are listed yet. Check back soon." | Adds a link to My listings; an empty category suggests All categories; error gains Try again |
| My listings | Empty state points to the form above | Error gains Try again |
| Request form | Not requestable links back to Browse tools | Error gains Try again |
| My requests | Empty state links to Browse tools | Error gains Try again |
| Incoming requests | Empty: "No one has asked to borrow your tools yet." | Adds that requests appear for tools listed on My listings, with a link; error gains Try again |
| Admin | Each list has its own empty message | Error gains Try again |

Try again reloads the page (`components/retry-button.tsx`): the error boundary keeps its fallback, so a reload is what restarts the connection and the queries. The unavailable state (the app is not configured, "can't be shown right now") has no Try again, since a reload would not change it.

### Accessibility pass

See [accessibility pass](../accessibility-pass.md). The checks found no failure on any page. One check failed in the first signed-in run because the request form was reached by a client-side link click, which leaves the browser's Tab starting point where the link was; the pass now loads that page fresh. The pass also showed that Next.js keeps an empty route announcer (`alert`) outside the landmarks, which is expected.

### Removed constants

`EVENT_ID_MAX`, `PROVIDER_REF_MAX` and `ERROR_CODE_MAX` in `convex/domain/automationContract.ts`.

## Out of scope and known limits

- No deploy was made. The live site still sends none of these headers until the web image is rebuilt and redeployed. What the live check after deploy must confirm is listed under Tests and evidence.
- `script-src` allows `'unsafe-inline'`; a nonce-based policy and `Strict-Transport-Security` at the TLS proxy are follow-ups.
- No rate limit in the app; see the security note.
- The listing removal confirmation (owner and admin) still does not move focus; only the two new confirmations do.
- "… ago" uses the browser clock and is refreshed once a minute; the UTC time next to it is exact.
- The tree pass checks names from labels and attributes, not the full accessible name algorithm, and stops its Tab walk at the first repeated name. A manual screen reader pass is still not done.

## Tests and evidence

Commit `7532f9d` (base `57bc4d9`).

| Check | Result |
| --- | --- |
| `npm run lint` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npx vitest run` | exit 0, 5,904 tests in 134 files |
| `npm run build` | exit 0 |
| `npm run test:e2e` | exit 0, 58 passed (48 before, plus 10 header checks) |
| `npm run test:a11y` | exit 0, 33 passed (25 before, plus the tree pass on 8 pages) |
| `npm run test:e2e:clerk` | Run against a Clerk development instance and a local Convex deployment. First run on `7532f9d`: 29 of 30, one sign-in in the unchanged dark-scheme admin test did not reach `/dashboard`; the retry passed 30 of 30 (exit 0). The evidence files are from these runs. |

New tests: `tests/unit/security-headers.test.ts` (key decoding, Convex origins, every directive, `next.config.ts`), `tests/requests/requests-reminders.test.ts` (Convex: only `sent` counts, newest wins, not overdue gives `null`, no extra fields, read only), `tests/unit/review-security-ux-views.test.ts` (confirmations, no ids in the page, reminder text, `timeAgo` boundaries, admin counts, Try again, empty states, form limits), `tests/e2e/security-headers.spec.ts` (headers on every route and no CSP violation in the browser), and the two tree pass specs. The two-user and admin Clerk journeys now go through the confirmations, and the two-user journey checks focus on open and on Cancel.

After the CSP fix (`4478e50`, recorded on `72d6104`, which adds only a documentation change on top):

| Check | Result |
| --- | --- |
| `npm run lint` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npx vitest run` | exit 0, 5,905 tests in 134 files (one more: the `connect-src` port test) |
| `npm run build` | exit 0 |
| `npm run test:e2e` | exit 0, 58 passed |
| `npm run test:a11y` | exit 0, 33 passed |
| `npm run test:e2e:clerk` | exit 0, 31 passed in one run (one more: the sign-in under the policy reports no CSP message) |

A browser probe of `/sign-in` on a production build in Clerk mode, typing the test user's email up to the password step three times, recorded no CSP message after the fix. Some requests in that probe end as `net::ERR_ABORTED`: Clerk's own script cancels the probe fetches on the other ports once the 443 fetch has answered, and requests in flight are cancelled when the probe leaves the page. They are not CSP or network failures: the same ports answer from the test host, and no CSP message names them.

Baselines changed on purpose: two view tests that said an error state has no button now allow exactly the Try again button, and the row shape tests of the two request lists include `lastReminderAt`.

Headers recorded locally with `curl -I` on a keyless build, on `/`, `/sign-in`, `/tools`, `/admin`, a missing `/_next/static` file and `/favicon.ico`: all five headers on every answer, including the 307 redirects and the 404s. With a Clerk development instance and a local Convex deployment, `/sign-in` carried the same policy with the instance's Frontend API host in `script-src` and `connect-src`, and `http://127.0.0.1:3210` and `ws://127.0.0.1:3210` in `connect-src`. No CSP violation was reported on any signed-out or signed-in page in the tree pass. The tree pass looks at app pages only after sign-in, so it missed that the first policy blocked Clerk's checks on four ports during the sign-in itself (see Security headers above); this was fixed in a follow-up commit, and a Clerk journey now signs in and fails on any CSP message from the sign-in form to the dashboard.

What the live check after deploy must confirm, on `https://lendloop.187.127.210.74.sslip.io`:

1. `curl -sI` on `/`, `/sign-in` and `/admin` shows all five headers, and the policy names the live Clerk instance's Frontend API host and the live Convex deployment as `https://` and `wss://` origins (the image must be built with the live `NEXT_PUBLIC_*` values).
2. The reverse proxy does not drop or duplicate them (one `Content-Security-Policy` header).
3. In a browser with the console open: the public list loads, sign-in shows Clerk's form (and its Turnstile check if Clerk shows one), the dashboard loads its data over the Convex WebSocket, and the console shows no "Content Security Policy" message.
4. A page of the site cannot be framed by another origin.

## Redeploy notes

- Deploy the Convex schema and functions before the web image. The schema adds the index `by_request_outcome_date` on `overdueReminders` (an additional index, no data change), and `requests:listMine` and `requests:listIncoming` read through it. `npx convex deploy` pushes the schema and the functions together and fills the index before the new functions are registered, so a large `overdueReminders` table makes that push slower.
- Then rebuild and redeploy the web image with the live `NEXT_PUBLIC_*` values, and run the live check above.

## Follow-ups

- Replace `'unsafe-inline'` in `script-src` with a per-request nonce, and send `Strict-Transport-Security` at the TLS proxy.
- Rate limiting at the proxy in front of the signed endpoints, and for sign-in and mutations.
- Move focus into the listing removal confirmations too, with the same component.
- A manual screen reader pass.
- A fresh sign-in and sign-out smoke test on the deployed release. Two earlier Clerk runs each had one sign-in that did not reach `/dashboard`, and the retry passed. The cause is not known.

## Review follow-ups

- `lastReminderAt` read at most 31 reminder rows, so a sent reminder behind 31 newer unsuccessful rows was missed. It then filtered on `sent` inside the `by_request_date` range and took the first match, which could still read every reminder row of a loan with no sent reminder. It now reads through the new index `by_request_outcome_date` (`requestId`, `outcome`, `reminderDateUtc`), with `requestId` and `outcome` as equality bounds and the newest reminder date first, and takes the first row. This is a schema change, an additional index only: no field, table or stored row changes, and `by_request_date` stays for the write-back and the overdue selection. `tests/domain/schema.test.ts` checks that the index exists with these fields. A regression test puts 40 newer failed, skipped and reserved rows after one sent reminder and checks both views. Another test checks that the newest reminder date wins over a later write-back time.
- The Decline and Mark returned confirmations are described by their question, and focus moves to the updated request card after a change that went through. Covered by view tests and by the Clerk two-user journey.
- The [accessibility pass](../accessibility-pass.md) now says that the tree pass is supplementary, that its focus walk covers only the first 12 Tab presses and can stop on a repeated name, and that it is no substitute for exhaustive keyboard or screen reader validation.
