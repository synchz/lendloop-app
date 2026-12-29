# Setup

The full local routes. The [README quick start](../README.md#quick-start) is the short version. Environment variable names are in [Environment](environment.md); check commands and recorded results are in [Verification](verification.md).

## Prerequisites

| Need | Version | For |
| --- | --- | --- |
| Node | Node 24 (`engines`: `>=24`) | everything |
| npm | 11 | everything |
| Google Chrome | installed on the machine | `test:e2e`, `test:a11y`, `test:e2e:clerk` (the tests use the installed Chrome, not a downloaded browser) |
| n8n | 2.50.20 (the version the workflows were run on) | the workflows; `npx n8n` or the Docker route |
| A Clerk **development** instance | free tier | real sign-in only |
| Docker with Compose v2 | any current | only the Docker Compose route below |

No paid service is needed. The Clerk, Convex and n8n free or self-hosted tiers are enough; see [production-note.md](production-note.md) for what changes at production scale.

## Route A: no Docker (the route that has been run)

All commands from the repository root.

1. **Install.** `npm ci`
2. **Environment file.** `cp .env.example .env.local` and fill in only the names whose "Where it is set" column says web app. Leave the Convex deployment, n8n and browser-test names empty in `.env.local`: the signing secret and the n8n encryption key must not go into the web app's env file. `.env.local` is ignored by git; never commit values. The names are listed in [Environment variable names](environment.md#environment-variable-names).
3. **Local Convex.** Run `npx convex dev`. When it asks, choose the local deployment that needs no account. It prints the deployment URL (put it in `NEXT_PUBLIC_CONVEX_URL` in `.env.local`) and the HTTP actions address. Keep the HTTP actions address for `LENDLOOP_CONVEX_SITE_URL`, which is set in the environment of the n8n process (step 6) and in the environment of the live check command (`npm run test:integration:live`), **not** in `.env.local`. Keep `npx convex dev` running; it pushes `convex/` as you edit.
4. **Backend settings in the Convex deployment** (not in `.env.local`). Use `npx convex env set <NAME> <value>` for `LENDLOOP_WEBHOOK_SECRET` (random, at least 32 bytes), `N8N_WEBHOOK_URL` (`http://127.0.0.1:5678` for a local n8n), `LENDLOOP_ADMIN_CLERK_IDS` (your Clerk user ID, once you have one) and `CLERK_JWT_ISSUER_DOMAIN`.
   **Warning:** a value typed on the command line can stay in your shell history and be visible in the process list while the command runs. For the signing secret, avoid typing it inline: read it from a prompt or a file into a shell variable that is not exported and not echoed, then pass the variable, for example `read -rs LENDLOOP_SECRET` followed by `npx convex env set LENDLOOP_WEBHOOK_SECRET "$LENDLOOP_SECRET"`. The variable expands in your shell, so the value is still passed as an argument and can show in the process list for a moment; it stays out of the history. Check `npx convex env set --help` for an option that reads from a file or from standard input before relying on one. The Convex dashboard (Settings, Environment Variables) is another way that never puts the value on a command line.
5. **Clerk development instance.** Create an application in the Clerk dashboard (free), enable email sign-in, create a JWT template named `convex` as Clerk's Convex guide describes, and copy the publishable key and secret key into `.env.local`. Put the template's issuer domain in `CLERK_JWT_ISSUER_DOMAIN` in the Convex deployment (step 4); only the Convex deployment reads it (`convex/auth.config.ts`). A copy in `.env.local` is optional. Without Clerk keys the app still runs, but every protected route sends the visitor to a sign-in page that says sign-in is not available.
6. **Local n8n.** Start n8n with the settings in [n8n/README.md](../n8n/README.md#required-n8n-settings) in its environment (at least `LENDLOOP_WEBHOOK_SECRET` with the same value as Convex, `LENDLOOP_CONVEX_SITE_URL`, `N8N_ENCRYPTION_KEY` (a random value you keep; n8n uses it to encrypt what it stores), `N8N_LISTEN_ADDRESS=127.0.0.1`, `N8N_HOST=127.0.0.1`, `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`, `NODE_FUNCTION_ALLOW_BUILTIN=crypto`, `N8N_RUNNERS_TASK_TIMEOUT=300`, `GENERIC_TIMEZONE=UTC`, `TZ=UTC`), for example `npx n8n@2.50.20`. Listening on loopback only matters: otherwise the editor and its first-run setup page are reachable from the local network, and anyone who reaches them can create the owner account and add Code nodes, which can read the whole environment (including the signing secret). **Create the n8n owner account right after the first start.** Import the three workflows, the error handler first:
   ```bash
   npx n8n@2.50.20 import:workflow --input=n8n/workflows/error-handler.json
   npx n8n@2.50.20 import:workflow --input=n8n/workflows/request-notification.json
   npx n8n@2.50.20 import:workflow --input=n8n/workflows/daily-overdue.json
   ```
   Then open the editor (`http://127.0.0.1:5678`), check each of the two main workflows names **LendLoop error handler** under Settings, then activate all three. Details, recovery and the rebinding steps are in [n8n/README.md](../n8n/README.md).
7. **Run the app.** `npm run dev`, then open `http://localhost:3000`.

Sign-in note: the real Clerk sign-in journeys (`npm run test:e2e:clerk`) run against a Clerk development instance with three synthetic test users. They were extended to cover listings, a two-user request, approval, decline and return, the admin page, sign-out, the keyboard and axe on the signed-in pages; they passed 21 of 21 on `bc01eb2` (see the [recorded results](verification.md#recorded-results)); later commits include code changes, among them the Clerk journey extensions in `c0dbcec` and the design changes in `cf89f3e`. The script refuses live Clerk keys (it names the setting, never the value). On a new device Clerk asks for an email verification code after the password; for test addresses of a development instance (`+clerk_test`) the journeys type Clerk's documented fixed test code. The signed-out pages, the redirects of protected routes and the accessibility checks of the signed-out pages have been run (see [Tests and checks](verification.md#tests-and-checks)).

## Route B: Docker Compose for reviewers (verified on Linux Docker)

**Verified on a Linux Docker host (Docker 29.9.2, Docker Compose v5.6.1) on `14f359a`.** See the [recorded results](verification.md#recorded-results). It is provided for a reviewer who has Docker, and any failure on another host is a documentation defect to report.

What it covers: `docker-compose.yml` runs **n8n 2.50.20** with the required settings and the workflow folder mounted read-only. An optional `web` profile builds the Next.js app from the `Dockerfile`. **Convex is not in the Compose file**: run it on the host as in Route A step 3 (`npx convex dev`), because the Convex backend image is not pinned here and was not tried.

The containers use `network_mode: host` (Linux hosts). That is on purpose: n8n only accepts a plain `http` Convex address on a loopback host, and the Convex address from a container's own network would not be loopback. On macOS and Windows host networking does not work the same way; use Route A for n8n there.

```bash
# 1. Convex on the host (Route A steps 3 and 4), keep it running.
npx convex dev

# 2. Names only in this file. Put the values in your shell or an untracked .env file
#    next to docker-compose.yml: LENDLOOP_WEBHOOK_SECRET, LENDLOOP_CONVEX_SITE_URL,
#    N8N_ENCRYPTION_KEY.
docker compose config --quiet  # checks the file; it fails if a required name is unset
# Do not run plain `docker compose config`: it prints the resolved values,
# including the signing secret and the encryption key.

# 3. n8n
docker compose up -d n8n
# On first boot n8n runs its database migrations. Wait until
# http://127.0.0.1:5678/healthz/readiness returns 200 before the imports below.
# Open http://127.0.0.1:5678 and create the owner account now, before the imports.
docker compose exec n8n n8n import:workflow --input=/workflows/error-handler.json
docker compose exec n8n n8n import:workflow --input=/workflows/request-notification.json
docker compose exec n8n n8n import:workflow --input=/workflows/daily-overdue.json
docker compose restart n8n
# Then in the editor: check the error workflow link of the two main workflows, activate all three.

# 4. Optional: the web app in a container (needs the Clerk and Convex names in docs/environment.md as build arguments)
docker compose --profile web up --build web
```

Stop with `docker compose down` (workflow data stays in the `n8n_data` volume; `docker compose down -v` deletes it).
