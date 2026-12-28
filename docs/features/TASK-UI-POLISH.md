# TASK-UI-POLISH: Warm Neighbourhood Tool Library visual design

## Requirement

Apply a cohesive, production-grade visual design to the LendLoop application while keeping every existing test passing unchanged. The design should make the app feel like a warm, neighbourhood-scale tool-sharing service, not a default Next.js scaffold.

## Use cases

- A visitor opens the public home page and sees a welcoming hero with the product name, tagline and a clear sign-in call-to-action, with the available tools listed below.
- A signed-in member sees a topbar with the app brand and navigation links to their key flows.
- A borrower browses tools in a card grid with category and condition badges, then completes a request form with clearly grouped date fields.
- An owner sees their listings and incoming requests in readable cards with status badges (Pending, Approved, Declined, Returned) and differentiated action buttons.
- An admin views listings, all loans and lenders in distinct section cards with Remove, Mark trusted and Remove mark buttons clearly differentiated.
- A keyboard user navigates every page with visible focus rings and reaches all controls without horizontal scrolling at any supported viewport width.
- A user who prefers reduced motion sees transitions and animations shortened to an imperceptible 0.01 ms.
- A user who prefers dark mode sees a legible dark-background scheme with all contrast ratios maintained.

## Acceptance criteria

All ratios below are WCAG 2.2 relative-luminance contrast ratios worked out from the colour values in `app/globals.css`.

| ID | Wording | What was done | State |
| --- | --- | --- | --- |
| UI-AC1 | All text and interactive elements meet WCAG 2.2 AA contrast (≥4.5:1 for text, ≥3:1 for UI controls and focus rings) in both light and dark schemes. | Text: accent `#A3501F` with white text 5.64:1 (hover `#8F3E10` 7.33:1); dark accent `#D97B45` with `#1A1915` text 5.75:1 (hover `#E8894E` 6.80:1). The "Request to borrow" link keeps those button colours in every link state. Focus rings on filled accent buttons and links are ink over the surface (light 14.74:1 on white, 13.79:1 on the canvas; dark 12.81:1 on the surface, 14.51:1 on the canvas). Form control and outlined button edges use `--color-control-border`: light `#7D7366` 4.65:1 on white, 4.35:1 on the canvas, 4.10:1 on the raised surface; dark `#8A8478` 4.18:1 on the surface, 4.73:1 on the canvas, 3.80:1 on the raised surface. Evidence: `tests/unit/ui-contrast.test.ts` (every token pair, both schemes), `tests/unit/ui-layout-styles.test.ts` (which rule uses which token), and axe plus a computed-contrast check of the "Request to borrow" link in `npm run test:e2e:clerk`. | Met |
| UI-AC2 | Zero horizontal scroll at 320 px, 360 px and 1280 px viewports. | `overflow-wrap: anywhere` on `main` and the header, grids with `min(100%, …)` columns, and a header whose navigation wraps instead of overflowing. Public pages: `npm run test:e2e` (`tests/e2e/responsive.spec.ts`, 320 and 360 px). Signed-in pages: `npm run test:e2e:clerk` (`tests/e2e/clerk/narrow-and-schemes.spec.ts`, 320, 360 and 1280 px, five pages each, and `/admin` at 360 px). | Met |
| UI-AC3 | All existing unit, Convex, integration, e2e and accessibility tests pass unchanged. | No existing test file was changed. New tests were added (see Tests and evidence). | Met |
| UI-AC4 | The strict public home privacy boundary is preserved: tool name and category only, no owner details, description, condition or private fields. | `public-tools-view.tsx` still renders only `name` and `category`; the change adds classes and a "Category:" label only. | Met |
| UI-AC5 | `prefers-reduced-motion: reduce` suppresses all transitions and animations. | The `@media (prefers-reduced-motion: reduce)` block sets `animation-duration` and `transition-duration` to `0.01ms !important`, `animation-iteration-count: 1 !important` and `scroll-behavior: auto !important` on every element and pseudo-element. In a browser this is checked on `/` only (`npm run test:a11y`, axe with reduced motion requested); the rule itself uses the universal selector, so it applies on every page. | Met |
| UI-AC6 | `prefers-color-scheme: dark` activates the dark scheme. | Full dark palette in the `@media (prefers-color-scheme: dark)` block of `globals.css`. axe in the dark scheme: `/` and `/sign-in` in `npm run test:a11y`; every signed-in page, `/admin` with its lists and `/tools` with a requestable listing in `npm run test:e2e:clerk`. | Met |

## What was implemented

### Design tokens (`app/globals.css`)

A CSS custom-property design system, with a light set in `:root` and a dark set in `@media (prefers-color-scheme: dark)`:

- **Canvas**: linen `#FAF7F2` / white `#FFFFFF` surface / forest-ink `#1E2B23` body text.
- **Accent**: deep terracotta `#A3501F` (5.64:1 with white), hover `#8F3E10`.
- **Dark scheme**: dark canvas `#1A1915`, accent `#D97B45` with dark text `#1A1915` on it (5.75:1).
- **Borders**: `--color-border` is for card edges and dividers only (it is decorative). `--color-control-border` is the edge of inputs, selects, textareas, the category filter and the outlined secondary button, at 3:1 or more in both schemes.
- **Typography**: system font stacks only: `Georgia, 'Times New Roman', serif` for headings and `system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif` for body text. No web font is loaded, and no external font host is contacted: there is no `@font-face`, no `@import`, no `url()`, no font `<link>` and no `next/font` import. `tests/unit/ui-layout-styles.test.ts` checks this.
- **Focus**: `outline: 3px solid currentColor; outline-offset: 2px` on `:focus-visible`, and no `outline: none` anywhere. Filled accent buttons and links (`.btn-primary`, `.btn-request`, `.sign-in-cta`) use the ink colour for their ring, because their own text colour is close to the surface around them.
- **Link states**: the button-styled links set their text colour for `:link`, `:visited`, `:hover` and `:active` with two-class selectors, which beat the plain `a:link` rules without `!important`. The only `!important` left is in the reduced-motion block.
- **Skip link**: position, focus reveal and system colours kept as `tests/unit/page-quality.test.ts` asserts.

### App shell (`components/layout/app-shell.tsx`, header rules in `globals.css`)

Topbar with `.topbar-inner`, an inline SVG wrench brand icon (`aria-hidden="true"`), the `.topbar-brand` link with the visible product name, `.topbar-nav` (the "Primary" navigation landmark) and `.topbar-actions` for the Clerk UserButton. `<main id={MAIN_CONTENT_ID}>` has no className; the `header + main` selector widens signed-in pages to 56 rem.

- The header has a minimum height of 3.5 rem and grows with its content. Below 56 rem the navigation takes its own row under the brand and the account menu and wraps onto more rows when it needs to. No link is hidden at any width, and the brand text stays visible, so the brand link is named by its visible text everywhere.
- The header is sticky only from 56 rem up, where it is one row (two if the links wrap). On narrower screens it scrolls away with the page, so it never covers a large part of a small screen.
- `html { scroll-padding-top: 7rem }` keeps a control that gets focus, or an anchor target, clear of the sticky header.

### Public home (`app/(public)/page.tsx`)

Hero section with `.hero`, `.hero-brand` (SVG + product name h1), `.hero-tagline`, and `.hero-cta` wrapping the sign-in link. Tool grid rendered after the hero.

### Tool cards and grids

- `public-tools-view.tsx`: `.tools-grid` ul, `.tool-card` li, `.tool-card-name`, `.badge.badge-category`.
- `tool-list-view.tsx`: `.filter-bar` div, `.tools-grid` / `.tool-card`, `.filter-count` on the `role="status"` count. Badge text prefixes ("Category: X", "Condition: X") kept as required by test. The description keeps its line breaks with an inline `white-space: pre-line`, as the unit tests assert.
- `listing-form.tsx`: `.form-row` divs, `.btn.btn-primary` / `.btn.btn-secondary`.
- `my-listings-view.tsx`: `.form-card`, `.card-list`, `.listing-card`, `.card-meta`, `.confirm-group`, `.btn.btn-danger`.

### Request and loan views

- `request-form-view.tsx`: `.tool-preview`, `.form-card`, `.form-date-row`, `.form-help`, `.btn.btn-primary` / `.btn.btn-secondary`.
- `features/requests/messages.ts`: `statusBadgeClass()` next to `statusLabel()`, the one status-to-badge mapping (`badge badge-{pending|approved|declined|returned}`, muted badge for an unknown status). `request-summary.tsx` and the admin loans list both use it.
- `request-summary.tsx`: `.card-heading`, `.card-meta`, `.overdue-note`.
- `my-requests-view.tsx`: `.card-list`, `.request-card`, `.card-actions`.
- `incoming-requests-view.tsx`: same card pattern; Approve gets `.btn.btn-primary`, Decline `.btn.btn-secondary`.
- `return-loan-button.tsx`: `.btn.btn-secondary`.

### Admin panel (`features/admin/admin-view.tsx`)

Three `.admin-section` section cards (Listings, All loans, Trusted lenders). Listings use `.listing-card` with category badge and lender ref. Confirm-remove group uses `.confirm-group` with `.btn.btn-danger` for confirm and `.btn.btn-secondary` for cancel. Remove listing button uses `.btn.btn-danger` with an accessible label. Lenders: Mark trusted uses `.btn.btn-primary`, Remove mark uses `.btn.btn-secondary`. All `aria-label` attributes preserved exactly.

### Sign-in page (`app/(auth)/sign-in/[[...sign-in]]/page.tsx`)

Clerk `<SignIn>` widget wrapped in `.auth-center` div for centred layout. `<main id={MAIN_CONTENT_ID}>` unchanged.

### Dashboard (`app/(app)/dashboard/page.tsx`)

`.dashboard-grid` ul with `.quick-action-card` li elements, each containing an h2 and a description paragraph.

## Out of scope and known limits

- Visual regression screenshots are not in scope.
- Fonts: system font stacks only, as above. Loading a hosted web font (for example through a `<link>` to a font service) would send every visitor's IP address to that host, including visitors of the public page, so it is not done.
- Contrast is checked on tokens (unit tests) and on rendered pages (axe). axe files text in the same colour as its background as "incomplete", not as a violation, so the "Request to borrow" link's text contrast is also worked out from its computed colours in `tests/e2e/clerk/narrow-and-schemes.spec.ts`.
- A `:visited` colour cannot be read back in a browser (browsers hide it for privacy), so the visited state of the button-styled links is covered by the style rule check in `tests/unit/ui-layout-styles.test.ts`, not by a browser measurement.
- The reduced-motion browser check runs on `/` only.
- No manual screen reader pass was done for this change.
- IE / legacy browser support is not a requirement.

## Tests and evidence

New tests (no existing test file was changed):

- `tests/unit/ui-contrast.test.ts`: every text pair (≥4.5:1) and every control-edge and focus-ring pair (≥3:1) the pages use, read from the light and dark tokens in `app/globals.css`.
- `tests/unit/ui-layout-styles.test.ts`: the button-styled links keep their colours in every link state; filled buttons have an ink focus ring; the header has a minimum height, wraps its navigation and is sticky only from 56 rem; `scroll-padding-top` is set; no header rule hides the navigation or the brand text; form controls and the secondary button use the control border colour; no external font or style sheet is loaded; `!important` only in the reduced-motion block; request rows and the admin loans list give each status the same badge.
- `tests/e2e/clerk/narrow-and-schemes.spec.ts` (runs in `npm run test:e2e:clerk`): the primary navigation links and the brand name are visible at 360 and 320 px, a navigation link works at 360 px, and no signed-in page scrolls sideways at 320, 360 or 1280 px; the admin sees and follows the Admin link at 360 px; axe at 360 px on five signed-in pages in the light and the dark scheme; axe on `/tools` while another user's requestable listing is shown, light and dark, 1280 and 360 px, with the link's text contrast (≥4.5:1, at rest and on hover) and focus-ring contrast (≥3:1) worked out from its computed colours; Shift+Tab through `/tools` in a short window never leaves the focused control under the sticky header; axe in the dark scheme on every signed-in page and on `/admin` with its lists.

Results of the checks run on this change (counts are tests unless noted):

| Command | Result |
| --- | --- |
| `npm run lint` | Exit 0, no errors. 4 warnings, all in untracked local Convex codegen files (`convex/_generated/`), none in tracked files |
| `npm run typecheck` | Exit 0 |
| `npm run test:unit` | 131 files, 5823 passed |
| `npm run test:convex` | 76 files, 3052 passed |
| `npm run test:integration` | 21 files, 2084 passed |
| `npm run build` | Exit 0 |
| `npm run test:e2e` | 48 passed |
| `npm run test:a11y` | 25 passed |
| `npm run test:e2e:clerk` | 27 passed (21 existing journeys and the 6 in `narrow-and-schemes.spec.ts`), against a Clerk development instance and a local Convex deployment |
| `npx vitest run tests/unit/repo-boundary.test.ts` | 33 passed |

## Follow-ups

- If a web font is wanted, self-host it with `next/font/local` (served from the app's own origin, no outside request) and check that the unit test runner can import `app/layout.tsx` with it.
- Run the reduced-motion browser check on the signed-in pages too.
- Add visual regression snapshots for key views.
- A manual screen reader pass of the signed-in header at narrow widths.
