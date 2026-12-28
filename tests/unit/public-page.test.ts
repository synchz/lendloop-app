import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({ SignIn: () => null }));

import HomePage from "../../app/(public)/page";
import SignInPage, { dynamic } from "../../app/(auth)/sign-in/[[...sign-in]]/page";
import { PRODUCT_NAME, PRODUCT_TAGLINE } from "../../lib/brand";

afterEach(() => {
  vi.unstubAllEnvs();
});

// React escapes text content in rendered markup (for example the apostrophe in
// the tagline becomes &#x27;), so compare against the escaped form.
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

function clearClerkEnv() {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
  vi.stubEnv("CLERK_SECRET_KEY", "");
  vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "");
}

describe("REQ-003-AC1: public page", () => {
  it("shows the sign-in text, product name and tagline without Clerk keys", () => {
    clearClerkEnv();
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).toContain("Sign in to lend or borrow");
    expect(html).toContain(PRODUCT_NAME);
    expect(html).toContain(escapeHtml(PRODUCT_TAGLINE));
  });

  it("offers the sign-in text as a link", () => {
    clearClerkEnv();
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).toMatch(/<a [^>]*href="\/sign-in"[^>]*>Sign in to lend or borrow<\/a>/);
  });
});

describe("REQ-003-AC2: link follows the configured sign-in path", () => {
  it("uses NEXT_PUBLIC_CLERK_SIGN_IN_URL when it is a path below /sign-in", () => {
    clearClerkEnv();
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/sign-in/start");
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).toContain('href="/sign-in/start"');
  });

  it("falls back to /sign-in for a same-site path outside /sign-in", () => {
    clearClerkEnv();
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/welcome/sign-in");
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).toContain('href="/sign-in"');
    expect(html).not.toContain("/welcome/");
  });

  it("ignores an off-site sign-in URL", () => {
    clearClerkEnv();
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "https://elsewhere.example/sign-in");
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).toContain('href="/sign-in"');
    expect(html).not.toContain("elsewhere.example");
  });
});

describe("REQ-010-AC1: sign-in route fails closed without keys", () => {
  it("renders a notice instead of the sign-in form, without naming settings", () => {
    clearClerkEnv();
    const html = renderToStaticMarkup(createElement(SignInPage));
    expect(html).toContain('role="alert"');
    expect(html).toContain("Sign-in is not available right now");
    expect(html).not.toMatch(/CLERK|KEY|SECRET/);
    expect(html).toContain('href="/"');
  });

  it("is rendered per request so the key check is not frozen at build time", () => {
    expect(dynamic).toBe("force-dynamic");
  });
});
