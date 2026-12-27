---
paths:
  - "tests/**"
  - "convex/tests/**"
  - "**/*.test.ts"
---

# Test rules

- Deterministic: fixed clocks, synthetic users (one admin, two users), no real emails or credentials.
- Cover anonymous, owner, unrelated user and admin for each protected function, including forged owner/role arguments.
- Include negative and boundary cases: adjacent and overlapping dates, UTC day boundaries, bad signature, stale timestamp, duplicate write-back.
- Never weaken an assertion to make a failing implementation pass.
