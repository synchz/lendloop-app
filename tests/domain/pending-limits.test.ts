import { describe, expect, it } from "vitest";

import { checkPendingRequestLimits, type PendingRequest } from "../../convex/domain/availability";
import { LIMITS } from "../../convex/domain/catalog";
import { buildEventPayload, validateEventPayload } from "../../convex/domain/events";

/*
 * Pre-delivery pending-request limits (Decision 0012, TASK-BORROW SEC-001) and
 * the tool-name text rule of the event contract (TASK-OUTBOX SEC-002).
 */

const range = (startDate: string, endDate: string) => ({ toolId: "tool1", startDate, endDate });
const pendingOn = (toolId: string, startDate: string, endDate: string): PendingRequest => ({ toolId, startDate, endDate });

describe("checkPendingRequestLimits", () => {
  it("allows a first request", () => {
    expect(checkPendingRequestLimits({ ...range("2027-01-10", "2027-01-12"), pending: [] })).toEqual({
      ok: true,
      value: true,
    });
  });

  it.each([
    ["the same range", "2027-01-10", "2027-01-12"],
    ["a shared last day", "2027-01-12", "2027-01-13"],
    ["a shared first day", "2027-01-09", "2027-01-10"],
    ["a contained range", "2027-01-11", "2027-01-11"],
    ["a spanning range", "2027-01-01", "2027-01-30"],
  ])("refuses %s on the same tool", (_name, start, end) => {
    const result = checkPendingRequestLimits({
      toolId: "tool1",
      startDate: start,
      endDate: end,
      pending: [pendingOn("tool1", "2027-01-10", "2027-01-12")],
    });
    expect(result).toEqual({ ok: false, code: "DUPLICATE_PENDING_REQUEST" });
  });

  it.each([
    ["the day after", "2027-01-13", "2027-01-14"],
    ["the day before", "2027-01-08", "2027-01-09"],
  ])("allows %s", (_name, start, end) => {
    const result = checkPendingRequestLimits({
      toolId: "tool1",
      startDate: start,
      endDate: end,
      pending: [pendingOn("tool1", "2027-01-10", "2027-01-12")],
    });
    expect(result.ok).toBe(true);
  });

  it("allows the same dates on another tool", () => {
    const result = checkPendingRequestLimits({
      ...range("2027-01-10", "2027-01-12"),
      pending: [pendingOn("tool2", "2027-01-10", "2027-01-12")],
    });
    expect(result.ok).toBe(true);
  });

  it("allows nine and refuses ten open requests of the caller", () => {
    const open = (count: number) =>
      Array.from({ length: count }, (_, n) => pendingOn(`tool${n + 10}`, "2027-02-01", "2027-02-01"));
    const request = range("2027-01-10", "2027-01-12");
    expect(LIMITS.MAX_PENDING_REQUESTS_PER_BORROWER).toBe(10);
    expect(checkPendingRequestLimits({ ...request, pending: open(9) }).ok).toBe(true);
    expect(checkPendingRequestLimits({ ...request, pending: open(10) })).toEqual({
      ok: false,
      code: "PENDING_REQUEST_LIMIT_REACHED",
    });
    expect(checkPendingRequestLimits({ ...request, pending: open(11) }).ok).toBe(false);
  });

  it("reports a duplicate before the limit", () => {
    const pending = Array.from({ length: 10 }, () => pendingOn("tool1", "2027-01-10", "2027-01-12"));
    expect(checkPendingRequestLimits({ ...range("2027-01-11", "2027-01-11"), pending })).toEqual({
      ok: false,
      code: "DUPLICATE_PENDING_REQUEST",
    });
  });
});

describe("the event contract refuses control and bidirectional characters in the tool name", () => {
  const base = {
    eventType: "borrow_request.created" as const,
    occurredAt: 1_798_459_200_000,
    request: {
      id: "req1",
      toolName: "Step ladder",
      category: "home" as const,
      startDate: "2026-12-30",
      endDate: "2027-01-02",
      status: "pending" as const,
    },
    parties: { ownerId: "owner1", borrowerId: "borrower1" },
  };

  const withName = (toolName: string) => ({ ...base, request: { ...base.request, toolName } });

  it.each([
    ["a NUL", "Drill\u0000"],
    ["a line feed", "Drill\nbit"],
    ["a tab", "Drill\tbit"],
    ["DEL", "Drill\u007f"],
    ["a C1 control", "Drill\u0085bit"],
    ["a line separator", "Drill bit"],
    ["a paragraph separator", "Drill bit"],
    ["a right-to-left override", "Drill‮bit"],
    ["a left-to-right isolate", "⁦Drill"],
    ["a pop directional isolate", "Drill⁩"],
    ["an Arabic letter mark", "Drill؜bit"],
    ["a left-to-right mark", "Drill‎bit"],
    ["a lone high surrogate", "Drill\ud800"],
  ])("refuses %s", (_name, toolName) => {
    expect(buildEventPayload(withName(toolName))).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it("refuses the same names when a stored payload is validated", () => {
    const built = buildEventPayload(base);
    if (!built.ok) throw new Error("expected a payload");
    const forged = { ...built.value, request: { ...built.value.request, toolName: "Drill‮bit" } };
    expect(validateEventPayload(forged)).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });

  it.each([
    ["plain text", "Step ladder"],
    ["accented text", "Perceuse à colonne"],
    ["a no-break space", "Tool box"],
    ["an emoji sequence with a joiner", "\u{1F468}‍\u{1F527} kit"],
    ["eighty emoji", "\u{1F6E0}".repeat(80)],
  ])("still accepts %s", (_name, toolName) => {
    expect(buildEventPayload(withName(toolName)).ok).toBe(true);
  });
});
