# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Project setup: Next.js App Router TypeScript skeleton, pinned dependencies, test runner, CI and documentation. See [TASK-SETUP-setup](docs/features/TASK-SETUP-setup.md).
- Sign-in and identity: Clerk sign-in link and route, protected dashboard shell, Convex auth configuration, server-derived user mapping and admin allowlist. See [TASK-IDENTITY-identity](docs/features/TASK-IDENTITY-identity.md).
- Lending rules: borrow request state machine, UTC inclusive date and availability rules, stable error codes, runtime validators, and reserved tables and indexes for tools, borrow requests and the notification outbox. See [TASK-DOMAIN-domain](docs/features/TASK-DOMAIN-domain.md).
- Public page: LendLoop name and tagline, and a public list of tools that are available today, showing only name and category, with accessible loading, empty and error states. See [TASK-PUBLIC](docs/features/TASK-PUBLIC.md).
- Listings: signed-in users can add, edit and remove their own tool listings (removal keeps history and is refused while a request is pending or approved), browse active tools with current availability and a category filter, and see their own listings. The owner is always taken from the session, and another user's, missing and removed listings give the same refusal. See [TASK-TOOLS](docs/features/TASK-TOOLS.md).
- Notification events (foundation): a versioned event contract for borrow request transitions with recipient mapping and stable keys (see [automation-contract](docs/automation-contract.md)), an optional strict payload on the notification outbox, and a helper that records one pending event per transition in the same transaction as the state change, without any network call. Delivery and the borrow request mutations that use it come later. See [TASK-OUTBOX](docs/features/TASK-OUTBOX.md).
