# TASK-IDENTITY: Sign-in and identity

## Requirement

REQ-003: Visitors can sign in to lend or borrow. REQ-010: Protected data and actions require a signed-in user, and the backend enforces this on its own.

This task delivers the sign-in entry point, a protected shell, the Convex auth configuration and the server-side identity helpers. It covers only the identity part of these requirements. Protected queries and mutations that use the helpers arrive with the features that need them, so REQ-010 is not complete until those features call the helpers.

## Use cases

- A visitor opens the public page, sees "Sign in to lend or borrow" and follows it to the sign-in page.
- A signed-in user lands on the dashboard.
- A visitor who opens a protected route without a session is sent to sign-in.
- A signed-in user's session ends or expires, and protected pages and data stop being available.
- A neighbourhood organiser is named in the server allowlist and is treated as admin by the backend. No one else can become admin by editing a request or a token claim.
- The site is deployed before the sign-in keys are set: the public page still works and every protected route stays closed.

## Acceptance criteria

- REQ-003-AC1: "Sign in to lend or borrow" is visible.
- REQ-003-AC2: It opens the configured Clerk sign-in flow.
- REQ-003-AC3: Successful sign-in returns the user to an appropriate authenticated route.
- REQ-010-AC1: Unauthenticated visitors are redirected to sign-in.
- REQ-010-AC2: Convex independently rejects unauthenticated protected queries and mutations.
- REQ-010-AC3: Session loss or expiry does not expose protected data.

## What was implemented

- Public page: keeps the product name and tagline and adds a plain link "Sign in to lend or borrow". It needs no Clerk keys. The public page is static, so it is built once, and it uses no Clerk components. The link target is `NEXT_PUBLIC_CLERK_SIGN_IN_URL` when that is `/sign-in` or a path under `/sign-in`, otherwise `/sign-in`.
- Configured sign-in path: `NEXT_PUBLIC_CLERK_SIGN_IN_URL` must be `/sign-in` or a path under `/sign-in` (for example `/sign-in/start`). Any other value falls back to `/sign-in`, including other same-site paths such as `/welcome/sign-in`, full URLs, protocol-relative values, values with backslashes or control characters, and protected paths. The sign-in form is given only the path part, with any query or fragment removed. This rule applies to the app's own sign-in link, to its redirects and to the `signInUrl` given to the Clerk provider, so the provider never reads the raw value.
- Sign-in route `app/(auth)/sign-in/[[...sign-in]]/page.tsx`: shows the Clerk sign-in form. The sign-in page is expected to return the user to the page they were trying to reach, or to `/dashboard`. This return has not been checked with a completed sign-in. Without keys the route shows a short "not available" notice and no form.
- Protected shell `app/(app)/layout.tsx` and `app/(app)/dashboard/page.tsx`: the layout checks the session on every request and redirects to sign-in when there is none. It also redirects when Clerk is not configured. The shell has landmarks, a skip link and the account menu.
- `proxy.ts`: redirects visitors without a session away from protected routes. Without keys it never calls Clerk, redirects protected routes to sign-in and lets public routes through.
- Root layout: wraps the app in the Clerk provider only when both keys are present, so the public page cannot crash on missing keys. The public page is static, so whether the provider wraps it is decided at build time, from the keys present during the build. Routes rendered per request decide on each request. The provider receives `signInUrl` from the resolved sign-in path.
- `lib/auth-config.ts`: framework-free helpers for the "keys present" check, protected paths (case and percent-encoding aware, undecodable paths count as protected), a sign-in path limited to `/sign-in` and paths under it (dot segments and encoded separators fall back to `/sign-in`), a form path without query or fragment, and the fail-closed access decision.
- `convex/auth.config.ts`: trusts the issuer in `CLERK_JWT_ISSUER_DOMAIN` for the `convex` audience. A missing, blank, non-https or unparsable value trusts no issuer, so every token is rejected.
- `convex/schema.ts`: a `users` table with issuer, subject and creation time, indexed by issuer and subject. It has no role, owner or trusted field.
- `convex/lib/identity.ts`: `requireIdentity`, `requireViewer`, `ensureViewer` and `requireAdmin`. The caller is derived only from the authenticated identity and mapped to its `users` row. Rejections are stable codes (`UNAUTHENTICATED`, `FORBIDDEN`, `USER_NOT_FOUND`) with no user data.
- `convex/domain/authorization.ts` and `convex/domain/errors.ts`: pure role and error-code rules. Admin comes only from the `LENDLOOP_ADMIN_CLERK_IDS` allowlist, read on every call, so removing an ID takes effect immediately.
- Script `test:convex`, a CI step for it, and the README script table entry.

## Out of scope and known limits

- No public Convex query or mutation exists yet. The helpers are ready for the first protected function; until then REQ-010-AC2 is shown by the helper tests only.
- The web app does not yet connect to Convex, so `NEXT_PUBLIC_CONVEX_URL` is not used and no token is passed on from Clerk yet.
- Real sign-in, redirect after sign-in, session expiry and issuer validation need free Clerk keys and a live sign-in. They have not been run and are not claimed. In particular, the return to the requested page or `/dashboard` after sign-in has not been checked with a completed sign-in.
- The Clerk-configured branch of the proxy and the sign-in form are not covered by automated tests, because they need Clerk's runtime. The root provider is covered only for the `signInUrl` it is given, not for how Clerk uses it.
- Only the dashboard is a protected route. New protected routes must be added to the protected path list in `lib/auth-config.ts`, and the layout check still applies.
- The layout check does not re-run on client-side navigation between protected pages. Protected data must always be fetched through Convex, which authorizes each call.
- No sign-up route, no profile data and no email or name is stored; the user row holds only issuer, subject and creation time.
- No loading state for the protected shell and no custom styling; the sign-in link and notice use default browser styling.
- A session that has expired reaches Convex as no identity, which is tested as session loss. Token signature and expiry checks are done by Convex against the configured issuer and are not re-implemented here.
- The generated Convex API files are not committed. They are produced when the deployment is set up.

## Tests and evidence

Commands:

- `npm run lint`
- `npm run typecheck`
- `npm run test:convex`
- `npm run test:unit`
- `npm run build`

Results are recorded by the checks run on the commit. Tests added:

- `tests/identity/identity.test.ts` (Convex helpers with synthetic identities: one admin and two users, fixed clock):
  - Anonymous callers are rejected by every helper, create no user row, and an identity without a subject or issuer is rejected.
  - A signed-in user gets a row from the authenticated subject with the user role, the mapping is idempotent, users stay separate, and the same subject from another issuer does not map to an existing row.
  - Admin comes only from the allowlist: allowlisted subject is admin, other users are refused, changing the allowlist takes effect at once, and an empty allowlist makes nobody admin.
  - Forged claims (`role`, `roles`, `isAdmin`, `admin`, `trusted`, `ownerId`, `userId`) are ignored, and the schema refuses a stored role.
  - Session loss: the same caller is rejected once the identity is gone, the rejection carries only the code, and a lost admin session keeps no admin access.
- `tests/identity/auth-config.test.ts`: the issuer is trusted only when it is an https URL, and a missing, blank or invalid value trusts nothing.
- `tests/unit/auth-config.test.ts`: keys-present check, protected paths, sign-in path rules (`/sign-in` and paths under it are accepted; other same-site paths, off-site values, protocol-relative values, backslashes, control characters, dot segments and protected paths fall back to `/sign-in`), the form path without query or fragment, and the fail-closed access decision.
- `tests/unit/authorization.test.ts`: allowlist parsing, exact-match roles and stable error codes.
- `tests/unit/public-page.test.ts`: the public page shows the sign-in text, name and tagline without keys, the link follows a configured path under `/sign-in` and falls back to `/sign-in` otherwise, and the sign-in route fails closed.
- `tests/unit/protected-shell.test.ts`: the protected layout redirects without a session or without keys, renders for a signed-in user, and redirects again after session loss.
- `tests/unit/root-layout.test.ts`: with keys, the provider element receives the resolved sign-in path as `signInUrl` (default, a path under `/sign-in`, and fallback for off-path, off-site, backslash and protected values); without keys there is no provider. The provider is replaced by a stand-in, so only the prop is checked.
- `tests/unit/proxy.test.ts`: without keys, protected routes redirect to sign-in and public routes pass through.

Manual evidence: Clerk development keys are available, but these live checks have not been run: a completed sign-in, the return after sign-in (to the requested page or `/dashboard`), sign-out or session expiry, and live issuer validation. None of them is claimed.

## Follow-ups

- Add the first public Convex function in a task that owns its path, using `requireViewer`, `ensureViewer` or `requireAdmin`.
- Connect the web app to Convex with the Clerk token once `NEXT_PUBLIC_CONVEX_URL` is set.
- Run the manual sign-in checks with free Clerk keys and record the result.
- Add loading, error and permission-denied states to the protected shell as features arrive.
- Add a sign-up route if the product needs one.
