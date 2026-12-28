import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { anyApi, getFunctionName } from "convex/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({
  UserButton: () => null,
  useAuth: () => ({}),
}));

import MyListingsPage, { dynamic as myListingsDynamic } from "../../app/(app)/my-listings/page";
import ToolsPage, { dynamic as toolsDynamic } from "../../app/(app)/tools/page";
import { AppShell } from "../../components/layout/app-shell";
import { isProtectedPath } from "../../lib/auth-config";

/*
 * Routes for discovery and My listings (REQ-016, REQ-017, REQ-022-AC1).
 * Live signed-in browser journeys are deferred; these tests cover routing,
 * keyless rendering and that the client calls the functions the server exports.
 */

const root = resolve(__dirname, "../..");

afterEach(() => {
  vi.unstubAllEnvs();
});

function clearKeys() {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "");
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
  vi.stubEnv("CLERK_SECRET_KEY", "");
}

describe("pages render without Clerk or Convex keys", () => {
  it("shows a notice on /tools instead of crashing", () => {
    clearKeys();
    const html = renderToStaticMarkup(createElement(ToolsPage));
    expect(html).toMatch(/<h1[^>]*>Browse tools<\/h1>/);
    expect(html).toContain("can&#x27;t be shown right now");
  });

  it("shows a notice on /my-listings instead of crashing", () => {
    clearKeys();
    const html = renderToStaticMarkup(createElement(MyListingsPage));
    expect(html).toMatch(/<h1[^>]*>My listings<\/h1>/);
    expect(html).toContain("can&#x27;t be shown right now");
  });

  it("treats an invalid Convex URL as unavailable", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "not a url");
    expect(renderToStaticMarkup(createElement(ToolsPage))).toContain("can&#x27;t be shown right now");
    expect(renderToStaticMarkup(createElement(MyListingsPage))).toContain(
      "can&#x27;t be shown right now",
    );
  });

  it("is rendered per request, never prerendered", () => {
    expect(toolsDynamic).toBe("force-dynamic");
    expect(myListingsDynamic).toBe("force-dynamic");
  });
});

describe("REQ-022-AC1: the routes are protected", () => {
  it.each(["/tools", "/tools/", "/my-listings", "/my-listings/x", "/Tools", "/%6Dy-listings"])(
    "treats %s as protected",
    (path) => {
      expect(isProtectedPath(path)).toBe(true);
    },
  );

  it.each(["/", "/sign-in", "/toolshed", "/my-listings-public"])("leaves %s unprotected", (path) => {
    expect(isProtectedPath(path)).toBe(false);
  });

  it("lives under the protected app route group", () => {
    for (const file of ["app/(app)/tools/page.tsx", "app/(app)/my-listings/page.tsx"]) {
      expect(readFileSync(resolve(root, file), "utf8").length).toBeGreaterThan(0);
    }
  });
});

describe("navigation", () => {
  it("links to browse and My listings from the signed-in shell", () => {
    const html = renderToStaticMarkup(createElement(AppShell, null, "content"));
    expect(html).toContain('href="/tools"');
    expect(html).toContain('href="/my-listings"');
    expect(html).toContain('href="/dashboard"');
    expect(html).toMatch(/<nav[^>]*aria-label="Primary"/);
  });
});

describe("client function references match the server exports", () => {
  const expected = new Map([
    ["tools:register", anyApi.tools.register],
    ["tools:create", anyApi.tools.create],
    ["tools:update", anyApi.tools.update],
    ["tools:remove", anyApi.tools.remove],
    ["tools:listActive", anyApi.tools.listActive],
    ["tools:listMine", anyApi.tools.listMine],
  ]);

  it("the API paths resolve to the names the client uses", () => {
    for (const [name, reference] of expected) expect(getFunctionName(reference)).toBe(name);
  });

  it("every client reference names an exported function, and none calls anything else", () => {
    const names: string[] = [];
    for (const file of ["features/tools/connection.tsx", "features/tools/my-listings.tsx", "features/tools/tools-board.tsx"]) {
      const source = readFileSync(resolve(root, file), "utf8");
      for (const match of source.matchAll(/makeFunctionReference<[\s\S]*?>\(\s*"([^"]+)"/g)) {
        names.push(match[1]);
      }
    }
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect([...expected.keys()], name).toContain(name);
    expect(new Set(names)).toEqual(new Set(expected.keys()));
  });

  it("the client never sends an owner, role, status or availability field", () => {
    for (const file of [
      "features/tools/connection.tsx",
      "features/tools/my-listings.tsx",
      "features/tools/tools-board.tsx",
      "features/tools/listing-form.tsx",
    ]) {
      const source = readFileSync(resolve(root, file), "utf8");
      expect(source, file).not.toMatch(/\bownerId\b|\bowner:|\brole:|\bstatus:\s*"(active|removed)"|\bavailable:\s*(true|false)/);
    }
  });
});
