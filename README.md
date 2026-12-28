# LendLoop

Neighbourhood tool-lending board: neighbours list tools they are willing to lend, request to borrow from each other, and receive automated notifications and reminders.

## Stack

Next.js App Router, TypeScript, Clerk, Convex and self-hosted n8n. See [docs/architecture.md](docs/architecture.md).

## Prerequisites

- Node 24
- npm

## Install

```bash
npm ci
```

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm run lint` | Lint with ESLint |
| `npm run typecheck` | Typecheck with `tsc` |
| `npm run test:unit` | Run the unit tests with Vitest (this also runs the identity tests) |
| `npm run test:convex` | Run only the Convex identity and authorization tests |
| `npm run build` | Production build |

Environment variable names are listed in `.env.example`. Local Convex and n8n setup is documented as those pieces are added.

## Documentation

- [Architecture](docs/architecture.md)
- [Feature notes](docs/features/README.md)
- [Changelog](CHANGELOG.md)
