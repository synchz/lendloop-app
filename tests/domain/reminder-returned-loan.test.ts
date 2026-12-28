import { describe, expect, it } from "vitest";

import { checkReminderWriteback } from "../../convex/domain/automationContract";

/*
 * checkReminderWriteback for returned loans (REQ-033). A reminder is owed only
 * for a loan that was still out on the reminder day, so the stored returnedAt
 * decides: its UTC date must be on or after the reminder date. Fixed inputs only.
 */

const CONFLICT = { ok: false, code: "CALLBACK_STATE_CONFLICT" };
const ACCEPTED = { ok: true, value: true };
const INVALID = { ok: false, code: "INVALID_PAYLOAD" };

// Loan ended 2026-12-20; the reminder is for 2026-12-28, the server's today.
const returnedLoan = {
  requestStatus: "returned",
  endDate: "2026-12-20",
  reminderDateUtc: "2026-12-28",
  today: "2026-12-28",
};

const at = (iso: string) => Date.parse(iso);

describe("checkReminderWriteback: a returned loan", () => {
  it.each([
    ["the first millisecond of the reminder day", at("2026-12-28T00:00:00.000Z")],
    ["the middle of the reminder day", at("2026-12-28T12:00:00.000Z")],
    ["the last millisecond of the reminder day", at("2026-12-28T23:59:59.999Z")],
  ])("is accepted when returned at %s", (_name, returnedAt) => {
    expect(checkReminderWriteback({ ...returnedLoan, returnedAt })).toEqual(ACCEPTED);
  });

  it("is accepted when returned after the reminder day", () => {
    expect(
      checkReminderWriteback({ ...returnedLoan, today: "2026-12-30", returnedAt: at("2026-12-29T09:00:00.000Z") }),
    ).toEqual(ACCEPTED);
  });

  it.each([
    ["before its end date", at("2026-12-18T10:00:00.000Z")],
    ["on its end date", at("2026-12-20T23:59:59.999Z")],
    ["after its end date, the day after", at("2026-12-21T00:00:00.000Z")],
    ["after its end date but before the reminder day", at("2026-12-27T12:00:00.000Z")],
    ["in the last millisecond before the reminder day", at("2026-12-27T23:59:59.999Z")],
  ])("is refused when returned %s", (_name, returnedAt) => {
    expect(checkReminderWriteback({ ...returnedLoan, returnedAt })).toEqual(CONFLICT);
  });

  it("is refused when there is no returnedAt", () => {
    expect(checkReminderWriteback(returnedLoan)).toEqual(CONFLICT);
    expect(checkReminderWriteback({ ...returnedLoan, returnedAt: undefined })).toEqual(CONFLICT);
  });

  it.each([
    ["not a number", "2026-12-28"],
    ["not finite", Number.NaN],
    ["infinite", Number.POSITIVE_INFINITY],
    ["fractional", at("2026-12-28T12:00:00.000Z") + 0.5],
    ["outside the range of dates", 8.64e15 + 1],
    ["null", null],
  ])("is refused when returnedAt is %s", (_name, returnedAt) => {
    expect(checkReminderWriteback({ ...returnedLoan, returnedAt: returnedAt as unknown as number })).toEqual(CONFLICT);
  });

  it("uses the UTC date of returnedAt, with the day changing at midnight UTC", () => {
    const midnight = at("2026-12-28T00:00:00.000Z");
    expect(checkReminderWriteback({ ...returnedLoan, returnedAt: midnight })).toEqual(ACCEPTED);
    expect(checkReminderWriteback({ ...returnedLoan, returnedAt: midnight - 1 })).toEqual(CONFLICT);
  });

  it("still requires the end date to be before the reminder date", () => {
    const returnedAt = at("2026-12-28T08:00:00.000Z");
    expect(checkReminderWriteback({ ...returnedLoan, endDate: "2026-12-28", returnedAt })).toEqual(CONFLICT);
  });

  it("still treats a reminder dated after today as malformed", () => {
    expect(
      checkReminderWriteback({ ...returnedLoan, reminderDateUtc: "2026-12-29", returnedAt: at("2026-12-29T08:00:00.000Z") }),
    ).toEqual(INVALID);
  });
});

describe("checkReminderWriteback: an approved loan is unchanged by returnedAt", () => {
  const approvedLoan = { ...returnedLoan, requestStatus: "approved" };

  it("is accepted with no returnedAt", () => {
    expect(checkReminderWriteback(approvedLoan)).toEqual(ACCEPTED);
  });

  it("does not read returnedAt", () => {
    expect(checkReminderWriteback({ ...approvedLoan, returnedAt: at("2026-12-18T10:00:00.000Z") })).toEqual(ACCEPTED);
  });

  it.each(["pending", "declined"])("still refuses a %s request", (requestStatus) => {
    expect(
      checkReminderWriteback({ ...approvedLoan, requestStatus, returnedAt: at("2026-12-28T08:00:00.000Z") }),
    ).toEqual(CONFLICT);
  });
});
