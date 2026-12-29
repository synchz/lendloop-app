import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AdminView, shownCount, type AdminState, type AdminViewProps } from "../../features/admin/admin-view";
import {
  IncomingRequestsView,
  type IncomingRequestRow,
  type IncomingRequestsViewProps,
} from "../../features/requests/incoming-requests-view";
import { timeAgo, utcMinute } from "../../features/requests/messages";
import { MyRequestsView, type MyRequestRow, type MyRequestsViewProps } from "../../features/requests/my-requests-view";
import { ListingForm, EMPTY_LISTING } from "../../features/tools/listing-form";
import { MyListingsView } from "../../features/tools/my-listings-view";
import { PublicToolsView } from "../../features/tools/public/public-tools-view";
import { dateBounds, RequestFormView } from "../../features/tools/request/request-form-view";
import { ToolListView } from "../../features/tools/tool-list-view";

/*
 * Presentation tests for the review polish (TASK-REVIEW-SECURITY-UX): the
 * confirmation steps for Decline and Mark returned, the latest overdue reminder,
 * the admin counts, the retry on load errors, the next step on empty lists and
 * the form hints. Views are rendered to static markup with synthetic rows; the
 * server stays the only authority on every change.
 */

const noop = async () => undefined;
const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const HOUR = 3_600_000;

const LOAN: MyRequestRow = {
  id: "requests_synthetic_1",
  toolName: "Cordless drill",
  category: "tools",
  startDate: "2026-12-20",
  endDate: "2026-12-24",
  status: "approved",
  overdue: true,
  lastReminderAt: null,
};
const PENDING: IncomingRequestRow = {
  ...LOAN,
  startDate: "2027-01-10",
  endDate: "2027-01-12",
  status: "pending",
  overdue: false,
  borrowerRef: "Neighbour 0A1B2C3",
};

function renderMine(props: Partial<MyRequestsViewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(MyRequestsView, {
      state: { kind: "ready", requests: [LOAN] },
      actions: { markReturned: noop, askConfirm: () => undefined, cancelConfirm: () => undefined },
      busyId: null,
      status: null,
      error: null,
      ...props,
    }),
  );
}

function renderIncoming(props: Partial<IncomingRequestsViewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(IncomingRequestsView, {
      state: { kind: "ready", requests: [PENDING] },
      actions: {
        approve: noop,
        decline: noop,
        markReturned: noop,
        askConfirm: () => undefined,
        cancelConfirm: () => undefined,
      },
      busyId: null,
      status: null,
      error: null,
      ...props,
    }),
  );
}

function buttonLabels(html: string): string[] {
  return [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
}

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'");
}

describe("Decline asks for confirmation", () => {
  it("offers Approve and Decline until Decline is pressed", () => {
    expect(buttonLabels(renderIncoming())).toEqual(["Approve", "Decline"]);
  });

  it("shows a named, focusable confirmation group in place of both buttons", () => {
    const html = renderIncoming({ confirm: { id: PENDING.id, action: "decline" } });
    expect(html).toMatch(
      /<div[^>]*class="confirm-group"[^>]*role="group"[^>]*aria-label="Confirm decline of request for Cordless drill from 2027-01-10 to 2027-01-12"[^>]*tabindex="-1"/,
    );
    expect(text(html)).toContain(
      "Decline the request for “Cordless drill” from 2027-01-10 to 2027-01-12? This is final: a declined request can't be approved later.",
    );
    expect(buttonLabels(html)).toEqual(["Confirm decline", "Cancel"]);
  });

  it("confirms only the request that asked", () => {
    const other = { ...PENDING, id: "requests_synthetic_2", toolName: "Ladder" };
    const html = renderIncoming({
      state: { kind: "ready", requests: [PENDING, other] },
      confirm: { id: other.id, action: "decline" },
    });
    expect(buttonLabels(html)).toEqual(["Approve", "Decline", "Confirm decline", "Cancel"]);
    expect(html).toContain('aria-label="Confirm decline of request for Ladder');
  });

  it("disables both confirmation buttons while a change is sent", () => {
    const html = renderIncoming({ confirm: { id: PENDING.id, action: "decline" }, busyId: PENDING.id });
    expect([...html.matchAll(/<button[^>]*disabled=""/g)]).toHaveLength(2);
  });

  it("describes the group with its question", () => {
    const html = renderIncoming({ confirm: { id: PENDING.id, action: "decline" } });
    const describedBy = /<div[^>]*role="group"[^>]*aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(describedBy).toBeTruthy();
    const question = new RegExp(`<p id="${describedBy}">([\\s\\S]*?)</p>`).exec(html)?.[1] ?? "";
    expect(text(question)).toContain("Decline the request for “Cordless drill” from 2027-01-10 to 2027-01-12?");
  });

  it("gives each request card an id and lets it take focus from script only", () => {
    const html = renderIncoming({ confirm: { id: PENDING.id, action: "decline" } });
    const cards = [...html.matchAll(/<li id="([^"]+)" class="request-card" tabindex="-1">/g)];
    expect(cards).toHaveLength(1);
    expect(cards[0][1]).not.toContain(PENDING.id);
  });

  it("puts no request id into the page, also in element ids", () => {
    for (const confirm of [null, { id: PENDING.id, action: "decline" as const }]) {
      expect(renderIncoming({ confirm })).not.toContain(PENDING.id);
    }
  });
});

describe("Mark returned asks for confirmation", () => {
  it("shows the confirmation on My requests, named after the loan", () => {
    const html = renderMine({ confirm: { id: LOAN.id, action: "return" } });
    expect(html).toContain('aria-label="Confirm return of Cordless drill, 2026-12-20 to 2026-12-24"');
    expect(text(html)).toContain(
      "Mark “Cordless drill” (2026-12-20 to 2026-12-24) as returned? This ends the loan and can't be undone.",
    );
    expect(buttonLabels(html)).toEqual(["Confirm return", "Cancel"]);
    expect(html).not.toContain(LOAN.id);
  });

  it("shows the confirmation on Incoming requests too", () => {
    const html = renderIncoming({
      state: { kind: "ready", requests: [{ ...PENDING, status: "approved" }] },
      confirm: { id: PENDING.id, action: "return" },
    });
    expect(buttonLabels(html)).toEqual(["Confirm return", "Cancel"]);
  });

  it("keeps the Mark returned button, with its name, until it is pressed", () => {
    const html = renderMine();
    expect(buttonLabels(html)).toEqual(["Mark returned"]);
    expect(html).toContain('aria-label="Mark returned: Cordless drill, 2026-12-20 to 2026-12-24"');
    expect(html).not.toContain(LOAN.id);
  });

  it("describes the return group with its question, on both views", () => {
    for (const html of [
      renderMine({ confirm: { id: LOAN.id, action: "return" } }),
      renderIncoming({
        state: { kind: "ready", requests: [{ ...PENDING, status: "approved" }] },
        confirm: { id: PENDING.id, action: "return" },
      }),
    ]) {
      const describedBy = /<div[^>]*role="group"[^>]*aria-describedby="([^"]+)"/.exec(html)?.[1];
      expect(describedBy).toBeTruthy();
      const question = new RegExp(`<p id="${describedBy}">([\\s\\S]*?)</p>`).exec(html)?.[1] ?? "";
      expect(text(question)).toMatch(/^Mark “Cordless drill” \(.+\) as returned\? This ends the loan and can't be undone\.$/);
      expect(html).toMatch(/<li id="[^"]+" class="request-card" tabindex="-1">/);
    }
  });

  it("does not open a return confirmation for a decline of the same id", () => {
    expect(buttonLabels(renderMine({ confirm: { id: LOAN.id, action: "decline" } }))).toEqual(["Mark returned"]);
  });
});

describe("latest overdue reminder", () => {
  const reminded = { ...LOAN, lastReminderAt: NOW - 51 * HOUR };

  it("tells the borrower how long ago, with the UTC date and time alongside", () => {
    const html = renderMine({ state: { kind: "ready", requests: [reminded] }, now: NOW });
    expect(html).toContain('<p class="reminder-note">');
    expect(text(html)).toContain("Reminder recorded 2 days ago (2026-12-26 09:00 UTC).");
    expect(html).toContain('<time dateTime="2026-12-26T09:00:00.000Z">');
  });

  it("tells the owner the reminder went to the borrower", () => {
    const html = renderIncoming({
      state: { kind: "ready", requests: [{ ...PENDING, ...reminded, borrowerRef: "Neighbour 0A1B2C3" }] },
      now: NOW,
    });
    expect(text(html)).toContain("Reminder to the borrower recorded 2 days ago (2026-12-26 09:00 UTC).");
  });

  it("shows the UTC time alone when no clock is given", () => {
    expect(text(renderMine({ state: { kind: "ready", requests: [reminded] } }))).toContain(
      "Reminder recorded on 2026-12-26 09:00 UTC.",
    );
  });

  it.each([
    ["no reminder yet", { ...LOAN, lastReminderAt: null }],
    ["an older server without the field", { ...LOAN, lastReminderAt: undefined }],
    ["a loan that is not overdue", { ...reminded, overdue: false }],
  ])("shows nothing for %s", (_label, row) => {
    expect(renderMine({ state: { kind: "ready", requests: [row] }, now: NOW })).not.toContain("Reminder");
  });

  it.each([
    [0, "just now"],
    [59_999, "just now"],
    [-5 * 60_000, "just now"],
    [60_000, "1 minute ago"],
    [59 * 60_000, "59 minutes ago"],
    [HOUR, "1 hour ago"],
    [23 * HOUR, "23 hours ago"],
    [24 * HOUR, "1 day ago"],
    [47 * HOUR, "1 day ago"],
    [48 * HOUR, "2 days ago"],
  ])("timeAgo for %i ms is %s", (elapsed, expected) => {
    expect(timeAgo(NOW - elapsed, NOW)).toBe(expected);
  });

  it("utcMinute gives the UTC date and time to the minute", () => {
    expect(utcMinute(Date.parse("2026-01-02T03:04:59.999Z"))).toBe("2026-01-02 03:04 UTC");
  });
});

describe("admin counts use singular and plural forms", () => {
  function render(state: AdminState): string {
    const props: AdminViewProps = {
      state,
      actions: { askRemove: () => undefined, cancelRemove: () => undefined, confirmRemove: noop, setTrusted: noop },
      confirmRemoveId: null,
      busyId: null,
      status: null,
      error: null,
    };
    return renderToStaticMarkup(createElement(AdminView, props));
  }
  const listing = { id: "t1", name: "Drill", category: "tools", lenderId: "u1", lenderRef: "Neighbour A", lenderTrusted: false };
  const loan = {
    id: "r1",
    toolName: "Drill",
    category: "tools",
    startDate: "2027-01-10",
    endDate: "2027-01-12",
    status: "approved",
    lenderRef: "Neighbour A",
    borrowerRef: "Neighbour B",
  };
  const lender = { id: "u1", ref: "Neighbour A", trustedLender: false };
  const list = <T,>(rows: T[]) => ({ rows, truncated: false });

  it("says 1 listing, 1 loan and 1 lender", () => {
    const html = render({ kind: "ready", listings: list([listing]), loans: list([loan]), lenders: list([lender]) });
    for (const line of ["1 listing shown.", "1 loan shown.", "1 lender shown."]) expect(html).toContain(`<p>${line}</p>`);
    expect(html).not.toMatch(/1 (listings|loans|lenders)/);
  });

  it("says 2 listings, 2 loans and 2 lenders", () => {
    const html = render({
      kind: "ready",
      listings: list([listing, { ...listing, id: "t2" }]),
      loans: list([loan, { ...loan, id: "r2" }]),
      lenders: list([lender, { ...lender, id: "u2" }]),
    });
    for (const line of ["2 listings shown.", "2 loans shown.", "2 lenders shown."]) expect(html).toContain(`<p>${line}</p>`);
  });

  it("shows no count on an empty list, only the empty message", () => {
    const html = render({ kind: "ready", listings: list([]), loans: list([]), lenders: list([]) });
    expect(html).not.toContain("shown.");
    expect(html).toContain("There are no active listings.");
  });

  it.each([
    [0, "0 listings shown."],
    [1, "1 listing shown."],
    [200, "200 listings shown."],
  ])("shownCount(%i) is %s", (count, expected) => {
    expect(shownCount(count, "listing", "listings")).toBe(expected);
  });
});

describe("a load error offers Try again", () => {
  const views: [string, string][] = [
    ["public list", renderToStaticMarkup(createElement(PublicToolsView, { state: { kind: "error" } }))],
    [
      "browse",
      renderToStaticMarkup(createElement(ToolListView, { state: { kind: "error" }, category: "", onCategoryChange: () => undefined })),
    ],
    [
      "my listings",
      renderToStaticMarkup(
        createElement(MyListingsView, {
          state: { kind: "error" },
          actions: {
            create: async () => false,
            startEdit: () => undefined,
            cancelEdit: () => undefined,
            save: async () => false,
            askRemove: () => undefined,
            cancelRemove: () => undefined,
            confirmRemove: noop,
          },
          editingId: null,
          confirmRemoveId: null,
          busy: false,
          status: null,
          formError: null,
          listError: null,
        }),
      ),
    ],
    [
      "request form",
      renderToStaticMarkup(
        createElement(RequestFormView, { state: { kind: "error" }, busy: false, error: null, sent: false, onSubmit: async () => false }),
      ),
    ],
    ["my requests", renderMine({ state: { kind: "error" } })],
    ["incoming requests", renderIncoming({ state: { kind: "error" } })],
  ];

  it.each(views)("%s: keeps the alert and adds one Try again button", (_name, html) => {
    expect(html).toMatch(/<p role="alert">Could not load [^<]+<\/p><button type="button" class="btn btn-secondary">Try again<\/button>/);
    expect(buttonLabels(html).filter((label) => label === "Try again")).toHaveLength(1);
  });

  it("offers no Try again when the app is not configured", () => {
    expect(renderToStaticMarkup(createElement(PublicToolsView, { state: { kind: "unavailable" } }))).not.toContain("Try again");
    expect(renderMine({ state: { kind: "unavailable" } })).not.toContain("Try again");
  });
});

describe("empty lists say what to do next", () => {
  it("Browse tools points to My listings when nothing is listed", () => {
    const html = renderToStaticMarkup(
      createElement(ToolListView, { state: { kind: "ready", tools: [] }, category: "", onCategoryChange: () => undefined }),
    );
    expect(html).toMatch(/role="status"[^>]*>No tools are listed yet\. Check back soon, or share one of yours from <a href="\/my-listings">My listings<\/a>\./);
  });

  it("Browse tools suggests All categories when a category is empty", () => {
    const html = renderToStaticMarkup(
      createElement(ToolListView, { state: { kind: "ready", tools: [] }, category: "garden", onCategoryChange: () => undefined }),
    );
    expect(html).toContain("No tools in this category right now. Choose All categories to see every tool.");
  });

  it("Incoming requests points to My listings", () => {
    const html = renderIncoming({ state: { kind: "ready", requests: [] } });
    expect(html).toContain('<a href="/my-listings">My listings</a>');
  });
});

describe("form hints repeat the server's limits", () => {
  it("the listing form limits the name to 80 and the description to 500 characters", () => {
    const html = renderToStaticMarkup(
      createElement(ListingForm, {
        idPrefix: "new-listing",
        mode: "create",
        initial: EMPTY_LISTING,
        busy: false,
        error: null,
        onSubmit: async () => true,
      }),
    );
    expect(html).toMatch(/<input[^>]*id="new-listing-name"[^>]*maxLength="80"/);
    expect(html).toMatch(/<textarea[^>]*id="new-listing-description"[^>]*maxLength="500"/);
  });

  it("the date pickers start today (UTC), up to 90 days ahead, and end within a 14 day loan", () => {
    const html = renderToStaticMarkup(
      createElement(RequestFormView, {
        state: { kind: "ready", tool: { name: "Drill", category: "tools" } },
        busy: false,
        error: null,
        sent: false,
        onSubmit: async () => false,
        today: "2026-12-28",
      }),
    );
    expect(html).toMatch(/<input[^>]*id="request-start"[^>]*min="2026-12-28"[^>]*max="2027-03-28"/);
    expect(html).toMatch(/<input[^>]*id="request-end"[^>]*min="2026-12-28"[^>]*max="2027-04-10"/);
  });

  it("the end date follows a chosen start", () => {
    expect(dateBounds("2026-12-28", "2027-01-10")).toEqual({
      startMin: "2026-12-28",
      startMax: "2027-03-28",
      endMin: "2027-01-10",
      endMax: "2027-01-23",
    });
    expect(dateBounds("2026-12-28", "not a date").endMin).toBe("2026-12-28");
  });

  it("the date pickers have no bounds without a clock", () => {
    const html = renderToStaticMarkup(
      createElement(RequestFormView, {
        state: { kind: "ready", tool: { name: "Drill", category: "tools" } },
        busy: false,
        error: null,
        sent: false,
        onSubmit: async () => false,
      }),
    );
    expect(html).not.toMatch(/<input[^>]*id="request-start"[^>]*min=/);
  });
});
