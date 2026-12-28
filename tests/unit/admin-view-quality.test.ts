import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ADMIN_LIST_LIMIT } from "../../convex/lib/validators";
import {
  ADMIN_LIST_SHOWN,
  AdminView,
  type AdminLoanRow,
  type AdminState,
  type AdminViewProps,
} from "../../features/admin/admin-view";

/*
 * TASK-QUALITY regression tests for the admin page: the loan count is plain text (a
 * live refresh must not announce it again), action results keep their status region,
 * a list cut short says so in words with its limit, and an allowlisted admin without
 * a profile sees a setup message instead of a generic error. Synthetic rows only.
 */

const root = resolve(__dirname, "../..");
const noop = async () => undefined;

function loan(index: number): AdminLoanRow {
  return {
    id: `borrowRequests_synthetic_${index}`,
    toolName: `Tool ${index}`,
    category: "tools",
    startDate: "2027-01-10",
    endDate: "2027-01-12",
    status: "approved",
    lenderRef: "Neighbour 0000001",
    borrowerRef: "Neighbour 0000002",
  };
}

function ready(loans: readonly AdminLoanRow[], truncated = false): AdminState {
  return {
    kind: "ready",
    listings: { rows: [], truncated: false },
    loans: { rows: loans, truncated },
    lenders: { rows: [], truncated: false },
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

describe("the loan count is plain text, not a live region", () => {
  it("is not inside a status or alert element, for one loan and for many", () => {
    for (const loans of [[loan(1)], [loan(1), loan(2), loan(3)]]) {
      const html = render({ state: ready(loans) });
      const count = loans.length === 1 ? "1 loan shown." : `${loans.length} loans shown.`;
      expect(html).toContain(`<p>${count}</p>`);
      expect(html).not.toMatch(/role="(status|alert)"[^>]*>[^<]*loans? shown/);
      expect(html).not.toMatch(/aria-live/);
    }
  });

  it("keeps one status region for action results, empty until there is a result", () => {
    expect(render({ state: ready([loan(1)]) })).toContain('<p role="status"></p>');
    const withResult = render({ state: ready([loan(1)]), status: "Listing removed. Requests and loans are kept." });
    expect(withResult).toContain('<p role="status">Listing removed. Requests and loans are kept.</p>');
    // The result text appears once, in that region only.
    expect(withResult.split("Listing removed.").length - 1).toBe(1);
  });

  it("the source of the three request and loan views has no status role on a count", () => {
    for (const file of [
      "features/admin/admin-view.tsx",
      "features/requests/my-requests-view.tsx",
      "features/requests/incoming-requests-view.tsx",
    ]) {
      const code = readFileSync(resolve(root, file), "utf8");
      expect(code, file).not.toMatch(/role="status"\s*>\s*\{`\$\{count\}/);
    }
  });
});

describe("a list that was cut short says so", () => {
  it("names the limit in words, once per list, and only for a list that was cut", () => {
    expect(ADMIN_LIST_SHOWN).toBe(ADMIN_LIST_LIMIT);
    const cut = render({ state: ready([loan(1)], true) });
    expect(cut).toContain("Only the most recent entries are shown.");
    expect(cut).toContain(`This list stops at ${ADMIN_LIST_LIMIT} entries, and older ones are not shown here.`);
    expect(cut.split("This list stops at").length - 1).toBe(1);
    expect(render({ state: ready([loan(1)]) })).not.toContain("This list stops at");
  });

  it("is plain text too, so a refresh does not announce it again", () => {
    const html = render({ state: ready([loan(1)], true) });
    expect(html).toMatch(/<p>Only the most recent entries are shown\./);
  });
});

describe("an allowlisted admin without a profile", () => {
  it("sees a clear setup message with a way forward, as an alert, and no controls or data", () => {
    const html = render({ state: { kind: "setup-required" } });
    expect(html).toMatch(/<h1 id="admin-heading">Admin<\/h1>/);
    expect(html).toContain("Your account is on the admin list, but your LendLoop profile has not been set up yet.");
    expect(html).toContain('href="/tools"');
    expect(html).toMatch(/role="alert"/);
    expect(html).not.toMatch(/<button|<ul|<li|<h2|Neighbour/);
    expect(html).not.toContain("Could not load the admin tools");
  });

  it("is a different message from not being an admin", () => {
    const setup = render({ state: { kind: "setup-required" } });
    const denied = render({ state: { kind: "not-authorized" } });
    expect(denied).toContain("You are not allowed to use the admin tools.");
    expect(setup).not.toContain("You are not allowed");
  });

  it("is chosen only from the server's setupRequired answer, never from a client claim", () => {
    const source = readFileSync(resolve(root, "features/admin/admin-page.tsx"), "utf8");
    expect(source).toMatch(/who\.setupRequired === true/);
    expect(source).not.toMatch(/publicMetadata|sessionClaims|user\.role|\.orgRole/);
  });
});
