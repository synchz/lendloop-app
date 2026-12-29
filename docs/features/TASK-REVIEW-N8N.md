# TASK-REVIEW-N8N: Delivery failures on the admin page

## Requirement

Review follow-up, n8n failure visibility. The admin query `admin:listDeliveryFailures` returns the notification events Convex gave up on (exhausted) and the failure reports of the n8n error workflow, but no page called it, so a failed delivery was visible only to someone who ran the query by hand. Add an admin-only Delivery failures section to the admin page with both lists, consistent with the other admin sections, and make the failure path diagram end there.

## Use cases

- An admin opens `/admin` and sees which notification events were not delivered, how many attempts were made and with which failure code.
- An admin matches a failed n8n run to its event by the event id and correlation ids, and to the n8n execution by its id.
- An admin sees "No delivery failures." when nothing failed.
- An operator recovering an exhausted event takes its event id from the page, then follows the recovery steps in the automation contract.
- A reviewer reading the failure path diagram sees where a failure ends up for a person.

## Acceptance criteria

| ID | Wording | What was done | State |
| --- | --- | --- | --- |
| RN-AC1 | An admin-only Delivery failures section on the admin page shows both lists: event type, attempts, failure code and class, times in UTC, correlation ids. | `features/admin/delivery-failures-view.tsx` and `features/admin/delivery-failures.tsx`, placed after Trusted lenders. Exhausted events: type, attempts, code and class, created and exhausted times, event id, correlation ids. Failure reports: event type, code and class, event status, received time, event id, workflow, execution and correlation ids. Times are UTC to the second. | Met |
| RN-AC2 | Loading, empty ("No delivery failures.") and error states, consistent with the other admin sections. | `aria-busy` and a `role="status"` loading line; "No delivery failures." in a status when both lists are empty, and a plain line per list when only one is; a `role="alert"` with Try again on error. Counts use singular and plural forms; the 200 row note is shown when a list was cut short. | Met |
| RN-AC3 | Admin only. | The section is mounted only in the ready admin view, after `admin:isAdmin` answered true, so its query is never sent for anyone else; Convex checks the admin role on the query itself (unchanged, tested in `tests/admin` and `tests/dispatch`). An ordinary user at `/admin` still sees no h2 and no list (Clerk journey). | Met |
| RN-AC4 | Tests: Convex tests exist for the query; view tests added. | `tests/unit/delivery-failures-view.test.ts` (16 tests), the reference test in `tests/unit/admin-pages.test.ts`, and a check in the Clerk admin journey. | Met |
| RN-AC5 | The Mermaid sequence diagram in `n8n/README.md` ends at the admin Delivery failures section; linked from the README. | The last participant is "Admin page (Delivery failures)" and the last two steps open `/admin`, which subscribes to the admin query `admin:listDeliveryFailures` (a Convex query, shown as its own participant, not an HTTP action). The README already links the failure path. | Met |
| RN-AC6 | The README known limit and the failure path text describe the new section. | README "Known limits", the intro of "Failure path" in `n8n/README.md`, `docs/architecture.md`, `docs/automation-contract.md` (where failures are visible, and step 1 of the recovery) and the admin row of the field table in the security note. | Met |
| RN-AC7 | This note, a changelog line and the feature index entry. | This file, `CHANGELOG.md` under Unreleased, `docs/features/README.md`. | Met |

## What was implemented

### The section

`DeliveryFailuresView` is presentation only. It renders a `section` named by its h2 "Delivery failures", with an h3 "Exhausted events" and an h3 "Workflow failure reports", each with its own list named by its heading. Rows are read by field name, so a payload, recipient or lease can never be rendered (the query does not return them either). Document ids are used only as React keys. A missing value is written in words: "no code", "none", "Unknown event", "not in the outbox". An unexpected failure class reads "unknown".

`DeliveryFailuresSection` holds the query (`listDeliveryFailuresRef` in `features/admin/references.ts`) inside its own error boundary. If this one query fails, the section shows its alert and the listings, loans and lenders stay usable. `AdminView` takes the section as a `deliveryFailures` slot and renders it only in the ready state; `admin-page.tsx` passes it only then.

No server code changed: `admin:listDeliveryFailures` is used as it was (admin only, read only, at most 200 rows per list, newest first).

### Documentation

- `n8n/README.md`: the failure path intro and the last two steps of the diagram name the admin page's Delivery failures section.
- `README.md` "Known limits": the line that said no page shows the failures now says where they are shown, and that recovery is still a manual step.
- `docs/architecture.md`, `docs/automation-contract.md`, `docs/security-and-data-minimization.md`: the same, where they named only the query.

## Out of scope and known limits

- Read only. There is still no in-app replay of an exhausted event; recovery stays the operator step in the Convex dashboard ([Recovering an exhausted event](../automation-contract.md#recovering-an-exhausted-event)). Replay as an admin power needs an owner decision.
- Events waiting because delivery is not configured (`DELIVERY_NOT_CONFIGURED`) stay pending and are not listed, as before.
- Each list stops at 200 rows with no paging, like the other admin lists.
- The section is not shown on the live site until the web image is rebuilt and redeployed. This branch's own commits change no Convex code: `admin:listDeliveryFailures` is already on `main`. The branch also carries the security and UX commits, whose `convex/requests.ts` change (`lastReminderAt`) and schema change (the additional index `by_request_outcome_date` on `overdueReminders`) need a Convex push before the web image is deployed; see the [redeploy notes](TASK-REVIEW-SECURITY-UX.md#redeploy-notes).

## Tests and evidence

Feature commit `ef3a0e1` (base `7860159`, on `polish/security-ux`). The checks below ran on `fb23509`: the feature, the draft of this note, and the connect-src fix of the security and UX branch brought in by cherry-pick (`7e1763c`, `860717d`, `fb23509`).

| Check | Result |
| --- | --- |
| `npm run lint` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npx vitest run` | exit 1 on `fb23509`: 5,920 of 5,921 passed in 135 files; the one failure was the relative link check, because the draft of this note linked an evidence file that had not been added yet. The commit that finishes this note adds the file, and the check passes there (see below). |
| `npm run build` | exit 0 |
| `npm run test:e2e` | exit 0, 58 passed |
| `npm run test:a11y` | exit 0, 33 passed |
| `npm run test:e2e:clerk` | exit 0, 31 passed in one run, against a Clerk development instance and a local Convex deployment |

On the commit that finishes this note (documentation and one evidence file only, no code), `npm run lint` and `npm run typecheck` exit 0 and `npx vitest run` exits 0 with 5,921 tests in 135 files.

Local run with real rows: the local Convex deployment had a random signing secret and an `N8N_WEBHOOK_URL` on a loopback stub that answers every POST with `501`, which the dispatcher treats as final. The notification events created by the Clerk journeys were exhausted after one attempt with `HTTP_501`. In the tree pass of `/admin` as the admin, the section showed "42 exhausted events shown." and one card per event (event type, `Attempts: 1`, `Failure: HTTP_501 (permanent)`, created and exhausted times in UTC, event id, `Correlation ids: none`); the outline gained the h2 "Delivery failures" and the two h3 headings, and every check of the pass held. The tree is in [`docs/evidence/a11y-pass/signed-in-admin-delivery-failures.txt`](../evidence/a11y-pass/signed-in-admin-delivery-failures.txt), with the document id inside each event id replaced by `<id>`. No failure report was posted in this run (there was no n8n), so that list showed "No workflow failure reports."; the report rows are covered by the view tests.

## Follow-ups

- Owner decision on an admin replay of exhausted events, then a button in this section.
- Paging for the admin lists.
- Show workflow failure report rows through a live n8n error workflow: fail a run in a local n8n with the error workflow linked, and check that its report appears in this section. So far the report rows are covered by the view tests and by rows added directly to a local deployment, not by a live run.

## Review follow-ups

- The view keeps its own copy of the response types. Two type checks in `tests/unit/delivery-failures-view.test.ts` now run in `npm run typecheck`: what `admin:listDeliveryFailures` returns (`AdminDeliveryFailures` in `convex/admin.ts`) must fit the view's types, and each row type must have the same fields as the server's. Removing a field from the view's row type makes the type check fail. No server code changed.
- Narrow layout with long ids: two failure reports with 128-character ids for the event, workflow, execution and correlation (the contract's maximum for these tokens) were added to a local Convex deployment, next to the exhausted events of earlier local runs. At 360 px, signed in as the admin, the page did not scroll sideways, no element of the section extended past it, and no element clipped its content: the ids wrap inside their cards. This was a one-off local check; the Clerk journey that keeps `/admin` from scrolling sideways at 360 px runs against whatever rows the deployment holds.
