import { describe, expect, it } from "vitest";

import {
  BACKOFF_BASE_MS,
  DISPATCH,
  FAILURE_CODES,
  backoffMs,
  classifyStatus,
  failureClassForCode,
  jitterFactor,
  parseRetryAfterMs,
  planAfterFailure,
  resolveWebhookUrl,
  retryAfterFor,
  safeFailureCode,
  statusFailureCode,
} from "../../convex/domain/dispatch";

/*
 * Pure dispatch rules (REQ-030-AC5/AC6, REQ-032-AC3/AC5): the retry
 * classification table, the backoff schedule and its deterministic jitter, the
 * Retry-After cap, the exhaustion plan and the webhook address rule. No clock and
 * no randomness: every time is supplied by the test.
 */

const NOW = Date.parse("2026-12-28T12:00:00.000Z");

describe("the fixed limits", () => {
  it("match the settled policy", () => {
    expect(DISPATCH.BATCH_MAX).toBe(10);
    expect(DISPATCH.LEASE_MS).toBe(120_000);
    expect(DISPATCH.MAX_ATTEMPTS).toBe(5);
    expect(DISPATCH.REQUEST_TIMEOUT_MS).toBe(10_000);
    expect(DISPATCH.RETRY_AFTER_CAP_MS).toBe(60 * 60 * 1000);
    expect(DISPATCH.SWEEP_SECONDS).toBe(60);
    expect(BACKOFF_BASE_MS).toEqual([30_000, 120_000, 600_000, 1_800_000]);
  });

  it("ten sequential requests fit inside one lease", () => {
    expect(DISPATCH.BATCH_MAX * DISPATCH.REQUEST_TIMEOUT_MS).toBeLessThan(DISPATCH.LEASE_MS);
  });
});

describe("REQ-032-AC3: retry classification of an HTTP status", () => {
  it.each([200, 201, 202, 204, 299])("%i is delivered", (status) => {
    expect(classifyStatus(status)).toBe("sent");
  });

  it.each([408, 425, 429, 500, 502, 503, 504])("%i is retryable", (status) => {
    expect(classifyStatus(status)).toBe("retryable");
  });

  it.each([100, 199, 300, 301, 302, 304, 400, 401, 403, 404, 405, 409, 410, 413, 415, 418, 422, 451, 501, 505, 507, 599])(
    "%i is permanent",
    (status) => {
      expect(classifyStatus(status)).toBe("permanent");
    },
  );

  it.each([0, -1, 200.5, Number.NaN, 1000])("a status of %s is permanent, never retried", (status) => {
    expect(classifyStatus(status)).toBe("permanent");
  });

  it("names a status with a safe code and anything else with the unknown code", () => {
    expect(statusFailureCode(503)).toBe("HTTP_503");
    expect(statusFailureCode(404)).toBe("HTTP_404");
    expect(statusFailureCode(42)).toBe(FAILURE_CODES.UNKNOWN);
    expect(statusFailureCode(Number.NaN)).toBe(FAILURE_CODES.UNKNOWN);
  });

  it("derives the failure class from the stored code", () => {
    expect(failureClassForCode("HTTP_503")).toBe("transient");
    expect(failureClassForCode("HTTP_429")).toBe("transient");
    expect(failureClassForCode(FAILURE_CODES.TIMEOUT)).toBe("transient");
    expect(failureClassForCode(FAILURE_CODES.NETWORK)).toBe("transient");
    expect(failureClassForCode(FAILURE_CODES.LEASE_EXPIRED)).toBe("transient");
    expect(failureClassForCode("HTTP_400")).toBe("permanent");
    expect(failureClassForCode("HTTP_501")).toBe("permanent");
    expect(failureClassForCode(FAILURE_CODES.PAYLOAD_INVALID)).toBe("permanent");
    expect(failureClassForCode(FAILURE_CODES.SIGNING_FAILED)).toBe("permanent");
    expect(failureClassForCode("SOMETHING_ELSE")).toBe("unknown");
  });
});

describe("safe failure codes", () => {
  it("keeps a stable upper case code", () => {
    expect(safeFailureCode("HTTP_503")).toBe("HTTP_503");
    expect(safeFailureCode(`E${"X".repeat(63)}`)).toBe(`E${"X".repeat(63)}`);
  });

  it.each(["", "lower", "HAS SPACE", "WITH-DASH", "1START", `E${"X".repeat(64)}`, "Error: boom at line 3\n  at x"])(
    "replaces %j with the unknown code",
    (value) => {
      expect(safeFailureCode(value)).toBe(FAILURE_CODES.UNKNOWN);
    },
  );

  it("every code the dispatcher itself uses is a safe code", () => {
    for (const code of Object.values(FAILURE_CODES)) expect(safeFailureCode(code)).toBe(code);
  });
});

describe("REQ-030-AC5: the backoff schedule", () => {
  it("is 30 s, 2 min, 10 min and 30 min before jitter, then stays at the last step", () => {
    for (const [index, base] of BACKOFF_BASE_MS.entries()) {
      const wait = backoffMs(index + 1, "evt_borrow_request_created_abc");
      expect(wait).toBeGreaterThanOrEqual(Math.floor(base * 0.9));
      expect(wait).toBeLessThanOrEqual(Math.ceil(base * 1.1));
    }
    const beyond = backoffMs(9, "evt_borrow_request_created_abc");
    expect(beyond).toBeGreaterThanOrEqual(Math.floor(1_800_000 * 0.9));
    expect(beyond).toBeLessThanOrEqual(Math.ceil(1_800_000 * 1.1));
  });

  it("is deterministic: the same event and attempt always give the same wait", () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect(backoffMs(attempt, "evt_x")).toBe(backoffMs(attempt, "evt_x"));
      expect(jitterFactor("evt_x", attempt)).toBe(jitterFactor("evt_x", attempt));
    }
  });

  it("derives the jitter from the event id, inside plus or minus 10 percent", () => {
    const factors = Array.from({ length: 200 }, (_, index) => jitterFactor(`evt_borrow_request_created_${index}`, 1));
    for (const factor of factors) {
      expect(factor).toBeGreaterThanOrEqual(0.9);
      expect(factor).toBeLessThan(1.1);
    }
    // Different events spread out rather than all retrying at the same instant.
    expect(new Set(factors).size).toBeGreaterThan(100);
  });

  it("does not use a random source", () => {
    const original = Math.random;
    Math.random = () => {
      throw new Error("Math.random must not be used");
    };
    try {
      expect(() => backoffMs(2, "evt_y")).not.toThrow();
    } finally {
      Math.random = original;
    }
  });
});

describe("REQ-030-AC5: Retry-After", () => {
  it("reads whole seconds", () => {
    expect(parseRetryAfterMs("120", NOW)).toBe(120_000);
    expect(parseRetryAfterMs(" 7 ", NOW)).toBe(7_000);
    expect(parseRetryAfterMs("0", NOW)).toBe(0);
  });

  it("reads an HTTP date relative to the supplied clock", () => {
    expect(parseRetryAfterMs("Mon, 28 Dec 2026 12:05:00 GMT", NOW)).toBe(300_000);
    expect(parseRetryAfterMs("Mon, 28 Dec 2026 11:00:00 GMT", NOW)).toBe(0);
  });

  it("caps at 60 minutes", () => {
    expect(parseRetryAfterMs("3600", NOW)).toBe(3_600_000);
    expect(parseRetryAfterMs("3601", NOW)).toBe(3_600_000);
    expect(parseRetryAfterMs("999999999", NOW)).toBe(3_600_000);
    expect(parseRetryAfterMs("Tue, 29 Dec 2026 12:00:00 GMT", NOW)).toBe(3_600_000);
  });

  it.each([null, undefined, "", "abc", "-5", "1.5", "1e3", "12 seconds", "9999999999", "Mon, 28 Dec 2026 12:00:00 PST", "tomorrow"])(
    "ignores %j",
    (value) => {
      expect(parseRetryAfterMs(value, NOW)).toBeNull();
    },
  );

  it("is honoured only on 429 and 503", () => {
    expect(retryAfterFor(429, "90", NOW)).toBe(90_000);
    expect(retryAfterFor(503, "90", NOW)).toBe(90_000);
    for (const status of [408, 425, 500, 502, 504, 400]) expect(retryAfterFor(status, "90", NOW)).toBeNull();
  });
});

describe("REQ-030-AC5/AC6: the plan after a failed attempt", () => {
  const retryable = { eventId: "evt_z", now: NOW, retryable: true, code: "HTTP_503" } as const;

  it("returns to pending with a delayed next attempt and clears nothing it should keep", () => {
    const plan = planAfterFailure({ ...retryable, attemptCount: 1 });
    expect(plan).toEqual({ status: "pending", nextAttemptAt: NOW + backoffMs(1, "evt_z"), lastErrorCode: "HTTP_503" });
  });

  it("walks the whole schedule and is exhausted after the fifth failed attempt", () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const plan = planAfterFailure({ ...retryable, attemptCount: attempt });
      expect(plan.status, `attempt ${attempt}`).toBe("pending");
      if (plan.status === "pending") expect(plan.nextAttemptAt).toBe(NOW + backoffMs(attempt, "evt_z"));
    }
    expect(planAfterFailure({ ...retryable, attemptCount: 5 })).toEqual({ status: "exhausted", lastErrorCode: "HTTP_503" });
    expect(planAfterFailure({ ...retryable, attemptCount: 6 })).toEqual({ status: "exhausted", lastErrorCode: "HTTP_503" });
  });

  it("a permanent failure is exhausted at once, whatever the attempt count", () => {
    expect(planAfterFailure({ eventId: "evt_z", now: NOW, attemptCount: 1, retryable: false, code: "HTTP_400" })).toEqual({
      status: "exhausted",
      lastErrorCode: "HTTP_400",
    });
  });

  it("waits at least as long as Retry-After, capped at 60 minutes", () => {
    const plain = planAfterFailure({ ...retryable, attemptCount: 1 });
    const honoured = planAfterFailure({ ...retryable, attemptCount: 1, retryAfterMs: 300_000 });
    const capped = planAfterFailure({ ...retryable, attemptCount: 1, retryAfterMs: 99_999_999 });
    const small = planAfterFailure({ ...retryable, attemptCount: 1, retryAfterMs: 1_000 });
    expect(plain.status === "pending" && honoured.status === "pending" && capped.status === "pending").toBe(true);
    if (honoured.status === "pending") expect(honoured.nextAttemptAt).toBe(NOW + 300_000);
    if (capped.status === "pending") expect(capped.nextAttemptAt).toBe(NOW + 3_600_000);
    // A short Retry-After never shortens the backoff.
    if (small.status === "pending" && plain.status === "pending") expect(small.nextAttemptAt).toBe(plain.nextAttemptAt);
  });

  it("stores only a safe code, never free text", () => {
    const plan = planAfterFailure({ ...retryable, attemptCount: 1, code: "connect ECONNREFUSED 10.0.0.1:5678" });
    expect(plan.lastErrorCode).toBe(FAILURE_CODES.UNKNOWN);
  });
});

describe("the webhook address", () => {
  it.each([
    ["https://n8n.example", "https://n8n.example/webhook/lendloop/v1/events"],
    ["https://n8n.example/", "https://n8n.example/webhook/lendloop/v1/events"],
    ["http://localhost:5678", "http://localhost:5678/webhook/lendloop/v1/events"],
    ["  https://n8n.example  ", "https://n8n.example/webhook/lendloop/v1/events"],
    ["https://n8n.example/webhook/lendloop/v1/events", "https://n8n.example/webhook/lendloop/v1/events"],
    ["https://n8n.example/webhook/lendloop/v1/events/", "https://n8n.example/webhook/lendloop/v1/events"],
  ])("accepts %s", (raw, expected) => {
    expect(resolveWebhookUrl(raw)).toBe(expected);
  });

  it.each([
    undefined,
    null,
    "",
    "   ",
    "not a url",
    "ftp://n8n.example",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:pass@n8n.example",
    "https://n8n.example/other/path",
    "https://n8n.example/?token=1",
    "https://n8n.example/#frag",
  ])("treats %j as not configured", (raw) => {
    expect(resolveWebhookUrl(raw)).toBeNull();
  });
});

// Decision 0014: https everywhere, and http only for the local machine.
describe("the webhook address: http is for loopback only", () => {
  it.each([
    ["http://localhost", "http://localhost/webhook/lendloop/v1/events"],
    ["http://localhost:5678", "http://localhost:5678/webhook/lendloop/v1/events"],
    ["http://LOCALHOST:5678/", "http://localhost:5678/webhook/lendloop/v1/events"],
    ["http://127.0.0.1:5678", "http://127.0.0.1:5678/webhook/lendloop/v1/events"],
    ["http://127.1.2.3:5678", "http://127.1.2.3:5678/webhook/lendloop/v1/events"],
    ["http://127.255.255.255", "http://127.255.255.255/webhook/lendloop/v1/events"],
    ["http://[::1]:5678", "http://[::1]:5678/webhook/lendloop/v1/events"],
    ["http://[::1]", "http://[::1]/webhook/lendloop/v1/events"],
    ["https://localhost:5678", "https://localhost:5678/webhook/lendloop/v1/events"],
    ["https://n8n.example", "https://n8n.example/webhook/lendloop/v1/events"],
    ["https://10.0.0.5:5678", "https://10.0.0.5:5678/webhook/lendloop/v1/events"],
  ])("accepts %s", (raw, expected) => {
    expect(resolveWebhookUrl(raw)).toBe(expected);
  });

  it.each([
    "http://n8n.example",
    "http://n8n.example:5678/webhook/lendloop/v1/events",
    "http://10.0.0.5",
    "http://10.0.0.5:5678",
    "http://192.168.1.10:5678",
    "http://172.16.0.1",
    "http://0.0.0.0:5678",
    "http://126.255.255.255",
    "http://128.0.0.1",
    "http://127.0.0.1.example",
    "http://127.0.0.1.n8n.example:5678",
    "http://localhost.example",
    "http://notlocalhost",
    "http://n8n.localhost.example",
    "http://[::2]",
    "http://[2001:db8::1]:5678",
    "http://[::ffff:10.0.0.5]",
    "http://127.0.0.1@n8n.example",
    "http://localhost@n8n.example",
    "HTTP://N8N.EXAMPLE",
  ])("treats %s as not configured", (raw) => {
    expect(resolveWebhookUrl(raw)).toBeNull();
  });
});
