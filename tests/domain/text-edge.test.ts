import { describe, expect, it } from "vitest";

import {
  validateClerkSubject,
  validateToolDescription,
  validateToolInput,
  validateToolName,
} from "../../convex/domain/text";

/*
 * Additional Unicode and rejection cases for text validation (REQ-023-AC3).
 * Lengths are code points after NFC and trim; overlong input is rejected,
 * never truncated, and a failure never echoes the rejected value.
 */

function failure(result: { ok: boolean; code?: string }): string | null {
  return result.ok ? null : (result.code ?? null);
}

const FAMILY = "👨‍👩‍👧"; // 5 code points: 3 emoji and 2 joiners
const FLAG = "🇮🇳"; // 2 code points
const THUMB_TONE = "👍🏽"; // 2 code points

describe("tool name: code points, not UTF-16 units or grapheme clusters", () => {
  it("counts a joined emoji sequence by its code points", () => {
    expect(Array.from(FAMILY)).toHaveLength(5);
    expect(validateToolName(FAMILY.repeat(16)).ok).toBe(true); // 80
    expect(failure(validateToolName(FAMILY.repeat(17)))).toBe("INVALID_TOOL_NAME"); // 85
  });

  it("counts flags and skin-tone sequences as two code points each", () => {
    expect(validateToolName(FLAG).ok).toBe(true);
    expect(validateToolName(THUMB_TONE).ok).toBe(true);
    expect(validateToolName(FLAG.repeat(40)).ok).toBe(true); // 80
    expect(failure(validateToolName(FLAG.repeat(41)))).toBe("INVALID_TOOL_NAME"); // 82
  });

  it("accepts a surrogate pair at the 80 limit and rejects 81", () => {
    expect(validateToolName("🔧".repeat(79) + "a").ok).toBe(true);
    expect(failure(validateToolName("🔧".repeat(79) + "ab"))).toBe("INVALID_TOOL_NAME");
  });

  it("a single astral character is one code point, so it is too short", () => {
    expect(failure(validateToolName("🔧"))).toBe("INVALID_TOOL_NAME");
    expect(validateToolName("🔧🔧").ok).toBe(true);
  });

  it("returns the full value for an accepted name, never a shortened one", () => {
    const name = "🔧".repeat(80);
    expect(validateToolName(name)).toEqual({ ok: true, value: name });
  });

  it("rejects an overlong name without returning any part of it", () => {
    const rejected = "LEAKCHECK-NAME-" + "x".repeat(100);
    const result = validateToolName(rejected);
    expect(result).toEqual({ ok: false, code: "INVALID_TOOL_NAME" });
    expect(JSON.stringify(result)).not.toContain("LEAKCHECK");
  });
});

describe("NFC normalization is applied before counting and is returned", () => {
  it("returns the composed form", () => {
    const result = validateToolName("Café press");
    expect(result).toEqual({ ok: true, value: "Café press" });
    if (result.ok) expect(Array.from(result.value)).toHaveLength(10);
  });

  it("counts decomposed pairs as one code point each", () => {
    expect(validateToolName("é".repeat(80)).ok).toBe(true); // 160 raw, 80 after NFC
    expect(failure(validateToolName("é".repeat(81)))).toBe("INVALID_TOOL_NAME");
  });

  it("measures the normalized length when NFC expands the text", () => {
    // U+0344 is a composition exclusion: NFC expands it to U+0308 U+0301.
    // The base "b" has no precomposed form with U+0308, so nothing recomposes.
    expect(validateToolName("b" + "̈́".repeat(39)).ok).toBe(true); // old text follows: "̈́".repeat(39)).ok).toBe(true); // 40 raw, 1 + 78 = 79 after NFC
    expect(failure(validateToolName("b" + "̈́".repeat(40)))).toBe("INVALID_TOOL_NAME"); // 41 raw, 1 + 80 = 81 after NFC; old text follows: "̈́".repeat(40)))).toBe("INVALID_TOOL_NAME"); // 1 + 80 = 81
  });

  it("composes Hangul jamo", () => {
    expect(validateToolName("a한")).toEqual({ ok: true, value: "a한" });
  });

  it("canonically equivalent inputs give the same stored value", () => {
    expect(validateToolName("Café bar")).toEqual(validateToolName("Café bar"));
  });

  it("applies the same normalization to a description", () => {
    expect(validateToolDescription("Café")).toEqual({ ok: true, value: "Café" });
    expect(validateToolDescription("é".repeat(500)).ok).toBe(true);
    expect(failure(validateToolDescription("é".repeat(501)))).toBe("INVALID_TOOL_DESCRIPTION");
  });
});

describe("control characters", () => {
  const embed = (c: string) => `Saw${c}blade`;

  it("rejects every C0 control character inside a name", () => {
    for (let cp = 0; cp <= 0x1f; cp += 1) {
      const c = String.fromCodePoint(cp);
      expect(failure(validateToolName(embed(c))), `U+${cp.toString(16)}`).toBe("INVALID_TOOL_NAME");
    }
  });

  it("rejects DEL, every C1 control character and the line and paragraph separators inside a name", () => {
    for (let cp = 0x7f; cp <= 0x9f; cp += 1) {
      expect(failure(validateToolName(embed(String.fromCodePoint(cp)))), `U+${cp.toString(16)}`).toBe(
        "INVALID_TOOL_NAME",
      );
    }
    expect(failure(validateToolName(embed(" ")))).toBe("INVALID_TOOL_NAME");
    expect(failure(validateToolName(embed(" ")))).toBe("INVALID_TOOL_NAME");
  });

  it("rejects a control character at an end that trim cannot remove", () => {
    expect(failure(validateToolName("Saw\u0000"))).toBe("INVALID_TOOL_NAME");
    expect(failure(validateToolName("\u0007Saw"))).toBe("INVALID_TOOL_NAME");
    expect(failure(validateToolName("Saw\u0085"))).toBe("INVALID_TOOL_NAME");
  });

  it("removes control whitespace only at the ends of a name", () => {
    expect(validateToolName("\tSaw\n")).toEqual({ ok: true, value: "Saw" });
    expect(failure(validateToolName("Sa\tw"))).toBe("INVALID_TOOL_NAME");
  });

  it("rejects every control character except line feed inside a description", () => {
    for (let cp = 0; cp <= 0x1f; cp += 1) {
      if (cp === 0x0a) continue;
      const c = String.fromCodePoint(cp);
      expect(failure(validateToolDescription(`a${c}b`)), `U+${cp.toString(16)}`).toBe("INVALID_TOOL_DESCRIPTION");
    }
    for (let cp = 0x7f; cp <= 0x9f; cp += 1) {
      expect(failure(validateToolDescription(`a${String.fromCodePoint(cp)}b`)), `U+${cp.toString(16)}`).toBe(
        "INVALID_TOOL_DESCRIPTION",
      );
    }
    expect(failure(validateToolDescription("a b"))).toBe("INVALID_TOOL_DESCRIPTION");
    expect(failure(validateToolDescription("a b"))).toBe("INVALID_TOOL_DESCRIPTION");
  });

  it("rejects a carriage return even next to an allowed line feed", () => {
    expect(failure(validateToolDescription("a\r\nb"))).toBe("INVALID_TOOL_DESCRIPTION");
    expect(validateToolDescription("a\n\nb")).toEqual({ ok: true, value: "a\n\nb" });
  });

  it("counts line feeds as code points toward the description limit", () => {
    expect(validateToolDescription("a\n".repeat(249) + "bb").ok).toBe(true); // 500
    expect(failure(validateToolDescription("a\n".repeat(250) + "b"))).toBe("INVALID_TOOL_DESCRIPTION"); // 501
  });
});

describe("description limits and rejection without truncation", () => {
  it("measures the limit after trimming", () => {
    expect(validateToolDescription("a".repeat(500) + "   ").ok).toBe(true);
    expect(validateToolDescription("   " + "a".repeat(500)).ok).toBe(true);
    expect(failure(validateToolDescription("   " + "a".repeat(501)))).toBe("INVALID_TOOL_DESCRIPTION");
  });

  it("accepts 500 emoji code points and rejects 501 without truncating", () => {
    const full = FAMILY.repeat(100); // 500
    expect(validateToolDescription(full)).toEqual({ ok: true, value: full });
    expect(failure(validateToolDescription(full + "a"))).toBe("INVALID_TOOL_DESCRIPTION");
  });

  it("returns no value and does not echo the rejected text", () => {
    const rejected = "LEAKCHECK-DESCRIPTION-" + "y".repeat(600);
    const result = validateToolDescription(rejected);
    expect(result).toEqual({ ok: false, code: "INVALID_TOOL_DESCRIPTION" });
    expect(Object.keys(result).sort()).toEqual(["code", "ok"]);
    expect(JSON.stringify(result)).not.toContain("LEAKCHECK");
  });

  it("treats objects with a string-like shape as invalid", () => {
    expect(failure(validateToolDescription({ toString: () => "ok" }))).toBe("INVALID_TOOL_DESCRIPTION");
    expect(failure(validateToolName({ toString: () => "ok name" }))).toBe("INVALID_TOOL_NAME");
    expect(failure(validateToolName(Object("ok name")))).toBe("INVALID_TOOL_NAME");
  });
});

describe("validateToolInput failures", () => {
  const valid = { name: "Step ladder", category: "home", condition: "good", description: "Three steps" };

  it("reports the first failing field in a fixed order", () => {
    expect(failure(validateToolInput({ ...valid, name: "x", category: "bad", condition: "bad" }))).toBe(
      "INVALID_TOOL_NAME",
    );
    expect(failure(validateToolInput({ ...valid, category: "bad", condition: "bad" }))).toBe("INVALID_CATEGORY");
    expect(failure(validateToolInput({ ...valid, condition: "bad", description: "a\u0000" }))).toBe(
      "INVALID_CONDITION",
    );
  });

  it("rejects missing required fields", () => {
    expect(failure(validateToolInput({}))).toBe("INVALID_TOOL_NAME");
    expect(failure(validateToolInput({ name: "Saw" }))).toBe("INVALID_CATEGORY");
    expect(failure(validateToolInput({ name: "Saw", category: "tools" }))).toBe("INVALID_CONDITION");
  });

  it("does not leak any rejected field value in the failure", () => {
    const result = validateToolInput({ ...valid, name: "LEAKCHECK-" + "z".repeat(100) });
    expect(JSON.stringify(result)).toBe('{"ok":false,"code":"INVALID_TOOL_NAME"}');
  });

  it("ignores forged owner, role, status and availability keys without echoing them", () => {
    const result = validateToolInput({
      ...valid,
      ownerId: "u_other",
      role: "admin",
      status: "removed",
      isAvailable: true,
      trusted: true,
      overdue: false,
    });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/u_other|admin|removed|isAvailable|trusted|overdue/);
  });

  it("does not trim or alter an invalid slug into a valid one", () => {
    expect(failure(validateToolInput({ ...valid, category: " home" }))).toBe("INVALID_CATEGORY");
    expect(failure(validateToolInput({ ...valid, condition: "Good" }))).toBe("INVALID_CONDITION");
  });
});

describe("Clerk subject id is opaque and stored as given", () => {
  it("counts code points", () => {
    expect(validateClerkSubject("😀".repeat(255)).ok).toBe(true);
    expect(failure(validateClerkSubject("😀".repeat(256)))).toBe("VALIDATION_ERROR");
  });

  it("does not trim or normalize", () => {
    expect(validateClerkSubject("user_ 1 ")).toEqual({ ok: true, value: "user_ 1 " });
    expect(validateClerkSubject("é")).toEqual({ ok: true, value: "é" });
  });

  it("does not truncate an overlong id", () => {
    expect(validateClerkSubject("u".repeat(300))).toEqual({ ok: false, code: "VALIDATION_ERROR" });
  });
});
