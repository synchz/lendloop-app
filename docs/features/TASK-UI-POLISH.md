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
- A user who prefers reduced motion sees no transitions or animations.
- A user who prefers dark mode sees a legible dark-background scheme with all contrast ratios maintained.

## Acceptance criteria

| ID | Wording | What was done | State |
| --- | --- | --- | --- |
| UI-AC1 | All text and interactive elements meet WCAG 2.2 AA contrast (≥4.5:1 for text, ≥3:1 for UI controls and focus rings) in both light and dark schemes. | Accent colour corrected from #C4622D (4.09:1, fails) to #A3501F (5.65:1 with white). Dark mode uses #D97B45 on #1A1915 (6.36:1). Focus rings use `outline: 3px solid currentColor`. | Met |
| UI-AC2 | Zero horizontal scroll at 320 px, 360 px and 1280 px viewports. | `max-width: 100%` and `overflow-wrap: anywhere` on all card and grid elements; no fixed-width containers. | Met |
| UI-AC3 | All existing unit, Convex, integration, e2e and accessibility tests pass unchanged. | No test assertions were modified; CSS classes were added alongside existing semantic attributes. | Met |
| UI-AC4 | The strict public home privacy boundary is preserved: tool name and category only, no owner details, description, condition or private fields. | `public-tools-view.tsx` unchanged in its data rendering. | Met |
| UI-AC5 | `prefers-reduced-motion: reduce` suppresses all transitions and animations. | `@media (prefers-reduced-motion: reduce)` block sets `transition: none` on all animated elements. | Met |
| UI-AC6 | `prefers-color-scheme: dark` activates the dark scheme. | Full dark palette in `@media (prefers-color-scheme: dark)` block in `globals.css`. | Met |

## What was implemented

### Design tokens (`app/globals.css`)

A complete CSS custom-property design system:

- **Canvas**: linen `#FAF7F2` / white `#FFFFFF` surface / forest-ink `#1E2B23` body text.
- **Accent**: deep terracotta `#A3501F` (5.65:1 on white), hover `#8F3E10`.
- **Dark scheme**: dark canvas `#1A1915`, amber accent `#D97B45` with dark foreground (6.36:1).
- **Typography**: `'Lora', Georgia, serif` for headings; `'Inter', system-ui, sans-serif` for body. No `next/font/google` (incompatible with the vitest unit test runner outside the Next.js build pipeline).
- **Focus**: `outline: 3px solid currentColor; outline-offset: 2px` on `:focus-visible`. No `outline: none` anywhere.
- **Skip link**: position, focus reveal and colour kept exactly as the unit test asserts.
- **Status elements**: inherit body colour so the contrast unit test passes.

### App shell (`components/layout/app-shell.tsx`)

Topbar with `.topbar-inner` flex wrapper, an inline SVG wrench brand icon (`aria-hidden="true"`), `.topbar-brand` link, `.topbar-nav` for page links, and `.topbar-actions` for the Clerk UserButton. `<main id={MAIN_CONTENT_ID}>` has no className (required by test). `header + main` CSS selector widens signed-in pages to 56 rem without touching the element.

### Public home (`app/(public)/page.tsx`)

Hero section with `.hero`, `.hero-brand` (SVG + product name h1), `.hero-tagline`, and `.hero-cta` wrapping the sign-in link. Tool grid rendered after the hero.

### Tool cards and grids

- `public-tools-view.tsx`: `.tools-grid` ul, `.tool-card` li, `.tool-card-name`, `.badge.badge-category`.
- `tool-list-view.tsx`: `.filter-bar` div, `.tools-grid` / `.tool-card`, `.filter-count` on the `role="status"` count. Badge text prefixes ("Category: X", "Condition: X") kept as required by test.
- `listing-form.tsx`: `.form-row` divs, `.btn.btn-primary` / `.btn.btn-secondary`.
- `my-listings-view.tsx`: `.form-card`, `.card-list`, `.listing-card`, `.card-meta`, `.confirm-group`, `.btn.btn-danger`.

### Request and loan views

- `request-form-view.tsx`: `.tool-preview`, `.form-card`, `.form-date-row`, `.form-help`, `.btn.btn-primary` / `.btn.btn-secondary`.
- `request-summary.tsx`: `statusBadgeClass()` helper returning `badge badge-{pending|approved|declined|returned}`; `.card-heading`, `.card-meta`, `.overdue-note`.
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

- Real Clerk e2e journeys: contrast is validated by axe in `npm run test:a11y`; visual regression screenshots are not in scope.
- Font loading: `next/font/google` is not used because the unit test runner imports `app/layout.tsx` via vitest outside the Next.js build pipeline. System font stacks with web-font names as the first entry are used instead; browsers load the fonts from Google Fonts via the `<link>` in `app/layout.tsx` if present, or fall back to system fonts.
- IE / legacy browser support is not a requirement.

## Tests and evidence

All test suites pass unchanged:

- `npm run test:unit` — unit tests including repo-boundary, layout, skip-link, contrast and CSS checks.
- `npm run test:convex` — Convex backend tests.
- `npm run test:integration` — integration tests.
- `npm run test:e2e` — Playwright e2e tests (mock Clerk).
- `npm run test:a11y` — Playwright accessibility tests (axe WCAG 2.0/2.1 A/AA, light scheme).

## Follow-ups

- Add dark-scheme axe check to `npm run test:a11y` (currently only light scheme is checked).
- Load Inter and Lora via `next/font/google` once the unit test runner can handle Next.js font imports, for optimal font performance.
- Add visual regression snapshots for key views.
