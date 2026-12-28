import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  MyListingsView,
  type MyListingsActions,
  type MyListingsViewProps,
} from "../../features/tools/my-listings-view";
import { ToolListView, type ToolListState } from "../../features/tools/tool-list-view";

/*
 * Negative presentation tests for discovery and My listings (REQ-016-AC4,
 * REQ-017-AC2, REQ-017-AC3). Synthetic rows only; the server decides access.
 */

const DRILL = {
  id: "tools_synthetic_1",
  name: "Cordless drill",
  category: "tools",
  condition: "good",
  description: "18V with two batteries",
  available: true,
};

const PRIVATE_FIELDS = {
  ownerId: "users_synthetic_owner",
  subject: "user_synthetic_subject",
  issuer: "https://issuer.example",
  email: "owner@example.invalid",
  phone: "+000000000",
  removedAt: 1767225600001,
  status: "active",
};

const PRIVATE_VALUES = [
  "users_synthetic_owner",
  "user_synthetic_subject",
  "https://issuer.example",
  "owner@example.invalid",
  "+000000000",
  "1767225600001",
  "ownerId",
];

function renderList(state: ToolListState, category = ""): string {
  return renderToStaticMarkup(
    createElement(ToolListView, { state, category, onCategoryChange: () => undefined }),
  );
}

const noopActions: MyListingsActions = {
  create: async () => true,
  startEdit: () => undefined,
  cancelEdit: () => undefined,
  save: async () => true,
  askRemove: () => undefined,
  cancelRemove: () => undefined,
  confirmRemove: async () => undefined,
};

function renderMine(overrides: Partial<MyListingsViewProps> = {}): string {
  const props: MyListingsViewProps = {
    state: { kind: "ready", listings: [{ ...DRILL, locked: false }] },
    actions: noopActions,
    editingId: null,
    confirmRemoveId: null,
    busy: false,
    status: null,
    formError: null,
    listError: null,
    ...overrides,
  };
  return renderToStaticMarkup(createElement(MyListingsView, props));
}

describe("REQ-016-AC4, REQ-017-AC3: discovery states show no tools and no private data", () => {
  it.each(["loading", "error", "unavailable", "signed-out"] as const)(
    "the %s state renders no list and no tool names",
    (kind) => {
      const html = renderList({ kind });
      expect(html).not.toContain("<ul");
      expect(html).not.toContain("Cordless drill");
      expect(html).not.toContain("tool shown");
      expect(html).not.toContain("tools shown");
    },
  );

  it("loading and error keep the category filter, while signed-out and unavailable hide it", () => {
    for (const kind of ["loading", "error"] as const) {
      expect(renderList({ kind })).toContain("tool-category-filter");
    }
    for (const kind of ["signed-out", "unavailable"] as const) {
      expect(renderList({ kind })).not.toContain("tool-category-filter");
    }
  });

  it("renders no private field, even when rows carry owner and contact data", () => {
    const html = renderList({
      kind: "ready",
      tools: [{ ...DRILL, ...PRIVATE_FIELDS } as typeof DRILL],
    });
    for (const value of PRIVATE_VALUES) expect(html, value).not.toContain(value);
    expect(html).not.toContain("tools_synthetic_1");
  });

  it("empty with a filter does not mention any tool and has no list", () => {
    const html = renderList({ kind: "ready", tools: [] }, "kitchen");
    expect(html).toContain("No tools in this category right now.");
    expect(html).not.toContain("<ul");
    expect(html).not.toContain("shown");
  });

  it("the error state is a single alert with no technical wording", () => {
    const html = renderList({ kind: "error" });
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).not.toMatch(/undefined|null|\[object|exception|stack|UNAUTHENTICATED|USER_NOT_FOUND/i);
  });

  it("states availability in words so colour is never the only signal", () => {
    const html = renderList({
      kind: "ready",
      tools: [{ ...DRILL, available: false }],
    });
    expect(html).toContain("Not available today");
    expect(html).not.toContain(">Available today<");
  });

  it("keeps a multi-line description's line breaks via styling and does not inject markup", () => {
    const html = renderList({
      kind: "ready",
      tools: [{ ...DRILL, description: "line one\nline <b>two</b>" }],
    });
    expect(html).toContain("white-space:pre-line");
    expect(html).not.toContain("<b>two");
  });

  it("omits the description paragraph when it is empty", () => {
    const html = renderList({ kind: "ready", tools: [{ ...DRILL, description: "" }] });
    expect(html).not.toContain("white-space:pre-line");
  });
});

describe("REQ-017-AC2/AC3: My listings states show no listings and no private data", () => {
  it.each(["loading", "error", "unavailable", "signed-out"] as const)(
    "the %s state renders no list, no rows and no create form",
    (kind) => {
      const html = renderMine({ state: { kind } });
      expect(html).not.toContain("<ul");
      expect(html).not.toContain("Cordless drill");
      expect(html).not.toContain("new-listing-name");
      expect(html).not.toContain("Edit ");
      expect(html).not.toContain("Remove ");
    },
  );

  it("renders no private field, even when rows carry owner and contact data", () => {
    const html = renderMine({
      state: {
        kind: "ready",
        listings: [{ ...DRILL, ...PRIVATE_FIELDS, locked: false } as typeof DRILL & { locked: boolean }],
      },
      editingId: DRILL.id,
    });
    for (const value of PRIVATE_VALUES) expect(html, value).not.toContain(value);
  });

  it("the error state is a single alert with no technical wording", () => {
    const html = renderMine({ state: { kind: "error" } });
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).not.toMatch(/undefined|null|\[object|exception|stack|TOOL_NOT_FOUND|UNAUTHENTICATED/i);
  });

  it("shows the server's answer to a removal as an alert, next to the list that is still shown", () => {
    const html = renderMine({
      listError:
        "This listing has pending or approved requests, so it can't be removed until they are settled.",
    });
    expect(html).toMatch(/role="alert"[^>]*>This listing has pending or approved requests/);
    expect(html).toContain("Cordless drill");
  });

  it("a form error on a listing in edit mode appears once, in the edit form and not the create form", () => {
    const message = "Enter a name of 2 to 80 characters.";
    const html = renderMine({ editingId: DRILL.id, formError: message });
    expect(html.split(message)).toHaveLength(2);
    expect(html).not.toContain("new-listing-error");
  });

  it("keeps a lock explanation only for locked rows", () => {
    const html = renderMine({
      state: {
        kind: "ready",
        listings: [
          { ...DRILL, locked: false },
          { ...DRILL, id: "tools_synthetic_2", name: "Busy saw", locked: true },
        ],
      },
    });
    expect(html.match(/pending or approved requests/g)).toHaveLength(1);
    expect(html).toMatch(/<button[^>]*aria-label="Edit Cordless drill"/);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*aria-label="Edit Cordless drill"/);
    expect(html).not.toMatch(/<button[^>]*aria-label="Edit Cordless drill"[^>]*disabled/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-label="Edit Busy saw"|<button[^>]*aria-label="Edit Busy saw"[^>]*disabled/);
  });

  it("does not offer the remove confirmation unless one row is chosen", () => {
    expect(renderMine()).not.toContain("Confirm remove");
    expect(renderMine({ confirmRemoveId: "tools_synthetic_other" })).not.toContain("Confirm remove");
  });

  it("escapes markup in a listing's description and in the confirmation text", () => {
    const html = renderMine({
      state: {
        kind: "ready",
        listings: [{ ...DRILL, name: "<i>x</i>", description: "<script>1</script>", locked: false }],
      },
      confirmRemoveId: DRILL.id,
    });
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<i>x");
  });
});
