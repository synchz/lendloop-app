import { ConvexError, type Value } from "convex/values";
import { describe, expect, it } from "vitest";

import { ERROR_CODES, errorData, fail, ok } from "../../convex/domain/errors";
import { throwDomainError, unwrap } from "../../convex/lib/validators";

/*
 * Stable error codes (REQ-023-AC4): a code only, never a message, stack trace,
 * secret or personal data.
 */

const REQUIRED = [
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "USER_NOT_FOUND",
  "INVALID_STATE_TRANSITION",
  "TOOL_REMOVED",
  "TOOL_NOT_FOUND",
  "REQUEST_NOT_FOUND",
  "LISTING_LOCKED_BY_REQUESTS",
  "LISTING_HAS_OPEN_REQUESTS",
  "SELF_BORROW_FORBIDDEN",
  "DATE_OVERLAP",
  "OVERDUE_LOAN_BLOCKING",
  "INVALID_DATE",
  "INVALID_DATE_RANGE",
  "REQUEST_WINDOW_EXPIRED",
  "INVALID_CATEGORY",
  "INVALID_CONDITION",
  "INVALID_TOOL_NAME",
  "INVALID_TOOL_DESCRIPTION",
  "VALIDATION_ERROR",
  // Pending-request limits (Decision 0012).
  "DUPLICATE_PENDING_REQUEST",
  "PENDING_REQUEST_LIMIT_REACHED",
  // Automation contract v1.
  "INVALID_SIGNATURE",
  "STALE_TIMESTAMP",
  "INVALID_PAYLOAD",
  "INVALID_HEADERS",
  "UNSUPPORTED_VERSION",
  "UNSUPPORTED_MEDIA_TYPE",
  "PAYLOAD_TOO_LARGE",
  "EVENT_ID_MISMATCH",
  "EVENT_NOT_FOUND",
  "IDEMPOTENCY_KEY_REUSED",
  "CALLBACK_STATE_CONFLICT",
  "AUTOMATION_NOT_CONFIGURED",
  "INTERNAL_ERROR",
];

describe("ERROR_CODES", () => {
  it("contains exactly the frozen set", () => {
    expect(Object.keys(ERROR_CODES).sort()).toEqual([...REQUIRED].sort());
  });

  it("keeps the identity codes unchanged", () => {
    expect(ERROR_CODES.UNAUTHENTICATED).toBe("UNAUTHENTICATED");
    expect(ERROR_CODES.FORBIDDEN).toBe("FORBIDDEN");
    expect(ERROR_CODES.USER_NOT_FOUND).toBe("USER_NOT_FOUND");
  });

  it("maps every key to the same ASCII upper-case code of at most 64 characters", () => {
    for (const [key, value] of Object.entries(ERROR_CODES)) {
      expect(value).toBe(key);
      expect(value.length).toBeLessThanOrEqual(64);
      expect(value).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
  });

  it("has no duplicate values", () => {
    const values = Object.values(ERROR_CODES);
    expect(new Set(values).size).toBe(values.length);
  });
});

describe("errorData and results", () => {
  it("carries only the code", () => {
    expect(errorData("DATE_OVERLAP")).toEqual({ code: "DATE_OVERLAP" });
    expect(Object.keys(errorData("DATE_OVERLAP"))).toEqual(["code"]);
  });

  it("builds success and failure results", () => {
    expect(ok(5)).toEqual({ ok: true, value: 5 });
    expect(fail("TOOL_REMOVED")).toEqual({ ok: false, code: "TOOL_REMOVED" });
    expect(Object.keys(fail("TOOL_REMOVED")).sort()).toEqual(["code", "ok"]);
  });
});

describe("throwDomainError and unwrap", () => {
  it("throws a ConvexError whose data is only the code", () => {
    let thrown: unknown;
    try {
      throwDomainError("INVALID_STATE_TRANSITION");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConvexError);
    const data = (thrown as ConvexError<Value>).data;
    expect(data).toEqual({ code: "INVALID_STATE_TRANSITION" });
    expect(JSON.stringify(data)).toBe('{"code":"INVALID_STATE_TRANSITION"}');
  });

  it("unwrap returns the value of a success", () => {
    expect(unwrap(ok("x"))).toBe("x");
  });

  it("unwrap throws only the code of a failure", () => {
    let thrown: unknown;
    try {
      unwrap(fail("DATE_OVERLAP"));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConvexError);
    expect((thrown as ConvexError<Value>).data).toEqual({ code: "DATE_OVERLAP" });
  });
});
