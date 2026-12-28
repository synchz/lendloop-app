import { describe, expect, it } from "vitest";

import { OVERDUE, isStillReservedBy, reservationExpiry } from "../../convex/domain/overdue";

/*
 * Whether a reminder row is still held by the query that was answered at a given time
 * (used when that query is replayed). Pure rule, fixed instants, no clock.
 */

const QUERY_TIME = Date.parse("2026-12-28T12:00:00.000Z");
const EXPIRY = QUERY_TIME + OVERDUE.RESERVATION_MS;

function held(over: Partial<{ outcome: string; receivedAt: number; reservedUntil: number | undefined }> = {}) {
  return { outcome: "reserved", receivedAt: QUERY_TIME, reservedUntil: EXPIRY, ...over };
}

describe("isStillReservedBy: a loan stays on a replayed page while its reservation is held", () => {
  it("is held at the query time and until one millisecond before the expiry", () => {
    expect(isStillReservedBy(held(), QUERY_TIME, QUERY_TIME)).toBe(true);
    expect(isStillReservedBy(held(), QUERY_TIME, QUERY_TIME + 1_000)).toBe(true);
    expect(isStillReservedBy(held(), QUERY_TIME, EXPIRY - 1)).toBe(true);
  });

  it("is over at the expiry instant and after it", () => {
    expect(isStillReservedBy(held(), QUERY_TIME, EXPIRY)).toBe(false);
    expect(isStillReservedBy(held(), QUERY_TIME, EXPIRY + 1)).toBe(false);
    expect(isStillReservedBy(held(), QUERY_TIME, EXPIRY + 24 * 60 * 60 * 1000)).toBe(false);
  });

  it("uses the same expiry the selection writes", () => {
    expect(reservationExpiry(QUERY_TIME)).toBe(EXPIRY);
  });
});

describe("isStillReservedBy: a loan that is no longer held by that query", () => {
  it("is not held when there is no row", () => {
    expect(isStillReservedBy(null, QUERY_TIME, QUERY_TIME)).toBe(false);
  });

  it.each(["sent", "failed", "skipped", "", "RESERVED", "reserved "])("is not held when the row says %j", (outcome) => {
    expect(isStillReservedBy(held({ outcome }), QUERY_TIME, QUERY_TIME + 1)).toBe(false);
  });

  it("is not held when a later query reserved it again (another time, so another expiry)", () => {
    const later = QUERY_TIME + OVERDUE.RESERVATION_MS + 5_000;
    const row = held({ receivedAt: later, reservedUntil: reservationExpiry(later) });
    expect(isStillReservedBy(row, QUERY_TIME, later + 1)).toBe(false);
  });

  it("is not held when only the received time matches", () => {
    expect(isStillReservedBy(held({ reservedUntil: EXPIRY + 1 }), QUERY_TIME, QUERY_TIME + 1)).toBe(false);
    expect(isStillReservedBy(held({ reservedUntil: EXPIRY - 1 }), QUERY_TIME, QUERY_TIME + 1)).toBe(false);
  });

  it("is not held when only the expiry matches", () => {
    expect(isStillReservedBy(held({ receivedAt: QUERY_TIME + 1 }), QUERY_TIME, QUERY_TIME + 2)).toBe(false);
    expect(isStillReservedBy(held({ receivedAt: QUERY_TIME - 1 }), QUERY_TIME, QUERY_TIME)).toBe(false);
  });

  it("is not held when the row has no expiry, however recent it is", () => {
    expect(isStillReservedBy(held({ reservedUntil: undefined }), QUERY_TIME, QUERY_TIME)).toBe(false);
    expect(isStillReservedBy({ outcome: "reserved", receivedAt: QUERY_TIME }, QUERY_TIME, QUERY_TIME)).toBe(false);
  });

  it("is not held for an expiry that is not a number", () => {
    expect(isStillReservedBy(held({ reservedUntil: Number.NaN }), QUERY_TIME, QUERY_TIME)).toBe(false);
    expect(isStillReservedBy(held({ reservedUntil: Number.POSITIVE_INFINITY }), QUERY_TIME, QUERY_TIME)).toBe(false);
  });
});

describe("isStillReservedBy changes nothing it is given", () => {
  it("does not modify the row", () => {
    const row = held();
    const copy = { ...row };
    isStillReservedBy(row, QUERY_TIME, QUERY_TIME + 1);
    expect(row).toEqual(copy);
  });
});
