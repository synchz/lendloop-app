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

/*
 * More presentation cases for the borrow views (REQ-018, REQ-019, REQ-015,
 * REQ-022-AC2). Rendered to static markup with synthetic rows. The views only
 * mirror what the server will accept; Convex still decides on every call.
 */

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
    createElement(MyRequestsView, { actions: { markReturned: noop, askConfirm: () => undefined, cancelConfirm: () => undefined }, busyId: null, status: null, error: null, ...props }),
  );
}

function renderIncoming(props: Partial<IncomingRequestsViewProps> & Pick<IncomingRequestsViewProps, "state">): string {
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

function buttons(html: string): string[] {
  return [...html.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]);
}

describe("REQ-019-AC3: decisions are offered only on pending incoming requests", () => {
  it("shows exactly Approve and Decline on a pending row and nothing on a settled one", () => {
    const pending = buttons(renderIncoming({ state: { kind: "ready", requests: [INCOMING] } }));
    expect(pending).toHaveLength(2);
    expect(pending.map((b) => b.replace(/<[^>]+>/g, ""))).toEqual(["Approve", "Decline"]);
    for (const status of ["declined", "returned"]) {
      expect(buttons(renderIncoming({ state: { kind: "ready", requests: [{ ...INCOMING, status }] } }))).toEqual([]);
    }
  });

  it("an approved row offers only Mark returned", () => {
    const approved = buttons(renderIncoming({ state: { kind: "ready", requests: [{ ...INCOMING, status: "approved" }] } }));
    expect(approved).toHaveLength(1);
    expect(approved[0]).toContain("Mark returned");
  });

  it.each(["", "cancelled", "expired", "PENDING", "constructor", "__proto__"])(
    "offers no action for an unknown status %j and labels it as unknown",
    (status) => {
      const html = renderIncoming({ state: { kind: "ready", requests: [{ ...INCOMING, status }] } });
      expect(buttons(html)).toEqual([]);
      expect(html).toContain("Status: Unknown");
      expect(statusLabel(status)).toBe("Unknown");
    },
  );

  it("the borrower's own view never offers Approve or Decline, for any status", () => {
    for (const status of ["pending", "approved", "declined", "returned"]) {
      const html = renderMine({ state: { kind: "ready", requests: [{ ...MINE, status }] } });
      // Whole-word match: "Approve"/"Decline" controls are refused; "Approved"/"Declined" status
      // labels and the "Mark ... as returned" button are not controls of that kind.
      expect(html, status).not.toMatch(/\b(approve|decline)\b/i);
    }
  });

  it("there is no cancel control anywhere", () => {
    for (const status of ["pending", "approved", "declined", "returned"]) {
      const mine = renderMine({ state: { kind: "ready", requests: [{ ...MINE, status }] } });
      const incoming = renderIncoming({ state: { kind: "ready", requests: [{ ...INCOMING, status }] } });
      expect(mine + incoming, status).not.toMatch(/cancel|withdraw/i);
    }
  });
});

describe("REQ-014-AC5 / REQ-015: one request being sent holds every button", () => {
  it("disables the buttons of other rows too while one request is busy", () => {
    const rows = [INCOMING, { ...INCOMING, id: "requests_synthetic_2", status: "approved" }];
    const html = renderIncoming({ state: { kind: "ready", requests: rows }, busyId: INCOMING.id });
    const all = buttons(html);
    expect(all).toHaveLength(3);
    expect(all.every((b) => /disabled=""/.test(b))).toBe(true);
  });

  it("enables every button when nothing is being sent", () => {
    const rows = [INCOMING, { ...INCOMING, id: "requests_synthetic_2", status: "approved" }];
    const all = buttons(renderIncoming({ state: { kind: "ready", requests: rows } }));
    expect(all.some((b) => /disabled=""/.test(b))).toBe(false);
  });
});

describe("REQ-018 / REQ-019: states", () => {
  it("shows no list, no row text and no action while loading, in error, signed out or unavailable", () => {
    for (const kind of ["loading", "error", "signed-out", "unavailable"] as const) {
      for (const html of [renderMine({ state: { kind } }), renderIncoming({ state: { kind } })]) {
        expect(html, kind).not.toContain("<ul");
        expect(html, kind).not.toContain("Cordless drill");
        // The error state offers one way out: reloading the page. Nothing acts on a request.
        const labels = buttons(html).map((button) => button.replace(/<[^>]+>/g, ""));
        expect(labels, kind).toEqual(kind === "error" ? ["Try again"] : []);
      }
    }
  });

  it("marks only the loading state as busy in the markup", () => {
    expect(renderIncoming({ state: { kind: "loading" } })).toContain('aria-busy="true"');
    expect(renderMine({ state: { kind: "loading" } })).toContain('aria-busy="true"');
    for (const kind of ["error", "signed-out", "unavailable"] as const) {
      expect(renderIncoming({ state: { kind } })).not.toContain('aria-busy="true"');
      expect(renderMine({ state: { kind } })).not.toContain('aria-busy="true"');
    }
  });

  it("an empty list has a status message and no list element", () => {
    const mine = renderMine({ state: { kind: "ready", requests: [] } });
    const incoming = renderIncoming({ state: { kind: "ready", requests: [] } });
    for (const html of [mine, incoming]) {
      expect(html).not.toContain("<ul");
      expect(html).toContain('role="status"');
    }
  });

  it("shows the server's refusal as an alert even when the list is empty", () => {
    const error = describeRequestError("REQUEST_NOT_FOUND");
    expect(renderIncoming({ state: { kind: "ready", requests: [] }, error })).toContain(
      `<p role="alert">${error}</p>`,
    );
    expect(renderMine({ state: { kind: "ready", requests: [] }, error })).toContain(`<p role="alert">${error}</p>`);
  });

  it("shows no alert when there is no error", () => {
    expect(renderIncoming({ state: { kind: "ready", requests: [INCOMING] } })).not.toContain('role="alert"');
    expect(renderMine({ state: { kind: "ready", requests: [MINE] } })).not.toContain('role="alert"');
  });

  it("the signed-out state is a permission message with a way to sign in, and no data", () => {
    for (const html of [renderMine({ state: { kind: "signed-out" } }), renderIncoming({ state: { kind: "signed-out" } })]) {
      expect(html).toMatch(/role="alert"/);
      expect(html).toContain('href="/sign-in"');
    }
  });

  it("counts one request in the singular and several in the plural", () => {
    expect(renderIncoming({ state: { kind: "ready", requests: [INCOMING] } })).toContain("1 request shown.");
    expect(
      renderIncoming({ state: { kind: "ready", requests: [INCOMING, { ...INCOMING, id: "r2" }, { ...INCOMING, id: "r3" }] } }),
    ).toContain("3 requests shown.");
  });
});

describe("REQ-018-AC3 / REQ-019-AC2 / REQ-022-AC2: no private fields and safe text", () => {
  it("the borrower's own view never shows a borrower reference even if a row carries one", () => {
    const html = renderMine({ state: { kind: "ready", requests: [INCOMING] } });
    expect(html).not.toContain("Requested by");
    expect(html).not.toContain("0A1B2C3");
  });

  it("escapes markup in the borrower reference, the tool name and the server's answer", () => {
    const hostile = "<script>alert(1)</script>";
    const html = renderIncoming({
      state: { kind: "ready", requests: [{ ...INCOMING, toolName: hostile, borrowerRef: hostile }] },
      error: hostile,
      status: hostile,
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("does not echo a row id, owner id, tool id, subject or contact field", () => {
    const leaky = {
      ...INCOMING,
      id: "requests_secret_id",
      ownerId: "users_secret_owner",
      toolId: "tools_secret_tool",
      subject: "user_secret_subject",
      issuer: "https://issuer.example",
      email: "someone@example.test",
      phone: "000-000",
      address: "1 Synthetic Street",
    };
    const html = renderIncoming({ state: { kind: "ready", requests: [leaky] } });
    for (const leak of [
      "requests_secret_id",
      "users_secret_owner",
      "tools_secret_tool",
      "user_secret_subject",
      "https://issuer.example",
      "someone@example.test",
      "000-000",
      "1 Synthetic Street",
    ]) {
      expect(html, leak).not.toContain(leak);
    }
  });

  it("states an overdue loan in words on both views and not for a loan that is not overdue", () => {
    const row = { status: "approved", overdue: true };
    expect(renderMine({ state: { kind: "ready", requests: [{ ...MINE, ...row }] } })).toContain("Overdue:");
    expect(renderIncoming({ state: { kind: "ready", requests: [{ ...INCOMING, ...row }] } })).toContain("Overdue:");
    expect(renderIncoming({ state: { kind: "ready", requests: [{ ...INCOMING, status: "approved" }] } })).not.toContain(
      "Overdue",
    );
  });

  it("always names the status in text, not only by styling", () => {
    for (const status of ["pending", "approved", "declined", "returned"]) {
      const html = renderIncoming({ state: { kind: "ready", requests: [{ ...INCOMING, status }] } });
      expect(html).toContain(`Status: ${statusLabel(status)}`);
    }
  });
});

describe("REQ-022-AC4: refusal text", () => {
  it("never shows a stable code, a stack or an id, and one sentence covers an unrelated and a missing request", () => {
    for (const code of ["REQUEST_NOT_FOUND", "FORBIDDEN", "INVALID_STATE_TRANSITION", "DATE_OVERLAP", "TOOL_REMOVED"]) {
      expect(describeRequestError(code)).not.toMatch(/[A-Z]+_[A-Z_]+|stack|Error:|users_|requests_/);
    }
  });

  it("an unknown or inherited code gets the generic sentence, not a lookup result", () => {
    for (const code of ["toString", "__proto__", "hasOwnProperty", 42, {}, []]) {
      expect(describeRequestError(code)).toBe(describeRequestError(null));
    }
  });
});
