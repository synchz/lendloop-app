---
paths:
  - "convex/**"
---

# Convex rules

- Identity only from `ctx.auth.getUserIdentity()`, mapped to the `users` row. Admins come from the `LENDLOOP_ADMIN_CLERK_IDS` env allowlist.
- Every public function has `args` validators and states its policy: who may call it, on which records.
- State machine: `pending → approved → returned`, `pending → declined`; nothing leaves `declined` or `returned`. Approval rechecks overlapping approved ranges in the same mutation.
- Write the outbox event in the same mutation as the state change; never call n8n from a mutation.
- Privileged paths use internal functions. Errors are stable codes without secrets or stack traces.
- The public query returns only `name` and `category`.
