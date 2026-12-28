import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { describeToolError, errorCodeOf } from "../../features/tools/messages";
import {
  MyListingsView,
  type MyListingsActions,
  type MyListingsViewProps,
} from "../../features/tools/my-listings-view";
import { ToolListView, type ToolListState } from "../../features/tools/tool-list-view";

/*
 * Presentation tests for discovery and My listings (REQ-016-AC4, REQ-017-AC2,
 * REQ-017-AC3). Views are rendered to static markup with synthetic rows. They
 * are presentation only: the server decides what a caller may do.
 */

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

const DRILL = {
  id: "tools_synthetic_1",
  name: "Cordless drill",
  category: "tools",
  condition: "needs_repair",
  description: "18V with two batteries",
  available: true,
};

function renderList(state: ToolListState, category = ""): string {
  return renderToStaticMarkup(
    createElement(ToolListView, { state, category, onCategoryChange: () => undefined }),
  );
}

describe("REQ-016-AC1/AC4: discovery rows", () => {
  it("shows name, category, condition, description and availability", () => {
    const html = renderList({ kind: "ready", tools: [DRILL] });
    expect(html).toContain("Cordless drill");
    expect(html).toContain("Category: Tools");
    expect(html).toContain("Condition: Needs repair");
    expect(html).toContain("18V with two batteries");
    expect(html).toContain("Available today");
    expect(html).toMatch(/<ul[^>]*>/);
  });

  it("states availability in words, for both values", () => {
    const html = renderList({
      kind: "ready",
      tools: [DRILL, { ...DRILL, id: "tools_synthetic_2", name: "Busy saw", available: false }],
    });
    expect(html).toContain("Available today");
    expect(html).toContain("Not available today");
  });

  it("does not render ids or owner data even when a row carries them", () => {
    const leaky = {
      ...DRILL,
      ownerId: "users_synthetic_owner",
      subject: "user_synthetic_subject",
      createdAt: 1767225600000,
    };
    const html = renderList({ kind: "ready", tools: [leaky] });
    for (const leak of [
      "tools_synthetic_1",
      "users_synthetic_owner",
      "user_synthetic_subject",
      "1767225600000",
      "ownerId",
    ]) {
      expect(html, leak).not.toContain(leak);
    }
  });

  it("escapes markup in names and descriptions", () => {
    const html = renderList({
      kind: "ready",
      tools: [{ ...DRILL, name: "<img src=x>", description: "<script>alert(1)</script>" }],
    });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain(escapeHtml("<img src=x>"));
  });

  it("says that availability is for today only", () => {
    for (const state of [
      { kind: "loading" },
      { kind: "ready", tools: [DRILL] },
      { kind: "error" },
    ] as const) {
      expect(renderList(state)).toContain("does not reserve a tool for a future date");
    }
  });
});

describe("REQ-016-AC3: category filter", () => {
  it("has a labelled select with an option for every category and for all", () => {
    const html = renderList({ kind: "ready", tools: [DRILL] });
    expect(html).toMatch(/<label[^>]*for="tool-category-filter"[^>]*>Category<\/label>/);
    expect(html).toMatch(/<select[^>]*id="tool-category-filter"/);
    expect(html).toContain("All categories");
    for (const category of ["tools", "electronics", "kitchen", "garden", "sports", "outdoor", "home", "other"]) {
      expect(html, category).toContain(`value="${category}"`);
    }
  });

  it("marks the chosen category as selected", () => {
    const html = renderList({ kind: "ready", tools: [] }, "garden");
    expect(html).toMatch(/<option value="garden" selected="">/);
  });

  it("announces how many tools are shown", () => {
    const one = renderList({ kind: "ready", tools: [DRILL] });
    expect(one).toMatch(/<p[^>]*role="status"[^>]*>1 tool shown/);
    const two = renderList({
      kind: "ready",
      tools: [DRILL, { ...DRILL, id: "tools_synthetic_2", name: "Saw" }],
    });
    expect(two).toContain("2 tools shown");
  });
});

describe("REQ-017-AC3: discovery states", () => {
  it("loading is announced as busy status text", () => {
    const html = renderList({ kind: "loading" });
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/role="status"[^>]*>Loading tools/);
  });

  it("empty says so, and says the filter when one is chosen", () => {
    expect(renderList({ kind: "ready", tools: [] })).toMatch(/role="status"[^>]*>No tools are listed yet/);
    const filtered = renderList({ kind: "ready", tools: [] }, "garden");
    expect(filtered).toContain("No tools in this category");
    expect(filtered).not.toContain("<ul");
  });

  it("error is an alert without technical detail", () => {
    const html = renderList({ kind: "error" });
    expect(html).toMatch(/role="alert"[^>]*>Could not load the tools/);
    expect(html).not.toMatch(/Error:|stack|convex|TOOL_NOT_FOUND/i);
  });

  it("signed-out is a permission message with a sign-in link", () => {
    const html = renderList({ kind: "signed-out" });
    expect(html).toContain("sign in");
    expect(html).toContain('href="/sign-in"');
  });

  it("unavailable explains that the list can't be shown", () => {
    const html = renderList({ kind: "unavailable" });
    expect(html).toMatch(/role="status"/);
    expect(html).toContain("can&#x27;t be shown right now");
  });
});

const noopActions: MyListingsActions = {
  create: async () => true,
  startEdit: () => undefined,
  cancelEdit: () => undefined,
  save: async () => true,
  askRemove: () => undefined,
  cancelRemove: () => undefined,
  confirmRemove: async () => undefined,
};

const MINE = { ...DRILL, locked: false };

function renderMine(overrides: Partial<MyListingsViewProps> = {}): string {
  const props: MyListingsViewProps = {
    state: { kind: "ready", listings: [MINE] },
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

describe("REQ-017-AC2: create form fields", () => {
  it("labels every input and posts only content fields", () => {
    const html = renderMine();
    for (const field of ["name", "category", "condition", "description"]) {
      expect(html, field).toMatch(new RegExp(`<label[^>]*for="new-listing-${field}"`));
      expect(html, field).toMatch(new RegExp(`id="new-listing-${field}"[^>]*name="${field}"|name="${field}"[^>]*id="new-listing-${field}"`));
    }
    const names = [...html.matchAll(/<(?:input|select|textarea)[^>]*\bname="([^"]+)"/g)].map((m) => m[1]);
    expect(names.sort()).toEqual(["category", "condition", "description", "name"]);
  });

  it("offers the allowed categories and conditions", () => {
    const html = renderMine();
    expect(html).toContain('value="needs_repair"');
    expect(html).toContain("Needs repair");
    expect(html).toContain('value="electronics"');
  });

  it("marks the name as required", () => {
    expect(renderMine()).toMatch(/<input[^>]*id="new-listing-name"[^>]*required|<input[^>]*required[^>]*id="new-listing-name"/);
  });

  it("links a form error to the inputs and announces it", () => {
    const html = renderMine({ formError: "Enter a name of 2 to 80 characters." });
    expect(html).toMatch(/<p[^>]*id="new-listing-error"[^>]*role="alert"|<p[^>]*role="alert"[^>]*id="new-listing-error"/);
    expect(html).toMatch(/id="new-listing-name"[^>]*aria-describedby="new-listing-error"|aria-describedby="new-listing-error"[^>]*id="new-listing-name"/);
    expect(html).toContain("Enter a name of 2 to 80 characters.");
  });

  it("has no error element when there is no error", () => {
    expect(renderMine()).not.toContain("new-listing-error");
  });
});

describe("REQ-017-AC1/AC2: listing rows and actions", () => {
  it("shows own listings with named edit and remove buttons", () => {
    const html = renderMine();
    expect(html).toContain("Cordless drill");
    expect(html).toMatch(/<button[^>]*aria-label="Edit Cordless drill"[^>]*>Edit<\/button>/);
    expect(html).toMatch(/<button[^>]*aria-label="Remove Cordless drill"[^>]*>Remove<\/button>/);
    expect(html).not.toContain("tools_synthetic_1");
  });

  it("disables both actions and says why when requests are open", () => {
    const html = renderMine({ state: { kind: "ready", listings: [{ ...MINE, locked: true }] } });
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-label="Edit Cordless drill"|<button[^>]*aria-label="Edit Cordless drill"[^>]*disabled/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-label="Remove Cordless drill"|<button[^>]*aria-label="Remove Cordless drill"[^>]*disabled/);
    expect(html).toContain("pending or approved request");
  });

  it("leaves the actions enabled for an unlocked listing", () => {
    const html = renderMine();
    expect(html).not.toMatch(/<button[^>]*disabled/);
  });

  it("shows an edit form with the current values for the listing being edited", () => {
    const html = renderMine({ editingId: "tools_synthetic_1" });
    expect(html).toContain('value="Cordless drill"');
    expect(html).toContain("Save changes");
    expect(html).toContain("Cancel");
    expect(html).toMatch(/for="edit-tools_synthetic_1-name"/);
  });

  it("asks for confirmation before removing and says history is kept", () => {
    const html = renderMine({ confirmRemoveId: "tools_synthetic_1" });
    expect(html).toContain("Confirm remove");
    expect(html).toContain("Past requests are kept");
    expect(html).toMatch(/role="group"[^>]*aria-label="Confirm removal of Cordless drill"|aria-label="Confirm removal of Cordless drill"[^>]*role="group"/);
  });

  it("disables the actions while a change is being saved", () => {
    const html = renderMine({ busy: true });
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-label="Edit Cordless drill"|<button[^>]*aria-label="Edit Cordless drill"[^>]*disabled/);
  });

  it("escapes markup in names", () => {
    const html = renderMine({
      state: { kind: "ready", listings: [{ ...MINE, name: "<b>bold</b>" }] },
    });
    expect(html).not.toContain("<b>bold");
    expect(html).toContain(escapeHtml("<b>bold</b>"));
  });

  it("shows the result of an action in a status region and a list error as an alert", () => {
    const html = renderMine({ status: 'Removed "Old saw".', listError: "That listing is not available to change." });
    expect(html).toMatch(/role="status"[^>]*>Removed &quot;Old saw&quot;\./);
    expect(html).toMatch(/role="alert"[^>]*>That listing is not available to change\./);
  });

  it("always renders the status region so later messages are announced", () => {
    expect(renderMine()).toMatch(/role="status"/);
  });
});

describe("REQ-017-AC3: My listings states", () => {
  it("empty says there are no listings and still offers the create form", () => {
    const html = renderMine({ state: { kind: "ready", listings: [] } });
    expect(html).toMatch(/role="status"[^>]*>You have no listings yet/);
    expect(html).toContain("new-listing-name");
    expect(html).not.toContain("<ul");
  });

  it("loading is busy status text and shows no form", () => {
    const html = renderMine({ state: { kind: "loading" } });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Loading your listings");
    expect(html).not.toContain("new-listing-name");
  });

  it("error is an alert without technical detail", () => {
    const html = renderMine({ state: { kind: "error" } });
    expect(html).toMatch(/role="alert"[^>]*>Could not load your listings/);
    expect(html).not.toMatch(/Error:|stack|convex/i);
  });

  it("signed-out is a permission message with a sign-in link and no form", () => {
    const html = renderMine({ state: { kind: "signed-out" } });
    expect(html).toContain('href="/sign-in"');
    expect(html).not.toContain("new-listing-name");
  });

  it("unavailable explains that listings can't be shown", () => {
    const html = renderMine({ state: { kind: "unavailable" } });
    expect(html).toContain("can&#x27;t be shown right now");
  });

  it("has one top-level heading", () => {
    expect(renderMine().match(/<h1[ >]/g)).toHaveLength(1);
    expect(renderList({ kind: "ready", tools: [] }).match(/<h1[ >]/g)).toHaveLength(1);
  });
});

describe("error messages", () => {
  it.each([
    "UNAUTHENTICATED",
    "USER_NOT_FOUND",
    "TOOL_NOT_FOUND",
    "LISTING_LOCKED_BY_REQUESTS",
    "LISTING_HAS_OPEN_REQUESTS",
    "INVALID_TOOL_NAME",
    "INVALID_TOOL_DESCRIPTION",
  ])("has a plain message for %s that does not repeat the code", (code) => {
    const message = describeToolError(code);
    expect(message.length).toBeGreaterThan(10);
    expect(message).not.toContain(code);
  });

  it("explains the two lock rules differently", () => {
    expect(describeToolError("LISTING_LOCKED_BY_REQUESTS")).toContain("edited");
    expect(describeToolError("LISTING_HAS_OPEN_REQUESTS")).toContain("removed");
  });

  it("gives the same message for a missing, foreign or removed listing", () => {
    expect(describeToolError("TOOL_NOT_FOUND")).not.toMatch(/exist|owner|belongs|removed/i);
  });

  it("falls back to a generic message for unknown or missing codes", () => {
    for (const code of ["SOMETHING_ELSE", null, undefined, 42]) {
      expect(describeToolError(code)).toBe("Something went wrong. Please try again.");
    }
  });

  it("reads the code only from an error carrying a string code", () => {
    expect(errorCodeOf({ data: { code: "TOOL_NOT_FOUND" } })).toBe("TOOL_NOT_FOUND");
    for (const error of [
      null,
      undefined,
      "TOOL_NOT_FOUND",
      new Error("boom"),
      { data: "TOOL_NOT_FOUND" },
      { data: { code: 5 } },
      { data: null },
    ]) {
      expect(errorCodeOf(error)).toBeNull();
    }
  });
});
