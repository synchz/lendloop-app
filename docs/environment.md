# Environment

Where each setting lives. The routes that use them are in [Setup](setup.md).

## Environment variable names

Names only. [.env.example](../.env.example) is the list to copy; set values locally and never commit them.

| Name | Where it is set | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | web app | Clerk browser key |
| `CLERK_SECRET_KEY` | web app | Clerk server key (private) |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex deployment (a copy in `.env.local` is optional) | Issuer Convex trusts; read only by `convex/auth.config.ts` |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL` | web app | Sign-in path (only `/sign-in` and below are accepted) |
| `NEXT_PUBLIC_CONVEX_URL` | web app | Convex deployment URL |
| `LENDLOOP_CONVEX_SITE_URL` | n8n environment (and the live check command) | Convex HTTP actions address n8n calls; `https`, or `http` for a loopback host only |
| `LENDLOOP_ADMIN_CLERK_IDS` | Convex deployment | Comma-separated admin allowlist |
| `N8N_WEBHOOK_URL` | Convex deployment | n8n address events are posted to; `https`, or `http` for a loopback host only |
| `LENDLOOP_WEBHOOK_SECRET` | Convex deployment and n8n environment, **not** the web app | Shared signing secret, at least 32 bytes (UTF-8). Shorter or unset: every automation request is refused |
| `LENDLOOP_E2E_USER_EMAIL`, `LENDLOOP_E2E_USER_PASSWORD`, `LENDLOOP_E2E_OWNER_EMAIL`, `LENDLOOP_E2E_OWNER_PASSWORD`, `LENDLOOP_E2E_ADMIN_EMAIL`, `LENDLOOP_E2E_ADMIN_PASSWORD` | the environment of `test:e2e:clerk` only (never passed to the app server) | Clerk development test users: an ordinary user (the borrower), a second ordinary user who owns listings, and an admin |
| `LENDLOOP_LIVE_N8N_URL` | the environment of `test:integration:live` | n8n address for the live check; default `http://127.0.0.1:5678`, loopback only |

## n8n process settings

The n8n process settings are set in the environment of the n8n process and are listed, with their purpose, in [n8n/README.md](../n8n/README.md#required-n8n-settings) and in `.env.example`:

| Name | Purpose |
| --- | --- |
| `N8N_ENCRYPTION_KEY` | Key n8n uses to encrypt what it stores. Required by the Docker Compose route. Private. |
| `N8N_BLOCK_ENV_ACCESS_IN_NODE` | `false`, so Code nodes can read the signing secret |
| `NODE_FUNCTION_ALLOW_BUILTIN` | `crypto` |
| `N8N_RUNNERS_TASK_TIMEOUT` | at least `300` |
| `GENERIC_TIMEZONE`, `TZ` | `UTC` |
| `WEBHOOK_URL` | public base address of this n8n |
| `N8N_LISTEN_ADDRESS`, `N8N_HOST` | `127.0.0.1`, so a local n8n listens on loopback only |
