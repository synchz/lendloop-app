/*
 * Text and enum validation. Pure functions: no framework imports.
 *
 * Free text is normalized to NFC, trimmed, and measured in Unicode code points.
 * Overlong values are rejected, never truncated. Control characters are
 * rejected; the description may contain ordinary line feeds ("\n").
 * Failures return a stable code and never echo the rejected value.
 */
import {
  LIMITS,
  TOOL_CATEGORIES,
  TOOL_CONDITIONS,
  type ToolCategory,
  type ToolCondition,
} from "./catalog";
import { fail, ok, type Result } from "./errors";

// Rejected code points: control characters (C0, DEL, C1), the Unicode line and
// paragraph separators, unpaired surrogates and bidirectional controls
// (U+061C, U+200E, U+200F, U+202A..U+202E, U+2066..U+2069). U+200D (zero-width
// joiner) stays allowed for emoji sequences.
function isControlCodePoint(codePoint: number): boolean {
  return (
    codePoint <= 0x1f ||
    (codePoint >= 0x7f && codePoint <= 0x9f) ||
    codePoint === 0x2028 ||
    codePoint === 0x2029 ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
    codePoint === 0x061c ||
    codePoint === 0x200e ||
    codePoint === 0x200f ||
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2066 && codePoint <= 0x2069)
  );
}

/** True when the text holds a rejected code point (see isControlCodePoint). */
export function hasControlCharacter(value: string, allowed: string = ""): boolean {
  for (const character of Array.from(value)) {
    if (character === allowed && allowed !== "") continue;
    if (isControlCodePoint(character.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

function normalize(value: string): string {
  return value.normalize("NFC").trim();
}

export function validateCategory(value: unknown): Result<ToolCategory> {
  if (typeof value === "string" && (TOOL_CATEGORIES as readonly string[]).includes(value)) {
    return ok(value as ToolCategory);
  }
  return fail("INVALID_CATEGORY");
}

export function validateCondition(value: unknown): Result<ToolCondition> {
  if (typeof value === "string" && (TOOL_CONDITIONS as readonly string[]).includes(value)) {
    return ok(value as ToolCondition);
  }
  return fail("INVALID_CONDITION");
}

/** Required, 2..80 code points, single line, no control characters. */
export function validateToolName(value: unknown): Result<string> {
  if (typeof value !== "string") return fail("INVALID_TOOL_NAME");
  const name = normalize(value);
  const length = codePointLength(name);
  if (length < LIMITS.TOOL_NAME_MIN || length > LIMITS.TOOL_NAME_MAX) return fail("INVALID_TOOL_NAME");
  if (hasControlCharacter(name)) return fail("INVALID_TOOL_NAME");
  return ok(name);
}

/** Optional (missing means empty), 0..500 code points, plain text with "\n" allowed. */
export function validateToolDescription(value: unknown): Result<string> {
  if (value === undefined) return ok("");
  if (typeof value !== "string") return fail("INVALID_TOOL_DESCRIPTION");
  const description = normalize(value);
  if (codePointLength(description) > LIMITS.TOOL_DESCRIPTION_MAX) return fail("INVALID_TOOL_DESCRIPTION");
  if (hasControlCharacter(description, "\n")) return fail("INVALID_TOOL_DESCRIPTION");
  return ok(description);
}

/** Clerk subject ids are opaque: non-empty, at most 255 characters, stored as given. */
export function validateClerkSubject(value: unknown): Result<string> {
  if (typeof value !== "string") return fail("VALIDATION_ERROR");
  const length = codePointLength(value);
  if (length < LIMITS.CLERK_SUBJECT_MIN || length > LIMITS.CLERK_SUBJECT_MAX) return fail("VALIDATION_ERROR");
  return ok(value);
}

export type ToolInput = {
  name: string;
  category: ToolCategory;
  condition: ToolCondition;
  description: string;
};

/*
 * Validates the content of a listing. Only these four fields are read: owner,
 * status, role and any other key in the input are ignored.
 */
export function validateToolInput(input: Readonly<Record<string, unknown>>): Result<ToolInput> {
  const name = validateToolName(input.name);
  if (!name.ok) return name;
  const category = validateCategory(input.category);
  if (!category.ok) return category;
  const condition = validateCondition(input.condition);
  if (!condition.ok) return condition;
  const description = validateToolDescription(input.description);
  if (!description.ok) return description;
  return ok({
    name: name.value,
    category: category.value,
    condition: condition.value,
    description: description.value,
  });
}
