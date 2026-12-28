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
import { describeAdminError } from "../../features/admin/messages";
import { PublicToolsView } from "../../features/tools/public/public-tools-view";
import { ToolListView } from "../../features/tools/tool-list-view";

/*
 * Presentation tests for the admin page (REQ-021-AC2/AC3/AC4/AC5). Views are
 * rendered to static markup with synthetic rows. They are presentation only:
 * Convex decides who is an admin and what they may do, and the views show its
 * answer. Live signed-in browser journeys are deferred.
 */

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

const noop = async () => undefined;

const LISTING: AdminListingRow = {
  id: "tools_synthetic_1",
  name: "Cordless drill",
  category: "tools",
  lenderId: "users_synthetic_lender",
  lenderRef: "Neighbour 0A1B2C3",
  lenderTrusted: false,
};

const LOAN: AdminLoanRow = {
  id: "borrowRequests_synthetic_1",
  toolName: "Cordless drill",
  category: "tools",
  startDate: "2027-01-10",
  endDate: "2027-01-12",
  status: "approved",
  lenderRef: "Neighbour 0A1B2C3",
  borrowerRef: "Neighbour 9Z8Y7X6",
};

const LENDER: AdminLenderRow = { id: "users_synthetic_lender", ref: "Neighbour 0A1B2C3", trustedLender: false };

function ready(over: Partial<Extract<AdminState, { kind: "ready" }>> = {}): AdminState {
  return {
    kind: "ready",
    listings: { rows: [LISTING], truncated: false },
    loans: { rows: [LOAN], truncated: false },
    lenders: { rows: [LENDER], truncated: false },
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

describe("REQ-021: states", () => {
  it("shows a loading state that is busy and announced", () => {
    const html = render({ state: { kind: "loading" } });
    expect(html).toMatch(/aria-busy="true"/);
    expect(html).toMatch(/<p role="status">Loading the admin tools…<\/p>/);
  });

  it("says the page is unavailable without Convex, in a status region", () => {
    const html = render({ state: { kind: "unavailable" } });
    expect(html).toContain("can&#x27;t be shown right now");
    expect(html).toMatch(/role="status"/);
  });

  it("asks a signed-out visitor to sign in again", () => {
    const html = render({ state: { kind: "signed-out" } });
    expect(html).toMatch(/role="alert"/);
    expect(html).toContain('href="/sign-in"');
  });

  it("shows a fixed error with no technical detail", () => {
    const html = render({ state: { kind: "error" } });
    expect(html).toMatch(/<p role="alert">Could not load the admin tools\. Please try again later\.<\/p>/);
  });

  it("shows a clear not-authorized message to someone who is not an admin, and no admin controls", () => {
    const html = render({ state: { kind: "not-authorized" } });
    expect(html).toMatch(/role="alert"/);
    expect(html).toContain("You are not allowed to use the admin tools.");
    expect(html).not.toMatch(/<button|<ul|Remove|Trusted/);
  });

  it("has one page heading and labelled sections", () => {
    const html = render({ state: ready() });
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect(html).toMatch(/<h1 id="admin-heading">Admin<\/h1>/);
    for (const id of ["admin-listings-heading", "admin-loans-heading", "admin-lenders-heading"]) {
      expect(html).toContain(`aria-labelledby="${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
  });
});

describe("REQ-021-AC2: listings for removal", () => {
  it("shows each active listing with its lender reference and a named Remove button", () => {
    const html = render({ state: ready() });
    expect(html).toContain("Cordless drill");
    expect(html).toContain("Category: Tools");
    expect(html).toContain("Lender: Neighbour 0A1B2C3");
    expect(html).toContain('aria-label="Remove listing Cordless drill by Neighbour 0A1B2C3"');
  });

  it("shows an empty state", () => {
    const html = render({ state: ready({ listings: { rows: [], truncated: false } }) });
    expect(html).toContain("There are no active listings.");
  });

  it("asks for confirmation, names what is kept, and sends the removal only on confirm", () => {
    const html = render({ state: ready(), confirmRemoveId: LISTING.id });
    expect(html).toContain('aria-label="Confirm removal of Cordless drill"');
    expect(html).toContain("Requests and loans on it are kept.");
    expect(html).toMatch(/>Confirm remove</);
    expect(html).toMatch(/>Cancel</);
    expect(html).not.toContain('aria-label="Remove listing Cordless drill by Neighbour 0A1B2C3"');
  });

  it("disables every button while a change is being sent", () => {
    const html = render({ state: ready(), busyId: LISTING.id });
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(1);
    for (const button of buttons) expect(button).toContain("disabled");
  });
});

describe("REQ-021-AC3: all loans", () => {
  it("shows tool, dates, status in words and non-contact references", () => {
    const html = render({ state: ready() });
    expect(html).toContain("Dates: 2027-01-10 to 2027-01-12");
    expect(html).toContain("Status: Approved");
    expect(html).toContain("Borrower: Neighbour 9Z8Y7X6");
  });

  it("shows every status in words, not colour", () => {
    const rows = (["pending", "approved", "declined", "returned"] as const).map((status, index) => ({
      ...LOAN,
      id: `r${index}`,
      status,
    }));
    const html = render({ state: ready({ loans: { rows, truncated: false } }) });
    for (const word of ["Pending", "Approved", "Declined", "Returned"]) expect(html).toContain(`Status: ${word}`);
  });

  it("shows a count and an empty state", () => {
    expect(render({ state: ready() })).toContain("1 loan shown.");
    const empty = render({ state: ready({ loans: { rows: [], truncated: false } }) });
    expect(empty).toContain("There are no loans yet.");
  });

  it("says when the list is limited", () => {
    const html = render({ state: ready({ loans: { rows: [LOAN], truncated: true } }) });
    expect(html).toContain("Only the most recent entries are shown.");
    expect(render({ state: ready() })).not.toContain("Only the most recent entries are shown.");
  });

  it("offers no approve, decline or return control", () => {
    const html = render({ state: ready() });
    const buttons = (html.match(/<button[\s\S]*?<\/button>/g) ?? []).join(" ");
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons).not.toMatch(/Approve|Decline|return/i);
  });
});

describe("REQ-021-AC4: trusted lenders", () => {
  it("offers to mark an untrusted lender trusted, and shows no badge", () => {
    const html = render({ state: ready() });
    expect(html).toContain("Not a trusted lender");
    expect(html).toContain('aria-label="Mark Neighbour 0A1B2C3 as a trusted lender"');
    expect(html).not.toContain("Trusted lender</");
  });

  it("shows the badge in words wherever a trusted lender appears, and offers to remove the mark", () => {
    const html = render({
      state: ready({
        listings: { rows: [{ ...LISTING, lenderTrusted: true }], truncated: false },
        lenders: { rows: [{ ...LENDER, trustedLender: true }], truncated: false },
      }),
    });
    expect(html.match(/Trusted lender/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain('aria-label="Remove the trusted lender mark from Neighbour 0A1B2C3"');
    expect(html).toContain("The badge gives no extra rights.");
  });

  it("sends the lender id only through the action, never into the markup", () => {
    const html = render({ state: ready() });
    expect(html).not.toContain("users_synthetic_lender");
    expect(html).not.toContain("tools_synthetic_1");
    expect(html).not.toContain("borrowRequests_synthetic_1");
  });

  it("shows an empty state", () => {
    const html = render({ state: ready({ lenders: { rows: [], truncated: false } }) });
    expect(html).toContain("There are no lenders yet.");
  });
});

describe("results and refusals", () => {
  it("announces a result politely", () => {
    const html = render({ state: ready(), status: 'Removed "Cordless drill".' });
    expect(html).toMatch(/<p role="status">Removed &quot;Cordless drill&quot;\.<\/p>/);
  });

  it("shows the server's answer when it refuses", () => {
    const html = render({ state: ready(), error: describeAdminError("FORBIDDEN") });
    expect(html).toMatch(/<p role="alert">You are not allowed to do that\.<\/p>/);
  });

  it("escapes markup in names and references", () => {
    const hostile = "<img src=x onerror=alert(1)>";
    const html = render({
      state: ready({
        listings: { rows: [{ ...LISTING, name: hostile, lenderRef: hostile }], truncated: false },
        loans: { rows: [{ ...LOAN, toolName: hostile, borrowerRef: hostile }], truncated: false },
      }),
    });
    expect(html).not.toContain("<img");
    expect(html).toContain(escapeHtml(hostile));
  });

  it("never renders extra fields a row carries, such as contact data", () => {
    const loud = { ...LOAN, email: "someone@example.test", phone: "555-0100", subject: "user_x" } as AdminLoanRow;
    const html = render({ state: ready({ loans: { rows: [loud], truncated: false } }) });
    expect(html).not.toMatch(/someone@example\.test|555-0100|user_x/);
  });

  it.each([
    ["FORBIDDEN", "You are not allowed to do that."],
    ["UNAUTHENTICATED", "Your session has ended. Please sign in again."],
    ["TOOL_NOT_FOUND", "That listing no longer exists."],
    ["USER_NOT_FOUND", "That person could not be found."],
  ])("describes %s in plain language", (code, text) => {
    expect(describeAdminError(code)).toBe(text);
  });

  it.each([null, undefined, "SOMETHING_ELSE", "constructor", "__proto__", 42])(
    "gives one generic message for %s",
    (code) => {
      expect(describeAdminError(code)).toBe("Something went wrong. Please try again.");
    },
  );
});

describe("REQ-021-AC4: the badge never reaches the public page or other people's views", () => {
  it("is not rendered by the public list even when a row carries a trusted flag", () => {
    const row = { name: "Cordless drill", category: "tools", trustedLender: true, lenderTrusted: true };
    const html = renderToStaticMarkup(
      createElement(PublicToolsView, { state: { kind: "ready", tools: [row] } }),
    );
    expect(html).toContain("Cordless drill");
    expect(html).not.toMatch(/trusted/i);
  });

  it("is not rendered by Browse tools even when a row carries a trusted flag", () => {
    const row = {
      id: "tools_synthetic_1",
      name: "Cordless drill",
      category: "tools",
      condition: "good",
      description: "",
      available: true,
      trustedLender: true,
      lenderTrusted: true,
    };
    const html = renderToStaticMarkup(
      createElement(ToolListView, {
        state: { kind: "ready", tools: [row] },
        category: "",
        onCategoryChange: () => undefined,
      }),
    );
    expect(html).toContain("Cordless drill");
    expect(html).not.toMatch(/trusted/i);
  });
});
