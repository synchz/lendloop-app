import { describe, expect, it } from "vitest";

import { buildEventPayload, validateEventPayload } from "../../convex/domain/events";

/*
 * The event contract refuses control and bidirectional characters in the tool
 * name, checked range by range with the neighbours on each side (TASK-OUTBOX
 * SEC-002). Pure functions, fixed inputs.
 */

const REFUSED = { ok: false, code: "VALIDATION_ERROR" };

const base = {
  eventType: "borrow_request.created" as const,
  occurredAt: Date.parse("2026-12-28T09:00:00.000Z"),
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

const named = (toolName: string) => ({ ...base, request: { ...base.request, toolName } });
const hex = (codePoint: number) => `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

const REFUSED_POINTS = [
  ...range(0x00, 0x1f),
  ...range(0x7f, 0x9f),
  0x2028,
  0x2029,
  0x061c,
  0x200e,
  0x200f,
  ...range(0x202a, 0x202e),
  ...range(0x2066, 0x2069),
];

// Code points next to each refused range that must stay allowed.
const NEIGHBOURS = [0x20, 0x7e, 0xa0, 0x061b, 0x061d, 0x200b, 0x200c, 0x200d, 0x2027, 0x202f, 0x2065, 0x206a];

describe("refused code points, in every position of the name", () => {
  it.each(REFUSED_POINTS.map((codePoint) => [hex(codePoint), codePoint] as const))("%s", (_label, codePoint) => {
    const character = String.fromCodePoint(codePoint);
    for (const toolName of [`${character}Drill`, `Dri${character}ll`, `Drill${character}`]) {
      expect(buildEventPayload(named(toolName))).toEqual(REFUSED);
    }
  });

  it("refuses the same characters when a stored payload is validated", () => {
    const built = buildEventPayload(base);
    if (!built.ok) throw new Error("expected a payload");
    for (const codePoint of [0x00, 0x1f, 0x7f, 0x85, 0x2028, 0x202e, 0x2066, 0x2069]) {
      const forged = { ...built.value, request: { ...built.value.request, toolName: `Drill${String.fromCodePoint(codePoint)}bit` } };
      expect(validateEventPayload(forged), hex(codePoint)).toEqual(REFUSED);
    }
  });
});

describe("neighbouring code points stay allowed", () => {
  it.each(NEIGHBOURS.map((codePoint) => [hex(codePoint), codePoint] as const))("%s", (_label, codePoint) => {
    const toolName = `Drill${String.fromCodePoint(codePoint)}bit`;
    expect(buildEventPayload(named(toolName)).ok).toBe(true);
  });
});

describe("combinations and encodings", () => {
  it("refuses a name that is only a control character, and a name that is only bidirectional controls", () => {
    expect(buildEventPayload(named("\u0000"))).toEqual(REFUSED);
    expect(buildEventPayload(named("‮‭‬"))).toEqual(REFUSED);
  });

  it("refuses one bad character hidden in an otherwise long, valid name", () => {
    const long = `${"a".repeat(40)}⁧${"b".repeat(39)}`;
    expect(Array.from(long)).toHaveLength(80);
    expect(buildEventPayload(named(long))).toEqual(REFUSED);
  });

  it("refuses lone surrogates in either order and accepts a complete pair", () => {
    expect(buildEventPayload(named("Drill\ud800"))).toEqual(REFUSED);
    expect(buildEventPayload(named("\udc00Drill"))).toEqual(REFUSED);
    expect(buildEventPayload(named("Dr\udc00\ud800ill"))).toEqual(REFUSED);
    expect(buildEventPayload(named("Drill \u{1F527}")).ok).toBe(true);
  });

  it("does not echo the refused name", () => {
    const result = buildEventPayload(named("Drill‮bit"));
    expect(JSON.stringify(result)).not.toContain("Drill");
  });
});
