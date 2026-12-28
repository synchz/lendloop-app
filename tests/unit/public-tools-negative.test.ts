import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({ SignIn: () => null }));

import HomePage from "../../app/(public)/page";
import { PublicTools } from "../../features/tools/public/public-tools";
import { PublicToolsView } from "../../features/tools/public/public-tools-view";
import { resolveConvexUrl } from "../../lib/convex-config";
import { PRODUCT_NAME, PRODUCT_TAGLINE } from "../../lib/brand";

afterEach(() => {
  vi.unstubAllEnvs();
});

function render(state: Parameters<typeof PublicToolsView>[0]["state"]): string {
  return renderToStaticMarkup(createElement(PublicToolsView, { state }));
}

describe("resolveConvexUrl: only valid http(s) URLs", () => {
  it.each([
    "https://example.invalid",
    "http://example.invalid",
    "http://localhost:3210",
    "https://example.invalid/path?x=1",
    "HTTPS://EXAMPLE.INVALID",
  ])("accepts %s", (value) => {
    expect(resolveConvexUrl(value)).toBe(value);
  });

  it("returns the trimmed value, not a rewritten one", () => {
    expect(resolveConvexUrl("\t https://example.invalid \n")).toBe("https://example.invalid");
  });

  it.each([
    "http://",
    "https://",
    "//example.invalid",
    "example.invalid",
    "localhost:3210",
    "ftp://example.invalid",
    "ws://example.invalid",
    "wss://example.invalid",
    "file:///etc/hosts",
    "data:text/html,hello",
    "mailto:someone@example.invalid",
    "javascript:alert(1)",
    "https://exa mple.invalid",
    "\n\t ",
  ])("rejects %j", (value) => {
    expect(resolveConvexUrl(value)).toBeNull();
  });
});

describe("REQ-002-AC2/AC3: rendered rows never show private or id fields", () => {
  const rows = [
    {
      name: "Cordless drill",
      category: "tools",
      _id: "ID-SYNTH-1",
      _creationTime: 1767225600001,
      ownerId: "OWNER-SYNTH-1",
      description: "NOTES-SYNTH-1",
      condition: "CONDITION-SYNTH-1",
      status: "STATUS-SYNTH-1",
      email: "contact-synth@example.invalid",
      phone: "000-SYNTH",
    },
    {
      name: "Hedge trimmer",
      category: "garden",
      _id: "ID-SYNTH-2",
      ownerId: "OWNER-SYNTH-2",
    },
  ];

  it("renders every row's name and category and nothing else from the row", () => {
    const html = render({ kind: "ready", tools: rows });
    expect(html).toContain("Cordless drill");
    expect(html).toContain("Hedge trimmer");
    expect(html).toContain("Category: tools");
    expect(html).toContain("Category: garden");
    expect(html.match(/<li[ >]/g)).toHaveLength(2);
    for (const leak of [
      "ID-SYNTH",
      "1767225600001",
      "OWNER-SYNTH",
      "NOTES-SYNTH",
      "CONDITION-SYNTH",
      "STATUS-SYNTH",
      "contact-synth",
      "000-SYNTH",
    ]) {
      expect(html, leak).not.toContain(leak);
    }
  });

  it("puts no data attributes or links on rows", () => {
    const html = render({ kind: "ready", tools: rows });
    expect(html).not.toMatch(/data-|href=|<a[ >]|<input|<button/);
  });
});

describe("REQ-002-AC5: states have accessible roles and text, and only one at a time", () => {
  it("loading is busy; every other state is not busy", () => {
    expect(render({ kind: "loading" })).toContain('aria-busy="true"');
    for (const state of [
      { kind: "unavailable" },
      { kind: "error" },
      { kind: "ready", tools: [] },
      { kind: "ready", tools: [{ name: "Saw", category: "tools" }] },
    ] as const) {
      expect(render(state)).toContain('aria-busy="false"');
    }
  });

  it("links the section to its heading", () => {
    const html = render({ kind: "loading" });
    expect(html).toContain('aria-labelledby="available-tools-heading"');
    expect(html).toContain('id="available-tools-heading"');
  });

  it("shows no list and no empty text while loading, unavailable or in error", () => {
    for (const state of [{ kind: "loading" }, { kind: "unavailable" }, { kind: "error" }] as const) {
      const html = render(state);
      expect(html).not.toContain("<ul");
      expect(html).not.toContain("No tools are available right now");
    }
  });

  it("shows the list, not the empty text, when there are rows", () => {
    const html = render({ kind: "ready", tools: [{ name: "Saw", category: "tools" }] });
    expect(html).toContain('aria-label="Available tools"');
    expect(html).not.toContain("No tools are available right now");
    expect(html).not.toMatch(/role="alert"/);
  });

  it("uses an alert only for the error state", () => {
    expect(render({ kind: "error" })).toMatch(/role="alert"/);
    for (const state of [
      { kind: "loading" },
      { kind: "unavailable" },
      { kind: "ready", tools: [] },
    ] as const) {
      expect(render(state)).not.toMatch(/role="alert"/);
    }
  });

  it("states are conveyed by text, not only by role", () => {
    expect(render({ kind: "loading" })).toContain("Loading available tools");
    expect(render({ kind: "ready", tools: [] })).toContain("Please check back soon");
    expect(render({ kind: "error" })).toContain("Please try again later");
  });
});

describe("REQ-001 and REQ-002-AC5: the public page", () => {
  function clearKeys() {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "");
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
    vi.stubEnv("CLERK_SECRET_KEY", "");
  }

  it("shows the product name as the only top-level heading, plus the tagline", () => {
    clearKeys();
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect(html).toContain(`>${PRODUCT_NAME}</h1>`);
    expect(PRODUCT_TAGLINE.trim().length).toBeGreaterThan(0);
  });

  it("renders the fallback notice without crashing when the URL is whitespace only", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "   ");
    expect(() => renderToStaticMarkup(createElement(HomePage))).not.toThrow();
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).toContain("available tools can&#x27;t be shown right now");
  });

  it.each(["ftp://example.invalid", "javascript:alert(1)", "not a url"])(
    "falls back for the unsupported URL %j without echoing it",
    (value) => {
      vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", value);
      const html = renderToStaticMarkup(createElement(PublicTools));
      expect(html).toContain("available tools can&#x27;t be shown right now");
      expect(html).not.toContain("javascript");
      expect(html).not.toContain("ftp:");
    },
  );

  it("does not echo a valid deployment URL into the page while loading", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://deployment-synth.example.invalid");
    const html = renderToStaticMarkup(createElement(PublicTools));
    expect(html).toContain("Loading available tools");
    expect(html).not.toContain("deployment-synth");
  });
});
