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
 * Boundary and negative cases for the pure dispatch rules (REQ-030-AC5/AC6,
 * REQ-032-AC3/AC5). Expected values are written out here from the documented
 * policy, not read back from the implementation.
 */

const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

// An independent FNV-1a (32 bit) over the UTF-16 code units of the text.
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash ^ text.charCodeAt(index)) >>> 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

describe("REQ-032-AC3: every status from 100 to 599 has exactly the documented class", () => {
  it("2xx is sent, the listed statuses are retryable and the rest are permanent", () => {
    for (let status = 100; status <= 599; status += 1) {
      const expected = status >= 200 && status <= 299 ? "sent" : RETRYABLE.has(status) ? "retryable" : "permanent";
      expect(classifyStatus(status), `HTTP ${status}`).toBe(expected);
    }
  });

  it("the edges of the 2xx range are exact", () => {
    expect(classifyStatus(199)).toBe("permanent");
    expect(classifyStatus(200)).toBe("sent");
    expect(classifyStatus(299)).toBe("sent");
    expect(classifyStatus(300)).toBe("permanent");
  });

  it.each([Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -200, 0.5, 503.5])("%s is permanent, never retried", (status) => {
    expect(classifyStatus(status)).toBe("permanent");
  });

  it("names statuses 100 to 599 and nothing outside that range", () => {
    expect(statusFailureCode(99)).toBe(FAILURE_CODES.UNKNOWN);
    expect(statusFailureCode(100)).toBe("HTTP_100");
    expect(statusFailureCode(599)).toBe("HTTP_599");
    expect(statusFailureCode(600)).toBe(FAILURE_CODES.UNKNOWN);
    expect(statusFailureCode(-1)).toBe(FAILURE_CODES.UNKNOWN);
    expect(statusFailureCode(200.5)).toBe(FAILURE_CODES.UNKNOWN);
    expect(statusFailureCode(Number.POSITIVE_INFINITY)).toBe(FAILURE_CODES.UNKNOWN);
  });
});

describe("safe failure codes: nothing but a stable code is ever stored", () => {
  it.each([undefined, null, 5, true, {}, [], ["HTTP_503"]])("a non-string (%j) becomes the unknown code", (value) => {
    expect(safeFailureCode(value)).toBe(FAILURE_CODES.UNKNOWN);
  });

  it("accepts one character and exactly 64, and refuses 65", () => {
    expect(safeFailureCode("A")).toBe("A");
    expect(safeFailureCode(`A${"1".repeat(63)}`)).toHaveLength(64);
    expect(safeFailureCode(`A${"1".repeat(64)}`)).toBe(FAILURE_CODES.UNKNOWN);
  });

  it.each(["HTTP_503\n", " HTTP_503", "HTTP_503 ", "HTTP-503", "HTTP.503", "HÉTTP", "_HTTP", "http_503", "A\u0000"])(
    "refuses %j",
    (value) => {
      expect(safeFailureCode(value)).toBe(FAILURE_CODES.UNKNOWN);
    },
  );

  it("a stored code that is not one of ours has the class unknown", () => {
    for (const code of ["HTTP_1000", "HTTP_99", "http_503", "WORKFLOW_ERROR", FAILURE_CODES.UNKNOWN]) {
      expect(failureClassForCode(code), code).toBe("unknown");
    }
  });
});

describe("REQ-030-AC5: the jitter is derived from the event id and stays within plus or minus 10 percent", () => {
  it("matches an independent FNV-1a of the event id and attempt", () => {
    for (const eventId of ["evt_a", "evt_borrow_request_created_req1", "evt_é", "x"]) {
      for (const attempt of [1, 2, 3, 4]) {
        const expected = 1 + ((fnv1a(`${eventId}#${attempt}`) / 0x100000000) * 2 - 1) * 0.1;
        expect(jitterFactor(eventId, attempt), `${eventId}#${attempt}`).toBe(expected);
      }
    }
  });

  it("keeps every wait within 10 percent of its step for 300 event ids", () => {
    for (let index = 0; index < 300; index += 1) {
      const eventId = `evt_borrow_request_approved_req${index}`;
      for (const [step, base] of BACKOFF_BASE_MS.entries()) {
        const wait = backoffMs(step + 1, eventId);
        expect(wait, `${eventId} step ${step + 1}`).toBeGreaterThanOrEqual(Math.round(base * 0.9));
        expect(wait, `${eventId} step ${step + 1}`).toBeLessThanOrEqual(Math.round(base * 1.1));
      }
    }
  });

  it("a later step never waits less than an earlier one, for any event id", () => {
    // The steps are at least 4 times apart and the jitter is at most 22 percent wide.
    for (let index = 0; index < 300; index += 1) {
      const eventId = `evt_borrow_request_declined_req${index}`;
      const waits = [1, 2, 3, 4].map((attempt) => backoffMs(attempt, eventId));
      for (let step = 1; step < waits.length; step += 1) expect(waits[step]).toBeGreaterThan(waits[step - 1]);
    }
  });

  it("changing the event id changes the jitter, and so does changing the attempt", () => {
    expect(jitterFactor("evt_a", 1)).not.toBe(jitterFactor("evt_b", 1));
    const factors = new Set([1, 2, 3, 4].map((attempt) => jitterFactor("evt_a", attempt)));
    expect(factors.size).toBeGreaterThan(1);
  });

  it.each([0, -3, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "an attempt number of %s falls back to the first step",
    (attempt) => {
      const wait = backoffMs(attempt, "evt_odd");
      expect(wait).toBeGreaterThanOrEqual(Math.round(30_000 * 0.9));
      expect(wait).toBeLessThanOrEqual(Math.round(30_000 * 1.1));
    },
  );

  it("a fractional attempt number uses the step it truncates to", () => {
    const wait = backoffMs(2.9, "evt_odd");
    expect(wait).toBeGreaterThanOrEqual(Math.round(120_000 * 0.9));
    expect(wait).toBeLessThanOrEqual(Math.round(120_000 * 1.1));
  });
});

describe("REQ-030-AC5: Retry-After parsing", () => {
  it("is exact at the 60 minute cap", () => {
    expect(parseRetryAfterMs("3599", NOW)).toBe(3_599_000);
    expect(parseRetryAfterMs("3600", NOW)).toBe(3_600_000);
    expect(parseRetryAfterMs("3601", NOW)).toBe(3_600_000);
    expect(parseRetryAfterMs("999999999", NOW)).toBe(3_600_000);
  });

  it("reads an HTTP date exactly: now is zero, one second ahead is 1000, the cap holds", () => {
    expect(parseRetryAfterMs("Mon, 28 Dec 2026 12:00:00 GMT", NOW)).toBe(0);
    expect(parseRetryAfterMs("Mon, 28 Dec 2026 12:00:01 GMT", NOW)).toBe(1_000);
    expect(parseRetryAfterMs("Mon, 28 Dec 2026 12:59:59 GMT", NOW)).toBe(3_599_000);
    expect(parseRetryAfterMs("Mon, 28 Dec 2026 13:00:00 GMT", NOW)).toBe(3_600_000);
    expect(parseRetryAfterMs("Mon, 28 Dec 2026 13:00:01 GMT", NOW)).toBe(3_600_000);
  });

  it.each([
    "+5",
    "5s",
    "0x10",
    "٣",
    " ",
    "5 5",
    "Monday, 28-Dec-26 12:05:00 GMT",
    "Mon Dec 28 12:05:00 2026",
    "2026-12-28T12:05:00Z",
    "Mon, 28 Dec 2026 12:05:00",
    "Infinity",
    "NaN",
  ])("rejects %j", (value) => {
    expect(parseRetryAfterMs(value, NOW)).toBeNull();
  });

  it("is honoured on 429 and 503 only, and an invalid value is ignored there too", () => {
    for (const status of [200, 202, 301, 400, 404, 408, 425, 500, 501, 502, 504]) {
      expect(retryAfterFor(status, "90", NOW), `HTTP ${status}`).toBeNull();
    }
    for (const status of [429, 503]) {
      expect(retryAfterFor(status, "90", NOW)).toBe(90_000);
      expect(retryAfterFor(status, "soon", NOW)).toBeNull();
      expect(retryAfterFor(status, null, NOW)).toBeNull();
      expect(retryAfterFor(status, undefined, NOW)).toBeNull();
    }
  });
});

describe("REQ-030-AC5/AC6: the plan after a failed attempt, at its boundaries", () => {
  const base = { eventId: "evt_plan", now: NOW, retryable: true, code: "HTTP_503" } as const;

  it("a retryable failure on attempts 1 to 4 waits that attempt's backoff and keeps the code", () => {
    for (const attempt of [1, 2, 3, 4]) {
      expect(planAfterFailure({ ...base, attemptCount: attempt })).toEqual({
        status: "pending",
        nextAttemptAt: NOW + backoffMs(attempt, "evt_plan"),
        lastErrorCode: "HTTP_503",
      });
    }
  });

  it("attempt 5 and beyond exhaust, whatever Retry-After says", () => {
    for (const attempt of [5, 6, 50]) {
      expect(planAfterFailure({ ...base, attemptCount: attempt, retryAfterMs: 60_000 })).toEqual({
        status: "exhausted",
        lastErrorCode: "HTTP_503",
      });
    }
  });

  it("a permanent failure exhausts on every attempt number, including the first", () => {
    for (const attempt of [0, 1, 2, 3, 4, 5]) {
      expect(planAfterFailure({ ...base, retryable: false, code: "HTTP_400", attemptCount: attempt })).toEqual({
        status: "exhausted",
        lastErrorCode: "HTTP_400",
      });
    }
  });

  it("Retry-After is exact at the cap, one over is capped, and a value below the backoff is ignored", () => {
    const plain = backoffMs(1, "evt_plan");
    const at = (retryAfterMs: number) => planAfterFailure({ ...base, attemptCount: 1, retryAfterMs });
    expect(at(3_600_000)).toMatchObject({ status: "pending", nextAttemptAt: NOW + 3_600_000 });
    expect(at(3_600_001)).toMatchObject({ status: "pending", nextAttemptAt: NOW + 3_600_000 });
    expect(at(plain)).toMatchObject({ nextAttemptAt: NOW + plain });
    expect(at(plain + 1)).toMatchObject({ nextAttemptAt: NOW + plain + 1 });
    expect(at(plain - 1)).toMatchObject({ nextAttemptAt: NOW + plain });
    expect(at(0)).toMatchObject({ nextAttemptAt: NOW + plain });
  });

  it.each([-1, -3_600_000, Number.NaN, Number.NEGATIVE_INFINITY, null, undefined])(
    "a Retry-After of %s is ignored",
    (retryAfterMs) => {
      expect(planAfterFailure({ ...base, attemptCount: 2, retryAfterMs: retryAfterMs as number | null })).toEqual({
        status: "pending",
        nextAttemptAt: NOW + backoffMs(2, "evt_plan"),
        lastErrorCode: "HTTP_503",
      });
    },
  );

  it("an infinite Retry-After is capped, not taken as is", () => {
    const plan = planAfterFailure({ ...base, attemptCount: 1, retryAfterMs: Number.POSITIVE_INFINITY });
    expect(plan.status === "pending" ? plan.nextAttemptAt - NOW : null).toBe(backoffMs(1, "evt_plan"));
  });

  it("an unsafe code is stored as the unknown code in every branch", () => {
    for (const retryable of [true, false]) {
      for (const attemptCount of [1, 5]) {
        const plan = planAfterFailure({ ...base, retryable, attemptCount, code: "boom: token=abc" });
        expect(plan.lastErrorCode).toBe(FAILURE_CODES.UNKNOWN);
      }
    }
  });

  it("the whole schedule never exceeds the five attempt limit", () => {
    expect(DISPATCH.MAX_ATTEMPTS).toBe(5);
    expect(BACKOFF_BASE_MS).toHaveLength(DISPATCH.MAX_ATTEMPTS - 1);
  });
});

describe("the webhook address: more ways to be not configured", () => {
  it.each([
    "https://n8n.example/webhook/lendloop/v1/events/extra",
    "https://n8n.example/webhook/lendloop/v1/Events",
    "https://n8n.example/webhook",
    "https://n8n.example/webhook/lendloop/v1/events?x=1",
    "https://n8n.example/webhook/lendloop/v1/events#x",
    "https://user@n8n.example",
    "https://:pw@n8n.example",
    "https://n8n.example:99999",
    "//n8n.example",
    "n8n.example",
    "data:text/plain,x",
    "wss://n8n.example",
  ])("treats %j as not configured", (raw) => {
    expect(resolveWebhookUrl(raw)).toBeNull();
  });

  it.each([5, true, {}, []])("treats a value of another type (%j) as not configured", (raw) => {
    expect(resolveWebhookUrl(raw as unknown as string)).toBeNull();
  });

  it("normalises the host case and keeps a port", () => {
    expect(resolveWebhookUrl("HTTPS://N8N.EXAMPLE")).toBe("https://n8n.example/webhook/lendloop/v1/events");
    expect(resolveWebhookUrl("http://127.0.0.1:5678/")).toBe("http://127.0.0.1:5678/webhook/lendloop/v1/events");
  });
});
