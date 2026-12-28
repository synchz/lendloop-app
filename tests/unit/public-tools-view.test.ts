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

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

function render(state: Parameters<typeof PublicToolsView>[0]["state"]): string {
  return renderToStaticMarkup(createElement(PublicToolsView, { state }));
}

describe("REQ-002-AC2/AC3: rendered rows show only name and category", () => {
  // The rows deliberately carry extra fields, as a faulty response might.
  const leaky = [
    {
      name: "Cordless drill",
      category: "tools",
      _id: "tools_synthetic_1",
      _creationTime: 1767225600000,
      ownerId: "users_synthetic_1",
      description: "PRIVATE-DESCRIPTION",
      condition: "needs_repair",
      status: "active",
    },
  ];

  it("renders the name and category", () => {
    const html = render({ kind: "ready", tools: leaky });
    expect(html).toContain("Cordless drill");
    expect(html).toContain("tools");
    expect(html).toMatch(/<ul[^>]*>/);
    expect(html.match(/<li[ >]/g)).toHaveLength(1);
  });

  it("does not render ids, owner, description, condition or status", () => {
    const html = render({ kind: "ready", tools: leaky });
    for (const leak of [
      "tools_synthetic_1",
      "1767225600000",
      "users_synthetic_1",
      "PRIVATE-DESCRIPTION",
      "needs_repair",
      "ownerId",
      "active",
    ]) {
      expect(html, leak).not.toContain(leak);
    }
  });

  it("escapes markup in names", () => {
    const html = render({ kind: "ready", tools: [{ name: "<img src=x>", category: "other" }] });
    expect(html).not.toContain("<img");
    expect(html).toContain(escapeHtml("<img src=x>"));
  });

  it("renders one item per tool, including repeated names", () => {
    const html = render({
      kind: "ready",
      tools: [
        { name: "Ladder", category: "tools" },
        { name: "Ladder", category: "garden" },
      ],
    });
    expect(html.match(/<li[ >]/g)).toHaveLength(2);
  });
});

describe("REQ-002-AC5: loading, empty, unavailable and error states are accessible", () => {
  it("announces loading politely with text", () => {
    const html = render({ kind: "loading" });
    expect(html).toMatch(/role="status"/);
    expect(html).toContain("Loading available tools");
    expect(html).toContain('aria-busy="true"');
  });

  it("announces an empty list with text", () => {
    const html = render({ kind: "ready", tools: [] });
    expect(html).toMatch(/role="status"/);
    expect(html).toContain("No tools are available right now");
    expect(html).not.toContain("<ul");
  });

  it("announces an unavailable list with text", () => {
    const html = render({ kind: "unavailable" });
    expect(html).toMatch(/role="status"/);
    expect(html).toContain("available tools can&#x27;t be shown right now");
  });

  it("announces an error as an alert without technical detail", () => {
    const html = render({ kind: "error" });
    expect(html).toMatch(/role="alert"/);
    expect(html).toContain("Could not load the available tools");
    expect(html).not.toMatch(/Error:|stack|convex/i);
  });
});

describe("REQ-002-AC4: the label says current availability, not a future promise", () => {
  it.each([
    ["loading", { kind: "loading" }],
    ["ready", { kind: "ready", tools: [{ name: "Saw", category: "tools" }] }],
    ["empty", { kind: "ready", tools: [] }],
    ["unavailable", { kind: "unavailable" }],
    ["error", { kind: "error" }],
  ] as const)("is shown in the %s state", (_label, state) => {
    const html = render(state);
    expect(html).toContain("Currently available");
    expect(html).toContain("does not reserve a tool for a future date");
    expect(html).toMatch(/<h2[^>]*>/);
  });
});

describe("resolveConvexUrl", () => {
  it("accepts http and https URLs", () => {
    expect(resolveConvexUrl("https://example.invalid")).toBe("https://example.invalid");
    expect(resolveConvexUrl("  http://127.0.0.1:3210 ")).toBe("http://127.0.0.1:3210");
  });

  it.each([undefined, "", "   ", "not a url", "ftp://example.invalid", "javascript:alert(1)"])(
    "returns null for %s",
    (value) => {
      expect(resolveConvexUrl(value)).toBeNull();
    },
  );
});

describe("REQ-001 and REQ-002-AC1/AC5: public page without keys", () => {
  function clearKeys() {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "");
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
    vi.stubEnv("CLERK_SECRET_KEY", "");
  }

  it("shows the name, tagline and an unavailable notice instead of crashing", () => {
    clearKeys();
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).toMatch(/<h1[^>]*>LendLoop<\/h1>/);
    expect(PRODUCT_NAME).toBe("LendLoop");
    expect(html).toContain(escapeHtml(PRODUCT_TAGLINE));
    expect(html).toContain("available tools can&#x27;t be shown right now");
    expect(html).toContain("Currently available");
  });

  it("does not require authentication components", () => {
    clearKeys();
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).not.toMatch(/clerk/i);
  });

  it("shows a loading state first when a Convex URL is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://example.invalid");
    const html = renderToStaticMarkup(createElement(PublicTools));
    expect(html).toContain("Loading available tools");
    expect(html).toMatch(/role="status"/);
  });

  it("treats an invalid Convex URL as unavailable", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "not a url");
    const html = renderToStaticMarkup(createElement(PublicTools));
    expect(html).toContain("available tools can&#x27;t be shown right now");
  });
});
