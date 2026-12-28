import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * UI-AC1 (docs/features/TASK-UI-POLISH.md): the colour pairs the pages use, read from
 * the design tokens in app/globals.css for the light scheme (:root) and the dark
 * scheme (the :root inside prefers-color-scheme: dark), with the WCAG 2.2 relative
 * luminance formula. Text and links need at least 4.5:1; control borders and focus
 * rings need at least 3:1 against the surfaces they sit on.
 *
 * This checks the tokens, not the rendered page: which token a rule uses is checked
 * in tests/unit/ui-layout-styles.test.ts, and axe checks the rendered text contrast
 * in the browser suites.
 */

const css = readFileSync(resolve(__dirname, "../..", "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function declarations(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) tokens.set(match[1], match[2].trim());
  return tokens;
}

function lightBlock(): string {
  const start = css.indexOf(":root {");
  expect(start, "the light :root block").toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}

function darkBlock(): string {
  const media = css.search(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{/);
  expect(media, "the dark :root block").toBeGreaterThanOrEqual(0);
  const start = css.indexOf(":root {", media);
  return css.slice(start, css.indexOf("}", start));
}

const LIGHT = declarations(lightBlock());
// The dark block overrides the light tokens; anything it does not set keeps the light value.
const DARK = new Map([...LIGHT, ...declarations(darkBlock())]);

function hex(tokens: Map<string, string>, name: string): string {
  let value = tokens.get(name);
  for (let depth = 0; value?.startsWith("var(") && depth < 5; depth += 1) {
    value = tokens.get(value.slice(4, -1).trim());
  }
  if (value === undefined || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${name} is not a six-digit hex colour`);
  return value;
}

function luminance(colour: string): number {
  const channels = [1, 3, 5].map((index) => Number.parseInt(colour.slice(index, index + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ["--color-bg", "--color-surface", "--color-surface-raised"];

// [foreground, background] pairs of text the pages show.
const TEXT_PAIRS: Array<[string, string]> = [
  ...SURFACES.flatMap((surface): Array<[string, string]> => [
    ["--color-ink", surface],
    ["--color-ink-muted", surface],
  ]),
  ["--color-accent", "--color-bg"],
  ["--color-accent", "--color-surface"],
  ["--link", "--color-bg"],
  ["--link", "--color-surface"],
  ["--link-visited", "--color-bg"],
  ["--link-visited", "--color-surface"],
  ["--link-active", "--color-bg"],
  ["--link-active", "--color-surface"],
  // Filled accent buttons and the "Request to borrow" link, at rest and on hover.
  ["--color-accent-fg", "--color-accent"],
  ["--color-accent-fg", "--color-accent-hover"],
  ["--color-destructive", "--color-surface"],
  ["--color-destructive", "--badge-overdue-bg"],
  ...["available", "pending", "approved", "declined", "returned", "overdue", "trusted", "category", "condition"].map(
    (badge): [string, string] => [`--badge-${badge}-text`, `--badge-${badge}-bg`],
  ),
];

// [foreground, background] pairs of non-text UI: control edges and focus rings.
const UI_PAIRS: Array<[string, string]> = [
  // The edge of inputs, selects, textareas, the category filter and outlined buttons.
  ...SURFACES.map((surface): [string, string] => ["--color-control-border", surface]),
  // The focus ring of filled accent buttons and links is ink, drawn over the surface.
  ...SURFACES.map((surface): [string, string] => ["--color-ink", surface]),
  // The focus ring of form controls and navigation links is the accent.
  ["--color-accent", "--color-surface"],
  ["--color-accent", "--color-bg"],
  // The danger button's edge and focus ring.
  ["--color-destructive", "--color-surface"],
];

describe.each([
  ["light", LIGHT],
  ["dark", DARK],
] as const)("UI-AC1: %s scheme contrast", (_scheme, tokens) => {
  it.each(TEXT_PAIRS)("text %s on %s is at least 4.5:1", (fg, bg) => {
    expect(contrast(hex(tokens, fg), hex(tokens, bg))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(UI_PAIRS)("control or focus colour %s against %s is at least 3:1", (fg, bg) => {
    expect(contrast(hex(tokens, fg), hex(tokens, bg))).toBeGreaterThanOrEqual(3);
  });
});

describe("the contrast helper", () => {
  it("matches known WCAG values", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    // A known pair: white on #767676 is the classic 4.54:1.
    expect(contrast("#ffffff", "#767676")).toBeCloseTo(4.54, 2);
  });
});
