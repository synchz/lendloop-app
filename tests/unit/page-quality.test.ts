import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({
  UserButton: () => null,
  useAuth: () => ({}),
  SignIn: () => null,
}));

import AdminPage, { metadata as adminMetadata } from "../../app/(app)/admin/page";
import DashboardPage, { metadata as dashboardMetadata } from "../../app/(app)/dashboard/page";
import IncomingRequestsPage, { metadata as incomingMetadata } from "../../app/(app)/incoming-requests/page";
import MyListingsPage, { metadata as listingsMetadata } from "../../app/(app)/my-listings/page";
import MyRequestsPage, { metadata as myRequestsMetadata } from "../../app/(app)/my-requests/page";
import ToolsPage, { metadata as toolsMetadata } from "../../app/(app)/tools/page";
import RequestToolPage, { metadata as requestMetadata } from "../../app/(app)/tools/[toolId]/request/page";
import SignInPage, { metadata as signInMetadata } from "../../app/(auth)/sign-in/[[...sign-in]]/page";
import HomePage from "../../app/(public)/page";
import { metadata as rootMetadata } from "../../app/layout";
import { AppShell } from "../../components/layout/app-shell";
import { MAIN_CONTENT_ID, SkipLink } from "../../components/layout/skip-link";
import { PRODUCT_NAME } from "../../lib/brand";

/*
 * REQ-044: page structure that the browser tests also check in a real browser, here as
 * fast regression tests on the markup: a skip link first, one main landmark that the
 * link points at, and a title for every page.
 */

const root = resolve(__dirname, "../..");

afterEach(() => {
  vi.unstubAllEnvs();
});

function clearKeys() {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "");
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
  vi.stubEnv("CLERK_SECRET_KEY", "");
  vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "");
}

describe("the skip link", () => {
  it("is a link to the main content with a visible text", () => {
    const html = renderToStaticMarkup(createElement(SkipLink));
    expect(html).toBe(`<a class="skip-link" href="#${MAIN_CONTENT_ID}">Skip to main content</a>`);
    expect(MAIN_CONTENT_ID).toBe("main-content");
  });

  it("is the first thing on the public page, the sign-in notice and the signed-in frame", () => {
    clearKeys();
    for (const [name, element] of [
      ["public page", createElement(HomePage)],
      ["sign-in notice", createElement(SignInPage)],
      ["signed-in frame", createElement(AppShell, null, "content")],
    ] as const) {
      const html = renderToStaticMarkup(element);
      expect(html.startsWith('<a class="skip-link" href="#main-content">'), name).toBe(true);
      expect(html.split('id="main-content"').length - 1, name).toBe(1);
      expect(html.split("<main").length - 1, name).toBe(1);
      expect(html, name).toMatch(/<main id="main-content">/);
    }
  });

  it("is hidden until it has focus, and shows in the system colours", () => {
    const css = readFileSync(resolve(root, "app/globals.css"), "utf8");
    expect(css).toMatch(/\.skip-link\s*\{[^}]*position:\s*absolute;[^}]*left:\s*-9999px/);
    expect(css).toMatch(/\.skip-link:focus\s*\{[^}]*left:\s*0\.5rem/);
    expect(css).toMatch(/\.skip-link:focus\s*\{[^}]*background:\s*Canvas;[^}]*color:\s*CanvasText/);
  });
});

describe("global styles", () => {
  const css = readFileSync(resolve(root, "app/globals.css"), "utf8");

  it("keeps a visible focus outline and respects reduced motion", () => {
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*3px solid currentColor/);
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/);
  });

  it("never removes the outline of a focused element", () => {
    expect(css).not.toMatch(/outline:\s*(none|0)\b/);
    expect(css).not.toMatch(/:focus\s*\{[^}]*outline:\s*(none|0)/);
  });

  it("narrows the padding on small screens and wraps long words", () => {
    expect(css).toMatch(/@media\s*\(max-width:\s*30rem\)/);
    expect(css).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("does not turn off zoom or scaling", () => {
    const layout = readFileSync(resolve(root, "app/layout.tsx"), "utf8");
    expect(layout).not.toMatch(/userScalable|maximumScale|user-scalable/);
  });
});

describe("page titles", () => {
  const titled: Array<[string, { title?: unknown }, string]> = [
    ["dashboard", dashboardMetadata, "Dashboard"],
    ["browse tools", toolsMetadata, "Browse tools"],
    ["my listings", listingsMetadata, "My listings"],
    ["my requests", myRequestsMetadata, "My requests"],
    ["incoming requests", incomingMetadata, "Incoming requests"],
    ["request to borrow", requestMetadata, "Request to borrow"],
    ["admin", adminMetadata, "Admin"],
    ["sign in", signInMetadata, "Sign in"],
  ];

  it.each(titled)("%s has its own title", (_name, metadata, title) => {
    expect(metadata.title).toBe(title);
  });

  it("every page title is different, so a tab or a history entry can be told apart", () => {
    const titles = titled.map(([, metadata]) => metadata.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("the root layout names the product and adds it after a page title", () => {
    expect(rootMetadata.title).toEqual({ default: PRODUCT_NAME, template: `%s · ${PRODUCT_NAME}` });
  });

  it("the pages still render", () => {
    clearKeys();
    for (const page of [DashboardPage, ToolsPage, MyListingsPage, MyRequestsPage, IncomingRequestsPage, AdminPage]) {
      expect(renderToStaticMarkup(createElement(page))).toMatch(/<h1/);
    }
    expect(typeof RequestToolPage).toBe("function");
  });
});
