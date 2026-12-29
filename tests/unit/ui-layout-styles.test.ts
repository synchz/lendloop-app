import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({ UserButton: () => null, useAuth: () => ({}) }));

import { AppShell } from "../../components/layout/app-shell";
import { AdminView, type AdminLoanRow } from "../../features/admin/admin-view";
import { statusBadgeClass, statusLabel } from "../../features/requests/messages";
import { RequestSummary } from "../../features/requests/request-summary";
import { PRODUCT_NAME } from "../../lib/brand";

/*
 * The style rules behind the visual design's accessibility promises
 * (docs/features/TASK-UI-POLISH.md). The browser suites check the rendered result;
 * these are fast checks that the rules themselves stay in place.
 */

const root = resolve(__dirname, "../..");
const css = readFileSync(resolve(root, "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Rule = { selectors: string[]; body: string };

// Every plain style rule, including those inside @media blocks, as selector list and body.
const RULES: Rule[] = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((match) => ({
  selectors: match[1].split(",").map((selector) => selector.trim()),
  body: match[2],
}));

function rulesFor(selector: string): Rule[] {
  return RULES.filter((rule) => rule.selectors.includes(selector));
}

function declares(selector: string, property: string, value: RegExp): boolean {
  return rulesFor(selector).some((rule) => new RegExp(`(^|[;\\s])${property}\\s*:\\s*${value.source}`).test(rule.body));
}

describe("the Request to borrow link", () => {
  it.each([":link", ":visited", ":hover", ":active"])(
    "keeps the button text colour in the %s state, with a selector that beats the plain link rule",
    (state) => {
      expect(declares(`.btn-request${state}`, "color", /var\(--color-accent-fg\)/)).toBe(true);
    },
  );

  it("keeps the accent colours of the sign-in button the same way, without !important", () => {
    for (const state of [":link", ":visited", ":hover", ":active"]) {
      expect(declares(`.sign-in-cta${state}`, "color", /var\(--color-accent-fg\)/), state).toBe(true);
    }
  });
});

describe("focus rings", () => {
  it.each([".btn-primary:focus-visible", ".btn-request:focus-visible", ".sign-in-cta:focus-visible"])(
    "%s uses the ink colour, not the button's own text colour",
    (selector) => {
      expect(declares(selector, "outline-color", /var\(--color-ink\)/)).toBe(true);
    },
  );

  it("keeps the focused element clear of the sticky header", () => {
    const rule = rulesFor("html").find((candidate) => /scroll-padding-top/.test(candidate.body));
    const value = rule?.body.match(/scroll-padding-top\s*:\s*([\d.]+)rem/);
    expect(value, "html sets scroll-padding-top in rem").not.toBeNull();
    // At least two header rows (a wrapped navigation), which is about 5.5rem.
    expect(Number(value?.[1])).toBeGreaterThanOrEqual(6);
  });

  it("makes the header sticky only from the width where it is one or two rows", () => {
    const sticky = RULES.filter((rule) => /position\s*:\s*sticky/.test(rule.body));
    expect(sticky.map((rule) => rule.selectors)).toEqual([["header"]]);
    expect(css).toMatch(/@media\s*\(min-width:\s*56rem\)\s*\{\s*header\s*\{[^}]*position:\s*sticky/);
  });
});

describe("the header at narrow widths", () => {
  it("never hides the primary navigation or the brand text", () => {
    for (const rule of RULES) {
      if (rule.selectors.some((selector) => selector.includes("topbar"))) {
        expect(rule.body, rule.selectors.join(", ")).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden/);
      }
    }
  });

  it("grows with a wrapped navigation instead of having a fixed height", () => {
    const inner = rulesFor(".topbar-inner");
    expect(inner.length).toBeGreaterThan(0);
    for (const rule of inner) expect(rule.body).not.toMatch(/(^|[;\s])height\s*:/);
    expect(declares(".topbar-inner", "min-height", /3\.5rem/)).toBe(true);
    expect(declares(".topbar-inner", "flex-wrap", /wrap/)).toBe(true);
    expect(declares(".topbar-nav", "flex-basis", /100%/)).toBe(true);
  });

  it("names the brand link with its visible product name", () => {
    const html = renderToStaticMarkup(createElement(AppShell, null, "content"));
    // next/link writes the class before the href, so either attribute order is accepted.
    const brand = html.match(
      /<a (?:href="\/dashboard" class="topbar-brand"|class="topbar-brand" href="\/dashboard")>([\s\S]*?)<\/a>/,
    );
    expect(brand, "the brand link").not.toBeNull();
    expect(brand?.[1]).toContain(`<span>${PRODUCT_NAME}</span>`);
    expect(brand?.[1]).toMatch(/<svg aria-hidden="true"/);
  });
});

describe("form control edges", () => {
  it.each([
    '.form-row input[type="text"]',
    '.form-row input[type="date"]',
    ".form-row select",
    ".form-row textarea",
    ".filter-bar select",
  ])("%s has a border in the control border colour", (selector) => {
    expect(declares(selector, "border", /1px solid var\(--color-control-border\)/)).toBe(true);
  });

  it("gives the outlined secondary button the control border colour", () => {
    expect(declares(".btn-secondary", "border-color", /var\(--color-control-border\)/)).toBe(true);
  });
});

describe("no outside requests and no forced styles", () => {
  it("loads no font, image or style sheet from anywhere", () => {
    expect(css).not.toMatch(/@import|@font-face|url\(/);
    const layout = readFileSync(resolve(root, "app/layout.tsx"), "utf8");
    expect(layout).not.toMatch(/next\/font|<link|fonts\.googleapis|fonts\.gstatic/);
  });

  it("uses !important only to switch off motion", () => {
    const reduced = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\}\s*\}/)?.[0] ?? "";
    expect(reduced).toMatch(/!important/);
    expect(css.replace(reduced, "")).not.toMatch(/!important/);
  });
});

describe("status badges", () => {
  const STATUSES = ["pending", "approved", "declined", "returned", "something-else"];

  it("map each status to one badge class, with a muted badge for an unknown status", () => {
    expect(STATUSES.map(statusBadgeClass)).toEqual([
      "badge badge-pending",
      "badge badge-approved",
      "badge badge-declined",
      "badge badge-returned",
      "badge badge-declined",
    ]);
  });

  it.each(STATUSES)("give the %s status the same badge on request rows and on the admin loans list", (status) => {
    const expected = `<span class="${statusBadgeClass(status)}">Status: ${statusLabel(status)}</span>`;
    const summary = renderToStaticMarkup(
      createElement(RequestSummary, {
        toolName: "Cordless drill",
        category: "tools",
        startDate: "2027-01-10",
        endDate: "2027-01-12",
        status,
        overdue: false,
      }),
    );
    const loan: AdminLoanRow = {
      id: "borrowRequests_synthetic_1",
      toolName: "Cordless drill",
      category: "tools",
      startDate: "2027-01-10",
      endDate: "2027-01-12",
      status,
      lenderRef: "Neighbour 0A1B2C3",
      borrowerRef: "Neighbour 9Z8Y7X6",
    };
    const admin = renderToStaticMarkup(
      createElement(AdminView, {
        state: {
          kind: "ready",
          listings: { rows: [], truncated: false },
          loans: { rows: [loan], truncated: false },
          lenders: { rows: [], truncated: false },
        },
        actions: {
          askRemove: () => undefined,
          cancelRemove: () => undefined,
          confirmRemove: async () => undefined,
          setTrusted: async () => undefined,
        },
        confirmRemoveId: null,
        busyId: null,
        status: null,
        error: null,
      }),
    );
    expect(summary).toContain(expected);
    expect(admin).toContain(expected);
  });
});
