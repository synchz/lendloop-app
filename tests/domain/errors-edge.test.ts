import { ConvexError, type Value } from "convex/values";
import { describe, expect, it } from "vitest";

import { checkApproval, checkCreateRequest, validateRequestDates } from "../../convex/domain/availability";
import { ERROR_CODES, errorData, ok, type ErrorCode, type Result } from "../../convex/domain/errors";
import { checkOwnerEdit, checkOwnerRemove } from "../../convex/domain/listing";
import { authorizeTransition } from "../../convex/domain/stateMachine";
import { validateToolInput, validateToolName } from "../../convex/domain/text";
import { throwDomainError, unwrap } from "../../convex/lib/validators";

/*
 * Safe error payloads (REQ-023-AC4): only { code }, never a message, stack
 * trace, secret or personal data, whichever rule failed.
 */

const ALL_CODES = Object.values(ERROR_CODES) as ErrorCode[];

function thrownBy(run: () => unknown): ConvexError<Value> {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    return error as ConvexError<Value>;
  }
  throw new Error("expected the call to throw");
}

describe("every error code produces a code-only payload", () => {
  it.each(ALL_CODES)("%s", (c) => {
    const error = thrownBy(() => throwDomainError(c));
    expect(error.data).toEqual({ code: c });
    expect(Object.keys(error.data as object)).toEqual(["code"]);
    expect(JSON.stringify(error.data)).toBe(JSON.stringify({ code: c }));
    expect(typeof (error.data as { code: unknown }).code).toBe("string");
  });

  it("errorData returns a fresh object each time, so callers cannot mutate a shared payload", () => {
    const first = errorData("FORBIDDEN");
    const second = errorData("FORBIDDEN");
    expect(first).not.toBe(second);
    (first as { code: string }).code = "CHANGED";
    expect(errorData("FORBIDDEN")).toEqual({ code: "FORBIDDEN" });
  });

  it("the data has no message, stack, cause or name fields", () => {
    const error = thrownBy(() => throwDomainError("DATE_OVERLAP"));
    for (const key of ["message", "stack", "cause", "name", "details", "userId", "email"]) {
      expect(Object.prototype.hasOwnProperty.call(error.data, key), key).toBe(false);
    }
  });
});

describe("domain failures carry only a code", () => {
  const FORBIDDEN_FRAGMENTS = /LEAKCHECK|alice|@|password|token|secret|Error:|\bat \w+/i;

  function allFailures(): Result<unknown>[] {
    const owner = "user_LEAKCHECK_alice";
    return [
      validateToolName("LEAKCHECK" + "\u0000"),
      validateToolInput({ name: "LEAKCHECK-" + "n".repeat(100), category: "home", condition: "good" }),
      validateRequestDates({ startDate: "LEAKCHECK", endDate: "2026-12-29", today: "2026-12-28", phase: "create" }),
      validateRequestDates({ startDate: "2026-12-20", endDate: "2026-12-21", today: "2026-12-28", phase: "approve" }),
      checkCreateRequest({
        toolStatus: "active",
        ownerId: owner,
        borrowerId: owner,
        startDate: "2026-12-30",
        endDate: "2026-12-31",
        approvedLoans: [],
        today: "2026-12-28",
      }),
      checkCreateRequest({
        toolStatus: "removed",
        ownerId: owner,
        borrowerId: "user_LEAKCHECK_bob",
        startDate: "2026-12-30",
        endDate: "2026-12-31",
        approvedLoans: [],
        today: "2026-12-28",
      }),
      checkApproval({
        toolStatus: "active",
        request: { id: "request_LEAKCHECK", status: "returned", startDate: "2026-12-30", endDate: "2026-12-31" },
        otherLoans: [],
        today: "2026-12-28",
      }),
      checkOwnerEdit({ toolStatus: "active", requestStatuses: ["pending"] }),
      checkOwnerRemove({ toolStatus: "active", requestStatuses: ["pending"] }),
      authorizeTransition({ from: "pending", to: "approved", actor: { isOwner: false, isBorrower: false } }),
      authorizeTransition({ from: "returned", to: "approved", actor: { isOwner: true, isBorrower: false } }),
    ];
  }

  it("each failure has exactly the keys ok and code, with a known code", () => {
    for (const result of allFailures()) {
      expect(result.ok).toBe(false);
      expect(Object.keys(result).sort()).toEqual(["code", "ok"]);
      if (!result.ok) expect(ALL_CODES).toContain(result.code);
    }
  });

  it("no failure contains input values, identifiers or stack text", () => {
    for (const result of allFailures()) {
      expect(JSON.stringify(result)).not.toMatch(FORBIDDEN_FRAGMENTS);
    }
  });

  it("unwrap throws a code-only ConvexError for each failure, with no echoed input", () => {
    for (const result of allFailures()) {
      const error = thrownBy(() => unwrap(result));
      expect(Object.keys(error.data as object)).toEqual(["code"]);
      expect(JSON.stringify(error.data)).not.toMatch(FORBIDDEN_FRAGMENTS);
      expect(String(error.message)).not.toMatch(/LEAKCHECK|alice|bob/);
    }
  });
});

describe("unwrap", () => {
  it("returns falsy success values unchanged", () => {
    expect(unwrap(ok(0))).toBe(0);
    expect(unwrap(ok(""))).toBe("");
    expect(unwrap(ok(false))).toBe(false);
    expect(unwrap(ok(null))).toBeNull();
  });

  it("does not throw for a success even when the value looks like a failure", () => {
    const value = { ok: false, code: "FORBIDDEN" };
    expect(unwrap(ok(value))).toBe(value);
  });
});
