import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  AdminView,
  type AdminLenderRow,
  type AdminListingRow,
  type AdminLoanRow,
  type AdminState,
  type AdminViewProps,
} from "../../features/admin/admin-view";

/*
 * More presentation cases for the admin page (REQ-021-AC2 to AC5): every state
 * keeps one labelled heading, non-admin and error states show no controls or
 * badge, list notes appear per list, every button has an accessible name and
 * hostile text cannot break out of an attribute. Synthetic rows only. Convex
 * decides who may see or do anything; these views show its answer.
 */

const noop = async () => undefined;
const root = resolve(__dirname, "../..");

function listing(index: number, over: Partial<AdminListingRow> = {}): AdminListingRow {
  return {
    id: `tools_synthetic_${index}`,
    name: `Tool ${index}`,
    category: "tools",
    lenderId: `users_synthetic_${index}`,
    lenderRef: `Neighbour 000000${index}`,
    lenderTrusted: false,
    ...over,
  };
}

function loan(index: number, over: Partial<AdminLoanRow> = {}): AdminLoanRow {
  return {
    id: `borrowRequests_synthetic_${index}`,
    toolName: `Tool ${index}`,
    category: "tools",
    startDate: "2027-01-10",
    endDate: "2027-01-12",
    status: "pending",
    lenderRef: "Neighbour 0000001",
    borrowerRef: "Neighbour 0000002",
    ...over,
  };
}

function lender(index: number, over: Partial<AdminLenderRow> = {}): AdminLenderRow {
  return { id: `users_synthetic_${index}`, ref: `Neighbour 000000${index}`, trustedLender: false, ...over };
}

function ready(over: Partial<Extract<AdminState, { kind: "ready" }>> = {}): AdminState {
  return {
    kind: "ready",
    listings: { rows: [listing(1)], truncated: false },
    loans: { rows: [loan(1)], truncated: false },
    lenders: { rows: [lender(1)], truncated: false },
    ...over,
  };
}

function render(props: Partial<AdminViewProps> & Pick<AdminViewProps, "state">): string {
  return renderToStaticMarkup(
    createElement(AdminView, {
      actions: { askRemove: () => undefined, cancelRemove: () => undefined, confirmRemove: noop, setTrusted: noop },
      confirmRemoveId: null,
      busyId: null,
      status: null,
      error: null,
      ...props,
    }),
  );
}

function count(html: string, text: string): number {
  return html.split(text).length - 1;
}

const NON_READY: AdminState[] = [
  { kind: "loading" },
  { kind: "unavailable" },
  { kind: "signed-out" },
  { kind: "error" },
  { kind: "not-authorized" },
  { kind: "setup-required" },
];

describe("REQ-021-AC5: states other than ready show no data, controls or badge", () => {
  it.each(NON_READY.map((state) => [state.kind, state] as const))("%s has one heading and nothing to act on", (_kind, state) => {
    const html = render({ state });
    expect(html).toMatch(/<h1 id="admin-heading">Admin<\/h1>/);
    expect(count(html, "<h1")).toBe(1);
    expect(html).toContain('aria-labelledby="admin-heading"');
    // The error state offers one button, which reloads the page; nothing acts on a listing or a lender.
    const withoutRetry = html.replace('<button type="button" class="btn btn-secondary">Try again</button>', "");
    expect(withoutRetry).not.toMatch(/<button|<ul|<li|<h2/);
    expect(html.includes(">Try again</button>")).toBe(state.kind === "error");
    expect(html).not.toMatch(/trusted|Remove|Neighbour/i);
  });

  it("marks only the loading state as busy", () => {
    expect(render({ state: { kind: "loading" } })).toContain('aria-busy="true"');
    for (const state of [...NON_READY.filter((s) => s.kind !== "loading"), ready()]) {
      expect(render({ state })).not.toContain('aria-busy="true"');
    }
  });

  it("uses an alert for refusals and a status for waiting, never the reverse", () => {
    for (const kind of ["signed-out", "error", "not-authorized"] as const) {
      expect(render({ state: { kind } })).toContain('role="alert"');
    }
    for (const kind of ["loading", "unavailable"] as const) {
      expect(render({ state: { kind } })).not.toContain('role="alert"');
    }
  });

  it("does not turn a status message into controls in a not-authorized view", () => {
    const html = render({ state: { kind: "not-authorized" }, confirmRemoveId: "tools_synthetic_1", busyId: "x" });
    expect(html).not.toMatch(/<button|Confirm/);
  });

  it("still shows the fixed text, not the server's error text, when loading fails", () => {
    const html = render({ state: { kind: "error" }, error: "stack trace at line 1" });
    expect(html).toContain("Could not load the admin tools. Please try again later.");
    expect(html).not.toContain("stack trace");
  });
});

describe("REQ-021-AC2/AC3/AC4: ready state notes and regions", () => {
  it("shows the limited note only for the list that was cut short", () => {
    for (const [key, heading] of [
      ["listings", "admin-listings-heading"],
      ["loans", "admin-loans-heading"],
      ["lenders", "admin-lenders-heading"],
    ] as const) {
      const base = ready();
      if (base.kind !== "ready") throw new Error("unreachable");
      const html = render({ state: { ...base, [key]: { ...base[key], truncated: true } } });
      expect(count(html, "Only the most recent entries are shown.")).toBe(1);
      // The note sits after its own heading, inside its own labelled section.
      const section = html.slice(html.indexOf(`aria-labelledby="${heading}"`));
      expect(section.slice(0, section.indexOf("</section>"))).toContain("Only the most recent entries are shown.");
    }
  });

  it("shows the note together with the empty message when a list is empty but flagged", () => {
    const html = render({ state: ready({ loans: { rows: [], truncated: true } }) });
    expect(html).toContain("Only the most recent entries are shown.");
    expect(html).toContain("There are no loans yet.");
    expect(html).not.toContain("loans shown.");
  });

  it("counts loans in plural and singular words", () => {
    const two = render({ state: ready({ loans: { rows: [loan(1), loan(2)], truncated: false } }) });
    expect(two).toContain("2 loans shown.");
    expect(two).not.toContain("1 loan shown.");
  });

  it("shows the server's refusal above the lists without hiding them", () => {
    const html = render({ state: ready(), error: "You are not allowed to do that." });
    expect(html).toContain('<p role="alert">You are not allowed to do that.</p>');
    expect(html).toContain("Tool 1");
    expect(html.indexOf('role="alert"')).toBeLessThan(html.indexOf('id="admin-listings-heading"'));
  });

  it("shows no alert when there is no error and an empty status region otherwise", () => {
    const html = render({ state: ready() });
    expect(html).not.toContain('role="alert"');
    expect(html).toContain('<p role="status"></p>');
  });

  it("asks to confirm only for the chosen listing", () => {
    const html = render({
      state: ready({ listings: { rows: [listing(1), listing(2)], truncated: false } }),
      confirmRemoveId: "tools_synthetic_2",
    });
    expect(html).toContain('aria-label="Confirm removal of Tool 2"');
    expect(html).not.toContain('aria-label="Confirm removal of Tool 1"');
    expect(html).toContain('aria-label="Remove listing Tool 1 by Neighbour 0000001"');
    expect(html).not.toContain('aria-label="Remove listing Tool 2 by');
  });

  it("shows no confirmation when the chosen id matches no row", () => {
    const html = render({ state: ready(), confirmRemoveId: "tools_missing" });
    expect(html).not.toContain("Confirm removal");
    expect(html).toContain('aria-label="Remove listing Tool 1 by Neighbour 0000001"');
  });

  it("keeps controls enabled when nothing is being sent", () => {
    const buttons = render({ state: ready() }).match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(1);
    for (const button of buttons) expect(button).not.toContain("disabled");
  });

  it("names every list and every button for assistive technology", () => {
    const html = render({
      state: ready({
        listings: { rows: [listing(1, { lenderTrusted: true })], truncated: false },
        lenders: { rows: [lender(1, { trustedLender: true }), lender(2)], truncated: false },
      }),
    });
    for (const heading of ["admin-listings-heading", "admin-loans-heading", "admin-lenders-heading"]) {
      expect(html).toContain(`<ul aria-labelledby="${heading}">`);
    }
    for (const button of html.match(/<button[\s\S]*?<\/button>/g) ?? []) {
      const named = /aria-label="[^"]+"/.test(button) || />[^<\s][^<]*<\/button>/.test(button);
      expect(named, button).toBe(true);
      expect(button).toContain('type="button"');
    }
    expect(html).toContain('aria-label="Remove mark for trusted lender Neighbour 0000001"');
    expect(html).toContain('aria-label="Mark trusted for Neighbour 0000002"');
  });

  it("states trust in words in both places, not by colour or icon alone", () => {
    const html = render({
      state: ready({
        listings: { rows: [listing(1, { lenderTrusted: true }), listing(2)], truncated: false },
        lenders: { rows: [lender(1, { trustedLender: true }), lender(2)], truncated: false },
      }),
    });
    expect(count(html, ">Trusted lender<")).toBe(2);
    expect(count(html, "Not a trusted lender")).toBe(1);
  });
});

describe("REQ-021: hostile text and extra row fields", () => {
  const hostile = '" onfocus="alert(1)" x="<script>alert(1)</script>';

  it("cannot break out of an accessible label or add markup", () => {
    const html = render({
      state: ready({
        listings: { rows: [listing(1, { name: hostile, lenderRef: hostile })], truncated: false },
        lenders: { rows: [lender(1, { ref: hostile })], truncated: false },
      }),
      confirmRemoveId: null,
    });
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/\sonfocus="/);
    expect(html).toContain("&lt;script&gt;");
  });

  it("does not render a trusted flag that appears on a loan row or a lender id", () => {
    const loud = { ...loan(1), trustedLender: true, lenderTrusted: true, email: "someone@example.test" } as AdminLoanRow;
    const html = render({ state: ready({ loans: { rows: [loud], truncated: false } }) });
    expect(html).not.toContain("someone@example.test");
    expect(html).not.toContain("users_synthetic_1");
    // The only badge text comes from the lender and listing rows, which carry no flag here.
    expect(html).not.toContain(">Trusted lender<");
  });

  it("shows an unknown category and status without crashing", () => {
    const html = render({
      state: ready({ loans: { rows: [loan(1, { category: "mystery", status: "mystery" })], truncated: false } }),
    });
    expect(html).toContain("Dates: 2027-01-10 to 2027-01-12");
  });
});

describe("REQ-021-AC4: the badge text stays out of other authenticated views", () => {
  it.each([
    "features/requests/incoming-requests-view.tsx",
    "features/requests/incoming-requests.tsx",
    "features/requests/my-requests-view.tsx",
    "features/requests/my-requests.tsx",
    "features/tools/request/request-form-view.tsx",
    "features/tools/request/request-form.tsx",
    "features/tools/listing-form.tsx",
    "app/(app)/dashboard/page.tsx",
    "app/(app)/tools/page.tsx",
    "app/(app)/my-listings/page.tsx",
  ])("%s does not mention a trusted lender", (file) => {
    const code = readFileSync(resolve(root, file), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/trusted/i);
  });

  it.each(["convex/publicTools.ts", "convex/tools.ts", "convex/requests.ts", "convex/loans.ts"])(
    "%s never reads or returns the trusted flag",
    (file) => {
      const code = readFileSync(resolve(root, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(code).not.toMatch(/trusted/i);
    },
  );
});
