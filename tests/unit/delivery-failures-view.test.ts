import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, expectTypeOf, it } from "vitest";

import type {
  AdminDeliveryFailure,
  AdminDeliveryFailures,
  AdminWorkflowFailure,
} from "../../convex/admin";
import { AdminView, type AdminViewProps } from "../../features/admin/admin-view";
import {
  DeliveryFailuresView,
  type DeliveryFailures,
  type ExhaustedEventRow,
  type WorkflowFailureRow,
} from "../../features/admin/delivery-failures-view";
import { failureClassLabel, utcSecond } from "../../features/admin/messages";

/*
 * Presentation tests for the Delivery failures section of the admin page
 * (TASK-REVIEW-N8N). The rows are what admin:listDeliveryFailures returns; the
 * query itself, who may call it and what it returns are tested in
 * tests/admin/delivery-failures-edge.test.ts and tests/dispatch/failures-admin.test.ts.
 */

const root = resolve(__dirname, "../..");
const CREATED = Date.parse("2026-12-28T08:59:30.000Z");
const EXHAUSTED_AT = Date.parse("2026-12-28T09:42:05.000Z");

const EXHAUSTED: ExhaustedEventRow = {
  id: "notificationOutbox_synthetic_1",
  eventId: "evt_synthetic_0001",
  eventType: "borrow_request.approved",
  attemptCount: 5,
  failureCode: "HTTP_503",
  failureClass: "transient",
  createdAt: CREATED,
  exhaustedAt: EXHAUSTED_AT,
  correlationIds: ["corr-a", "corr-b"],
};

const REPORT: WorkflowFailureRow = {
  id: "automationFailures_synthetic_1",
  eventId: "evt_synthetic_0002",
  eventType: "borrow_request.declined",
  eventStatus: "sent",
  failureClass: "permanent",
  errorCode: "WRITEBACK_REJECTED",
  workflowId: "LendLoopNotify01",
  executionId: "1234",
  correlationId: "corr-c",
  receivedAt: Date.parse("2026-12-28T10:00:00.000Z"),
};

function failures(over: Partial<DeliveryFailures> = {}): DeliveryFailures {
  return {
    exhausted: { rows: [EXHAUSTED], truncated: false },
    workflowFailures: { rows: [REPORT], truncated: false },
    ...over,
  };
}

function render(state: Parameters<typeof DeliveryFailuresView>[0]["state"]): string {
  return renderToStaticMarkup(createElement(DeliveryFailuresView, { state }));
}

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

describe("Delivery failures section", () => {
  it("has its own h2 under the admin h1, and an h3 per list", () => {
    const html = render({ kind: "ready", failures: failures() });
    expect(html).toMatch(/<section[^>]*aria-labelledby="admin-failures-heading"/);
    expect(html).toContain('<h2 id="admin-failures-heading">Delivery failures</h2>');
    expect(html).toContain('<h3 id="admin-exhausted-heading">Exhausted events</h3>');
    expect(html).toContain('<h3 id="admin-reports-heading">Workflow failure reports</h3>');
    expect(html).toMatch(/<ul[^>]*aria-labelledby="admin-exhausted-heading"/);
    expect(html).toMatch(/<ul[^>]*aria-labelledby="admin-reports-heading"/);
  });

  it("shows an exhausted event's type, attempts, code and class, UTC times and ids", () => {
    const shown = text(render({ kind: "ready", failures: failures() }));
    for (const part of [
      "borrow_request.approved",
      "Attempts: 5",
      "Failure: HTTP_503 (transient)",
      "Created: 2026-12-28 08:59:30 UTC",
      "Exhausted: 2026-12-28 09:42:05 UTC",
      "Event id: evt_synthetic_0001",
      "Correlation ids: corr-a, corr-b",
    ]) {
      expect(shown).toContain(part);
    }
  });

  it("shows a failure report's event, code, class, status, ids and UTC time", () => {
    const shown = text(render({ kind: "ready", failures: failures() }));
    for (const part of [
      "borrow_request.declined",
      "Failure: WRITEBACK_REJECTED (permanent)",
      "Event status: sent",
      "Received: 2026-12-28 10:00:00 UTC",
      "Event id: evt_synthetic_0002",
      "Workflow: LendLoopNotify01",
      "Execution: 1234",
      "Correlation id: corr-c",
    ]) {
      expect(shown).toContain(part);
    }
  });

  it("says plainly when a value is missing", () => {
    const shown = text(
      render({
        kind: "ready",
        failures: failures({
          exhausted: { rows: [{ ...EXHAUSTED, failureCode: null, correlationIds: [] }], truncated: false },
          workflowFailures: {
            rows: [
              { ...REPORT, eventType: null, eventStatus: null, workflowId: null, executionId: null, correlationId: null },
            ],
            truncated: false,
          },
        }),
      }),
    );
    for (const part of [
      "Failure: no code (transient)",
      "Correlation ids: none",
      "Unknown event",
      "Event status: not in the outbox",
      "Workflow: none",
      "Execution: none",
      "Correlation id: none",
    ]) {
      expect(shown).toContain(part);
    }
  });

  it("counts each list with singular and plural forms", () => {
    expect(render({ kind: "ready", failures: failures() })).toContain("<p>1 exhausted event shown.</p>");
    expect(render({ kind: "ready", failures: failures() })).toContain("<p>1 failure report shown.</p>");
    const two = render({
      kind: "ready",
      failures: failures({
        exhausted: { rows: [EXHAUSTED, { ...EXHAUSTED, id: "o2" }], truncated: false },
        workflowFailures: { rows: [REPORT, { ...REPORT, id: "f2" }], truncated: false },
      }),
    });
    expect(two).toContain("<p>2 exhausted events shown.</p>");
    expect(two).toContain("<p>2 failure reports shown.</p>");
  });

  it("says No delivery failures. in a status when both lists are empty", () => {
    const html = render({
      kind: "ready",
      failures: { exhausted: { rows: [], truncated: false }, workflowFailures: { rows: [], truncated: false } },
    });
    expect(html).toContain('<p role="status">No delivery failures.</p>');
    expect(html).not.toContain("<h3");
    expect(html).not.toContain("<ul");
  });

  it("names the empty list when only one list has rows", () => {
    const shown = text(
      render({ kind: "ready", failures: failures({ workflowFailures: { rows: [], truncated: false } }) }),
    );
    expect(shown).toContain("No workflow failure reports.");
    expect(shown).toContain("1 exhausted event shown.");
  });

  it("says when a list was cut short at 200 rows", () => {
    const html = render({ kind: "ready", failures: failures({ exhausted: { rows: [EXHAUSTED], truncated: true } }) });
    expect(html).toContain("This list stops at 200 entries");
  });

  it("is busy and says so while loading, with no list", () => {
    const html = render({ kind: "loading" });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('<p role="status">Loading delivery failures…</p>');
    expect(html).not.toContain("<ul");
  });

  it("shows an alert and Try again when the query fails", () => {
    const html = render({ kind: "error" });
    expect(html).toContain('<p role="alert">Could not load the delivery failures. Please try again later.</p>');
    expect(html).toContain(">Try again</button>");
    expect(html).not.toContain("<ul");
  });

  it("renders no outbox or report document id", () => {
    const html = render({ kind: "ready", failures: failures() });
    expect(html).not.toContain(EXHAUSTED.id);
    expect(html).not.toContain(REPORT.id);
  });

  it("does not render a payload, recipient or lease even if a row carries one", () => {
    const leaky = { ...EXHAUSTED, payload: { recipient: { userId: "users_secret" } }, leaseToken: "lease_secret" };
    const html = render({
      kind: "ready",
      failures: failures({ exhausted: { rows: [leaky as ExhaustedEventRow], truncated: false } }),
    });
    expect(html).not.toMatch(/users_secret|lease_secret|recipient|payload/);
  });

  it("formats UTC to the second and reads an unexpected class as unknown", () => {
    expect(utcSecond(Date.parse("2026-01-02T03:04:05.999Z"))).toBe("2026-01-02 03:04:05 UTC");
    expect(failureClassLabel("transient")).toBe("transient");
    expect(failureClassLabel("<b>odd</b>")).toBe("unknown");
  });
});

describe("the admin page places the section after the other lists", () => {
  const base: AdminViewProps = {
    state: {
      kind: "ready",
      listings: { rows: [], truncated: false },
      loans: { rows: [], truncated: false },
      lenders: { rows: [], truncated: false },
    },
    actions: { askRemove: () => undefined, cancelRemove: () => undefined, confirmRemove: async () => undefined, setTrusted: async () => undefined },
    confirmRemoveId: null,
    busyId: null,
    status: null,
    error: null,
  };

  it("renders the section last when the page is ready", () => {
    const html = renderToStaticMarkup(
      createElement(AdminView, {
        ...base,
        deliveryFailures: createElement(DeliveryFailuresView, { state: { kind: "ready", failures: failures() } }),
      }),
    );
    const headings = [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(headings).toEqual(["Listings", "All loans", "Trusted lenders", "Delivery failures"]);
  });

  it("does not render the section in any other state", () => {
    for (const state of [{ kind: "loading" }, { kind: "error" }, { kind: "not-authorized" }] as const) {
      const html = renderToStaticMarkup(
        createElement(AdminView, {
          ...base,
          state,
          deliveryFailures: createElement(DeliveryFailuresView, { state: { kind: "ready", failures: failures() } }),
        }),
      );
      expect(html, state.kind).not.toContain("Delivery failures");
    }
  });

  it("the page mounts the section, and so its query, only for a ready admin view", () => {
    const source = readFileSync(resolve(root, "features/admin/admin-page.tsx"), "utf8");
    expect(source).toMatch(/deliveryFailures=\{state\.kind === "ready" \? <DeliveryFailuresSection \/> : null\}/);
  });
});

/*
 * The view keeps its own copy of the response types, so the web bundle does not
 * depend on server code. These checks run in `npm run typecheck` (expectTypeOf does
 * nothing at run time): what the server returns must fit the view's types, and the
 * rows must have the same fields, so a field added or removed on either side fails
 * the typecheck instead of drifting silently.
 */
describe("the view's types match admin:listDeliveryFailures", () => {
  it("accepts what the server returns", () => {
    expectTypeOf<AdminDeliveryFailures>().toExtend<DeliveryFailures>();
    expectTypeOf<AdminDeliveryFailure>().toExtend<ExhaustedEventRow>();
    expectTypeOf<AdminWorkflowFailure>().toExtend<WorkflowFailureRow>();
  });

  it("has the same row fields as the server", () => {
    expectTypeOf<keyof ExhaustedEventRow>().toEqualTypeOf<keyof AdminDeliveryFailure>();
    expectTypeOf<keyof WorkflowFailureRow>().toEqualTypeOf<keyof AdminWorkflowFailure>();
    expectTypeOf<keyof DeliveryFailures>().toEqualTypeOf<keyof AdminDeliveryFailures>();
  });
});
