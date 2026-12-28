import { describe, expect, it } from "vitest";

import { TOOL_CATEGORIES, TOOL_CONDITIONS } from "../../convex/domain/catalog";
import {
  validateCategory,
  validateClerkSubject,
  validateCondition,
  validateToolDescription,
  validateToolInput,
  validateToolName,
} from "../../convex/domain/text";

/*
 * Text and enum validation (REQ-023-AC3). Values are NFC-normalized and
 * trimmed, lengths are Unicode code points, and overlong values are rejected
 * rather than truncated.
 */

function failure(result: { ok: boolean; code?: string }): string | null {
  return result.ok ? null : (result.code ?? null);
}

describe("categories and conditions are exact lowercase slugs", () => {
  it("freezes the category list", () => {
    expect([...TOOL_CATEGORIES]).toEqual([
      "tools",
      "electronics",
      "kitchen",
      "garden",
      "sports",
      "outdoor",
      "home",
      "other",
    ]);
  });

  it("freezes the condition list", () => {
    expect([...TOOL_CONDITIONS]).toEqual(["new", "good", "fair", "needs_repair"]);
  });

  it("accepts every category and condition", () => {
    for (const category of TOOL_CATEGORIES) {
      expect(validateCategory(category)).toEqual({ ok: true, value: category });
    }
    for (const condition of TOOL_CONDITIONS) {
      expect(validateCondition(condition)).toEqual({ ok: true, value: condition });
    }
  });

  it.each(["Tools", "TOOLS", " tools", "tools ", "tool", "power tools", "", "garden\n", "other;"])(
    "rejects category %j",
    (value) => {
      expect(failure(validateCategory(value))).toBe("INVALID_CATEGORY");
    },
  );

  it("rejects a category that is not a string", () => {
    for (const value of [undefined, null, 1, {}, ["tools"]]) {
      expect(failure(validateCategory(value))).toBe("INVALID_CATEGORY");
    }
  });

  it.each(["New", "GOOD", "needs repair", "needs-repair", "broken", "", " fair"])(
    "rejects condition %j",
    (value) => {
      expect(failure(validateCondition(value))).toBe("INVALID_CONDITION");
    },
  );

  it("rejects a condition that is not a string", () => {
    for (const value of [undefined, null, 2, {}]) {
      expect(failure(validateCondition(value))).toBe("INVALID_CONDITION");
    }
  });
});

describe("tool name: required, 2..80 code points, single line", () => {
  it("accepts the boundaries", () => {
    expect(validateToolName("ab")).toEqual({ ok: true, value: "ab" });
    expect(validateToolName("a".repeat(80))).toEqual({ ok: true, value: "a".repeat(80) });
  });

  it("rejects one character, empty and whitespace-only names", () => {
    expect(failure(validateToolName("a"))).toBe("INVALID_TOOL_NAME");
    expect(failure(validateToolName(""))).toBe("INVALID_TOOL_NAME");
    expect(failure(validateToolName("     "))).toBe("INVALID_TOOL_NAME");
  });

  it("measures length after trimming", () => {
    expect(failure(validateToolName(" a "))).toBe("INVALID_TOOL_NAME");
    expect(validateToolName("  Ladder  ")).toEqual({ ok: true, value: "Ladder" });
  });

  it("rejects 81 code points instead of truncating", () => {
    expect(failure(validateToolName("a".repeat(81)))).toBe("INVALID_TOOL_NAME");
  });

  it("counts code points, not UTF-16 units", () => {
    const eighty = "🔧".repeat(80); // 160 UTF-16 units
    expect(validateToolName(eighty)).toEqual({ ok: true, value: eighty });
    expect(failure(validateToolName("🔧".repeat(81)))).toBe("INVALID_TOOL_NAME");
    expect(validateToolName("🔧")).toEqual({ ok: false, code: "INVALID_TOOL_NAME" }); // 1 code point
  });

  it("normalizes to NFC before counting", () => {
    // "e" + combining acute (2 code points) becomes one code point.
    expect(failure(validateToolName("é"))).toBe("INVALID_TOOL_NAME");
    expect(validateToolName("Café press")).toEqual({ ok: true, value: "Café press" });
  });

  it("rejects newlines and control characters", () => {
    for (const bad of ["Saw\nblade", "Saw\rblade", "Saw\tblade", "Saw\u0000blade", "Saw\u007fblade", "Saw\u0085blade", "Saw blade", "Saw blade"]) {
      expect(failure(validateToolName(bad)), JSON.stringify(bad)).toBe("INVALID_TOOL_NAME");
    }
  });

  it("rejects values that are not strings", () => {
    for (const value of [undefined, null, 12, {}, ["Saw"]]) {
      expect(failure(validateToolName(value))).toBe("INVALID_TOOL_NAME");
    }
  });
});

describe("tool description: optional, 0..500 code points, plain text", () => {
  it("treats a missing or empty description as empty text", () => {
    expect(validateToolDescription(undefined)).toEqual({ ok: true, value: "" });
    expect(validateToolDescription("")).toEqual({ ok: true, value: "" });
    expect(validateToolDescription("   \n  ")).toEqual({ ok: true, value: "" });
  });

  it("accepts 500 code points and rejects 501", () => {
    expect(validateToolDescription("a".repeat(500))).toEqual({ ok: true, value: "a".repeat(500) });
    expect(failure(validateToolDescription("a".repeat(501)))).toBe("INVALID_TOOL_DESCRIPTION");
  });

  it("counts code points, not UTF-16 units", () => {
    expect(validateToolDescription("🪚".repeat(500)).ok).toBe(true);
    expect(failure(validateToolDescription("🪚".repeat(501)))).toBe("INVALID_TOOL_DESCRIPTION");
  });

  it("allows ordinary newlines inside the text", () => {
    expect(validateToolDescription("Line one\nLine two")).toEqual({
      ok: true,
      value: "Line one\nLine two",
    });
  });

  it("trims the ends and normalizes to NFC", () => {
    expect(validateToolDescription("  \nCafé\n ")).toEqual({ ok: true, value: "Café" });
  });

  it("rejects other control characters", () => {
    for (const bad of ["a\rb", "a\tb", "a\u0000b", "a\u001bb", "a\u007fb", "a\u0085b", "a b", "a b"]) {
      expect(failure(validateToolDescription(bad)), JSON.stringify(bad)).toBe(
        "INVALID_TOOL_DESCRIPTION",
      );
    }
  });

  it("rejects a description that is not a string", () => {
    for (const value of [null, 5, {}, ["x"]]) {
      expect(failure(validateToolDescription(value))).toBe("INVALID_TOOL_DESCRIPTION");
    }
  });
});

const UNPAIRED_SURROGATES = ["\ud800", "\udbff", "\udc00", "\udfff", "\ud83d", "\ude00"];
const BIDI_CONTROLS = [
  "؜",
  "‎",
  "‏",
  "‪",
  "‫",
  "‬",
  "‭",
  "‮",
  "⁦",
  "⁧",
  "⁨",
  "⁩",
];

describe("unpaired surrogates are rejected", () => {
  it("rejects them in tool names", () => {
    for (const lone of UNPAIRED_SURROGATES) {
      for (const bad of [`Saw${lone}blade`, `${lone}Saw blade`, `Saw blade${lone}`]) {
        expect(failure(validateToolName(bad)), JSON.stringify(bad)).toBe("INVALID_TOOL_NAME");
      }
    }
  });

  it("rejects them in descriptions", () => {
    for (const lone of UNPAIRED_SURROGATES) {
      for (const bad of [`a${lone}b`, `${lone}ab`, `ab${lone}`]) {
        expect(failure(validateToolDescription(bad)), JSON.stringify(bad)).toBe(
          "INVALID_TOOL_DESCRIPTION",
        );
      }
    }
  });

  it("still accepts valid surrogate pairs", () => {
    expect(validateToolName("Saw 🔧")).toEqual({ ok: true, value: "Saw 🔧" });
    expect(validateToolDescription("Saw 🪚")).toEqual({ ok: true, value: "Saw 🪚" });
  });
});

describe("bidirectional control characters are rejected", () => {
  it("rejects them in tool names", () => {
    for (const control of BIDI_CONTROLS) {
      const bad = `Saw${control}blade`;
      expect(failure(validateToolName(bad)), JSON.stringify(bad)).toBe("INVALID_TOOL_NAME");
    }
  });

  it("rejects them in descriptions", () => {
    for (const control of BIDI_CONTROLS) {
      const bad = `a${control}b`;
      expect(failure(validateToolDescription(bad)), JSON.stringify(bad)).toBe(
        "INVALID_TOOL_DESCRIPTION",
      );
    }
  });

  it("keeps the zero-width joiner allowed for emoji sequences", () => {
    const family = "👨‍👩‍👧";
    expect(validateToolName(family)).toEqual({ ok: true, value: family });
    expect(validateToolDescription(`Kit ${family}`)).toEqual({ ok: true, value: `Kit ${family}` });
  });
});

describe("Clerk subject id: 1..255 characters", () => {
  it("accepts the boundaries", () => {
    expect(validateClerkSubject("u")).toEqual({ ok: true, value: "u" });
    expect(validateClerkSubject("u".repeat(255)).ok).toBe(true);
  });

  it("rejects empty, overlong and non-string values", () => {
    expect(failure(validateClerkSubject(""))).toBe("VALIDATION_ERROR");
    expect(failure(validateClerkSubject("u".repeat(256)))).toBe("VALIDATION_ERROR");
    for (const value of [undefined, null, 1, {}]) {
      expect(failure(validateClerkSubject(value))).toBe("VALIDATION_ERROR");
    }
  });
});

describe("validateToolInput", () => {
  const valid = {
    name: "  Step ladder ",
    category: "home",
    condition: "good",
    description: "Three steps",
  };

  it("returns normalized values", () => {
    expect(validateToolInput(valid)).toEqual({
      ok: true,
      value: {
        name: "Step ladder",
        category: "home",
        condition: "good",
        description: "Three steps",
      },
    });
  });

  it("defaults a missing description to empty text", () => {
    const { description: _unused, ...rest } = valid;
    void _unused;
    expect(validateToolInput(rest)).toMatchObject({ ok: true, value: { description: "" } });
  });

  it("reports the first failing field with its own code", () => {
    expect(failure(validateToolInput({ ...valid, name: "x" }))).toBe("INVALID_TOOL_NAME");
    expect(failure(validateToolInput({ ...valid, category: "toys" }))).toBe("INVALID_CATEGORY");
    expect(failure(validateToolInput({ ...valid, condition: "ok" }))).toBe("INVALID_CONDITION");
    expect(failure(validateToolInput({ ...valid, description: "a\u0000" }))).toBe(
      "INVALID_TOOL_DESCRIPTION",
    );
  });

  it("returns only the four tool fields, never owner, status or role input", () => {
    const result = validateToolInput({
      ...valid,
      ownerId: "someone",
      status: "removed",
      role: "admin",
      trustedLender: true,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Object.keys(result.value).sort()).toEqual(["category", "condition", "description", "name"]);
    }
  });
});
