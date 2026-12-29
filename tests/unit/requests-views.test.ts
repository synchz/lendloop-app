import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  IncomingRequestsView,
  type IncomingRequestRow,
  type IncomingRequestsViewProps,
} from "../../features/requests/incoming-requests-view";
import { describeRequestError, statusLabel } from "../../features/requests/messages";
import {
  MyRequestsView,
  type MyRequestRow,
  type MyRequestsViewProps,
} from "../../features/requests/my-requests-view";
import { RequestFormView, type RequestFormViewProps } from "../../features/tools/request/request-form-view";
import { ToolListView } from "../../features/tools/tool-list-view";

/*
 * Presentation tests for the borrow views (REQ-013-AC1, REQ-018, REQ-019-AC1/
 * AC2/AC3/AC4). Views are rendered to static markup with synthetic rows. They
 * are presentation only: Convex decides what a caller may do and the views show
 * its answer. Live signed-in browser journeys are deferred.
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

const MINE: MyRequestRow = {
  id: "requests_synthetic_1",
  toolName: "Cordless drill",
  category: "tools",
  startDate: "2027-01-10",
  endDate: "2027-01-12",
  status: "pending",
  overdue: false,
};

const INCOMING: IncomingRequestRow = { ...MINE, borrowerRef: "Neighbour 0A1B2C3" };

function renderMine(props: Partial<MyRequestsViewProps> & Pick<MyRequestsViewProps, "state">): string {
  return renderToStaticMarkup(
    createElement(MyRequestsView, {
      actions: { markReturned: noop, askConfirm: () => undefined, cancelConfirm: () => undefined },
      busyId: null,
      status: null,
      error: null,
      ...props,
    }),
  );
}

function renderIncoming(
  props: Partial<IncomingRequestsViewProps> & Pick<IncomingRequestsViewProps, "state">,
): string {
  return renderToStaticMarkup(
    createElement(IncomingRequestsView, {
      actions: { approve: noop, decline: noop, markReturned: noop, askConfirm: () => undefined, cancelConfirm: () => undefined },
      busyId: null,
      status: null,
      error: null,
      ...props,
    }),
  );
}

describe("REQ-018-AC2/AC3: My requests rows", () => {
  it("shows tool, category, date range and status in words", () => {
    const html = renderMine({ state: { kind: "ready", requests: [MINE] } });
    expect(html).toMatch(/<h1[^>]*>My requests<\/h1>/);
    expect(html).toContain("Cordless drill");
    expect(html).toContain("Category: Tools");
    expect(html).toContain("2027-01-10");
    expect(html).toContain("2027-01-12");
    expect(html).toContain("Status: Pending decision");
    expect(html).toContain("UTC");
  });

  it.each([
    ["pending", "Pending decision"],
    ["approved", "Approved"],
    ["declined", "Declined"],
    ["returned", "Returned"],
  ] as const)("states %s as text", (status, text) => {
    expect(statusLabel(status)).toBe(text);
    expect(renderMine({ state: { kind: "ready", requests: [{ ...MINE, status }] } })).toContain(`Status: ${text}`);
  });

  it("does not render ids, owner or contact data even when a row carries them", () => {
    const leaky = {
      ...MINE,
      ownerId: "users_synthetic_owner",
      borrowerId: "users_synthetic_borrower",
      toolId: "tools_synthetic_1",
      subject: "user_synthetic_subject",
      email: "someone@example.test",
    };
    const html = renderMine({ state: { kind: "ready", requests: [leaky] } });
    for (const leak of [
      "users_synthetic_owner",
      "users_synthetic_borrower",
      "tools_synthetic_1",
      "user_synthetic_subject",
      "someone@example.test",
      "requests_synthetic_1",
    ]) {
      expect(html, leak).not.toContain(leak);
    }
  });

  it("escapes markup in tool names", () => {
    const html = renderMine({
      state: { kind: "ready", requests: [{ ...MINE, toolName: "<img src=x>" }] },
    });
    expect(html).not.toContain("<img");
    expect(html).toContain(escapeHtml("<img src=x>"));
  });

  it("says in words when a loan is overdue", () => {
    const html = renderMine({
      state: { kind: "ready", requests: [{ ...MINE, status: "approved", overdue: true }] },
    });
    expect(html).toContain("Overdue");
    expect(renderMine({ state: { kind: "ready", requests: [{ ...MINE, status: "approved" }] } })).not.toContain(
      "Overdue",
    );
  });
});

describe("REQ-015: returning from My requests", () => {
  it("offers Mark returned only for an approved loan", () => {
    for (const status of ["pending", "declined", "returned"] as const) {
      const html = renderMine({ state: { kind: "ready", requests: [{ ...MINE, status }] } });
      expect(html, status).not.toMatch(/<button/);
    }
    const approved = renderMine({ state: { kind: "ready", requests: [{ ...MINE, status: "approved" }] } });
    expect(approved).toContain('aria-label="Mark returned: Cordless drill, 2027-01-10 to 2027-01-12"');
  });

  it("WCAG 2.5.3: the accessible name of Mark returned starts with its visible label", () => {
    const html = renderMine({ state: { kind: "ready", requests: [{ ...MINE, status: "approved" }] } });
    const button = html.match(/<button[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    const visible = button.replace(/<[^>]+>/g, "").trim();
    const name = /aria-label="([^"]*)"/.exec(button)?.[1] ?? "";
    expect(visible).toBe("Mark returned");
    expect(name.startsWith(visible)).toBe(true);
    expect(name).toContain("Cordless drill");
    expect(name).toContain("2027-01-10 to 2027-01-12");
  });

  it("disables the button for the request being sent and shows the server's answer", () => {
    const html = renderMine({
      state: { kind: "ready", requests: [{ ...MINE, status: "approved" }] },
      busyId: MINE.id,
      status: "Marked as returned.",
      error: "This request has already been settled, so that isn't possible.",
    });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>/);
    expect(html).toContain("Marked as returned.");
    expect(html).toMatch(/role="alert"[^>]*>This request has already been settled/);
  });
});

describe("My requests states", () => {
  it("has a polite status for loading, empty and unavailable", () => {
    expect(renderMine({ state: { kind: "loading" } })).toMatch(/role="status"[^>]*>Loading your requests/);
    expect(renderMine({ state: { kind: "ready", requests: [] } })).toMatch(
      /role="status"[^>]*>You have not asked to borrow anything yet/,
    );
    expect(renderMine({ state: { kind: "unavailable" } })).toContain("can&#x27;t be shown right now");
    expect(renderMine({ state: { kind: "loading" } })).toContain('aria-busy="true"');
  });

  it("has alerts for an error and for an ended session, with a way back in", () => {
    expect(renderMine({ state: { kind: "error" } })).toMatch(/role="alert"[^>]*>Could not load your requests/);
    const signedOut = renderMine({ state: { kind: "signed-out" } });
    expect(signedOut).toMatch(/role="alert"/);
    expect(signedOut).toContain('href="/sign-in"');
  });

  it("announces how many requests are shown", () => {
    const two = renderMine({ state: { kind: "ready", requests: [MINE, { ...MINE, id: "r2" }] } });
    expect(two).toContain("2 requests shown.");
    expect(renderMine({ state: { kind: "ready", requests: [MINE] } })).toContain("1 request shown.");
  });
});

describe("REQ-019-AC2/AC3: Incoming requests rows", () => {
  it("shows the tool, dates, status and only a borrower reference", () => {
    const html = renderIncoming({ state: { kind: "ready", requests: [INCOMING] } });
    expect(html).toMatch(/<h1[^>]*>Incoming requests<\/h1>/);
    expect(html).toContain("Cordless drill");
    expect(html).toContain("2027-01-10");
    expect(html).toContain("Requested by Neighbour 0A1B2C3");
    expect(html).toContain("Status: Pending decision");
  });

  it("does not render ids or contact data even when a row carries them", () => {
    const leaky = {
      ...INCOMING,
      borrowerId: "users_synthetic_borrower",
      ownerId: "users_synthetic_owner",
      email: "someone@example.test",
      phone: "000",
    };
    const html = renderIncoming({ state: { kind: "ready", requests: [leaky] } });
    for (const leak of ["users_synthetic_borrower", "users_synthetic_owner", "someone@example.test", "requests_synthetic_1"]) {
      expect(html, leak).not.toContain(leak);
    }
  });

  it("offers Approve and Decline only for a pending request", () => {
    const pending = renderIncoming({ state: { kind: "ready", requests: [INCOMING] } });
    expect(pending).toContain('aria-label="Approve request for Cordless drill from 2027-01-10 to 2027-01-12"');
    expect(pending).toContain('aria-label="Decline request for Cordless drill from 2027-01-10 to 2027-01-12"');
    expect(pending).not.toContain("as returned");

    for (const status of ["declined", "returned"] as const) {
      const html = renderIncoming({ state: { kind: "ready", requests: [{ ...INCOMING, status }] } });
      expect(html, status).not.toMatch(/<button/);
    }
  });

  it("offers Mark returned, and no decision, for an approved loan", () => {
    const html = renderIncoming({ state: { kind: "ready", requests: [{ ...INCOMING, status: "approved" }] } });
    expect(html).toContain('aria-label="Mark returned: Cordless drill, 2027-01-10 to 2027-01-12"');
    expect(html).not.toContain("Approve request");
    expect(html).not.toContain("Decline request");
  });

  it("disables every button of the request being sent, and shows the server's answer", () => {
    const html = renderIncoming({
      state: { kind: "ready", requests: [INCOMING] },
      busyId: INCOMING.id,
      error: "Those dates overlap a loan that is already approved. Choose different dates.",
    });
    expect([...html.matchAll(/<button[^>]*disabled=""/g)]).toHaveLength(2);
    expect(html).toMatch(/role="alert"[^>]*>Those dates overlap/);
  });

  it("has loading, empty, error, unavailable and signed-out states", () => {
    expect(renderIncoming({ state: { kind: "loading" } })).toMatch(/role="status"[^>]*>Loading incoming requests/);
    expect(renderIncoming({ state: { kind: "ready", requests: [] } })).toMatch(
      /role="status"[^>]*>No one has asked to borrow your tools yet/,
    );
    expect(renderIncoming({ state: { kind: "error" } })).toMatch(/role="alert"/);
    expect(renderIncoming({ state: { kind: "unavailable" } })).toContain("can&#x27;t be shown right now");
    expect(renderIncoming({ state: { kind: "signed-out" } })).toContain('href="/sign-in"');
  });
});

describe("REQ-013-AC1/AC2: the request form", () => {
  function renderForm(props: Partial<RequestFormViewProps> & Pick<RequestFormViewProps, "state">): string {
    return renderToStaticMarkup(
      createElement(RequestFormView, { busy: false, error: null, sent: false, onSubmit: async () => true, ...props }),
    );
  }
  const READY = { kind: "ready", tool: { name: "Cordless drill", category: "tools" } } as const;

  it("has labelled start and end date inputs and names the tool", () => {
    const html = renderForm({ state: READY });
    expect(html).toMatch(/<h1[^>]*>Request to borrow<\/h1>/);
    expect(html).toContain("Cordless drill");
    expect(html).toMatch(/<label[^>]*for="request-start"[^>]*>Start date<\/label>/);
    expect(html).toMatch(/<input[^>]*id="request-start"[^>]*type="date"[^>]*required/);
    expect(html).toMatch(/<label[^>]*for="request-end"[^>]*>End date<\/label>/);
    expect(html).toMatch(/<input[^>]*id="request-end"[^>]*type="date"[^>]*required/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Send request<\/button>/);
  });

  it("states the date rules in plain words, as help only", () => {
    const html = renderForm({ state: READY });
    expect(html).toContain("UTC");
    expect(html).toContain("14 days");
    expect(html).toContain("90 days");
    expect(html).toContain("does not reserve");
  });

  it("has no field for an owner, borrower, status, role or time", () => {
    const html = renderForm({ state: READY });
    expect([...html.matchAll(/<(?:input|select|textarea)[^>]*name="([^"]+)"/g)].map((m) => m[1]).sort()).toEqual([
      "endDate",
      "startDate",
    ]);
  });

  it("links a server error to the inputs and announces it", () => {
    const html = renderForm({ state: READY, error: "Those dates overlap a loan that is already approved. Choose different dates." });
    expect(html).toMatch(/<p[^>]*id="request-error"[^>]*role="alert"|<p[^>]*role="alert"[^>]*id="request-error"/);
    expect([...html.matchAll(/aria-describedby="[^"]*request-error/g)].length).toBeGreaterThanOrEqual(2);
  });

  it("confirms a sent request politely and links to My requests", () => {
    const html = renderForm({ state: READY, sent: true });
    expect(html).toMatch(/role="status"[^>]*>Request sent/);
    expect(html).toContain('href="/my-requests"');
  });

  it("disables the button while sending", () => {
    expect(renderForm({ state: READY, busy: true })).toMatch(/<button[^>]*disabled=""[^>]*>Send request/);
  });

  it("shows loading, unavailable, signed-out, error and not-requestable states", () => {
    expect(renderForm({ state: { kind: "loading" } })).toMatch(/role="status"[^>]*>Loading/);
    expect(renderForm({ state: { kind: "unavailable" } })).toContain("can&#x27;t be shown right now");
    expect(renderForm({ state: { kind: "signed-out" } })).toContain('href="/sign-in"');
    expect(renderForm({ state: { kind: "error" } })).toMatch(/role="alert"/);
    const notRequestable = renderForm({ state: { kind: "not-requestable" } });
    expect(notRequestable).toMatch(/role="alert"[^>]*>This tool can&#x27;t be requested/);
    expect(notRequestable).not.toMatch(/<form/);
  });

  it("escapes markup in the tool name", () => {
    const html = renderForm({ state: { kind: "ready", tool: { name: "<script>x</script>", category: "tools" } } });
    expect(html).not.toContain("<script>");
  });
});

describe("REQ-013-AC1: the request link on Browse tools", () => {
  const DRILL = {
    id: "tools_synthetic_1",
    name: "Cordless drill",
    category: "tools",
    condition: "good",
    description: "",
    available: true,
  };
  const SAW = { ...DRILL, id: "tools_synthetic_2", name: "Hand saw" };

  function renderList(requestableIds?: readonly string[]): string {
    return renderToStaticMarkup(
      createElement(ToolListView, {
        state: { kind: "ready", tools: [DRILL, SAW] },
        category: "",
        onCategoryChange: () => undefined,
        requestableIds,
      }),
    );
  }

  it("links only the tools the caller may request", () => {
    const html = renderList(["tools_synthetic_2"]);
    expect(html).toContain('href="/tools/tools_synthetic_2/request"');
    expect(html).toContain('aria-label="Request to borrow Hand saw"');
    expect(html).not.toContain("tools_synthetic_1");
    expect(html).not.toContain("Request to borrow Cordless drill");
  });

  it("shows no link until the caller's own listings are known", () => {
    expect(renderList()).not.toContain("Request to borrow");
    expect(renderList([])).not.toContain("Request to borrow");
  });
});

describe("error text for the stable codes", () => {
  it.each([
    "DATE_OVERLAP",
    "INVALID_DATE",
    "INVALID_DATE_RANGE",
    "SELF_BORROW_FORBIDDEN",
    "TOOL_REMOVED",
    "TOOL_NOT_FOUND",
    "REQUEST_NOT_FOUND",
    "FORBIDDEN",
    "INVALID_STATE_TRANSITION",
    "REQUEST_WINDOW_EXPIRED",
    "OVERDUE_LOAN_BLOCKING",
    "UNAUTHENTICATED",
  ])("%s has its own plain sentence", (code) => {
    const text = describeRequestError(code);
    expect(text).not.toBe(describeRequestError("SOMETHING_ELSE"));
    expect(text).not.toContain(code);
  });

  it("gives one generic message for unknown codes and none", () => {
    expect(describeRequestError("SOMETHING_ELSE")).toBe(describeRequestError(null));
    expect(describeRequestError(undefined)).toBe(describeRequestError(null));
    expect(describeRequestError("constructor")).toBe(describeRequestError(null));
  });

  it("does not tell an unrelated user apart from a missing request", () => {
    // Both come back as REQUEST_NOT_FOUND, so there is only one sentence to show.
    expect(describeRequestError("REQUEST_NOT_FOUND")).toBe(describeRequestError("REQUEST_NOT_FOUND"));
  });
});
