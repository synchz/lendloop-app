---
paths:
  - "n8n/**"
  - "convex/http.ts"
  - "convex/lib/signatures.ts"
---

# n8n and integration rules

- Both directions signed: `X-LendLoop-Timestamp`, `X-LendLoop-Event-Id`, `X-LendLoop-Signature: v1=<hex HMAC-SHA256>` over `v1\n<ts>\n<event id>\n<METHOD>\n<path>\n<canonical JSON>`.
- Verify signature (constant time), ±5 minute window, event ID and schema before any side effect.
- Idempotency is enforced in Convex; retries reuse the same key. Retry only network errors, timeouts, 429 and retryable 5xx.
- Failures go to the error workflow or a durable failure record; nothing fails silently.
- Exports hold credential references only: no secret values, populated Authorization headers or real addresses.
