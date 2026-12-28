import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ signIn: vi.fn() }));

vi.mock("@clerk/nextjs", () => ({
  SignIn: (props: Record<string, unknown>) => {
    mocks.signIn(props);
    return null;
  },
}));

import HomePage from "../../app/(public)/page";
import SignInPage from "../../app/(auth)/sign-in/[[...sign-in]]/page";

const PUBLISHABLE = "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY";
const SERVER = "CLERK_SECRET_KEY";
const LEAK_PROBE = "leak-probe-zq81";

beforeEach(() => {
  mocks.signIn.mockClear();
  vi.stubEnv(PUBLISHABLE, "");
  vi.stubEnv(SERVER, "");
  vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("REQ-010-AC1: sign-in route fails closed with partial keys", () => {
  it("shows the notice and no form with only one key", () => {
    for (const [name, other] of [
      [PUBLISHABLE, SERVER],
      [SERVER, PUBLISHABLE],
    ] as const) {
      vi.stubEnv(name, "present");
      vi.stubEnv(other, "");
      const html = renderToStaticMarkup(createElement(SignInPage));
      expect(html, name).toContain('role="alert"');
    }
    expect(mocks.signIn).not.toHaveBeenCalled();
  });

  it("shows the notice for whitespace-only keys", () => {
    vi.stubEnv(PUBLISHABLE, "  ");
    vi.stubEnv(SERVER, "\t");
    const html = renderToStaticMarkup(createElement(SignInPage));
    expect(html).toContain('role="alert"');
    expect(mocks.signIn).not.toHaveBeenCalled();
  });
});

describe("REQ-003-AC2 and REQ-003-AC3: configured sign-in flow", () => {
  beforeEach(() => {
    vi.stubEnv(PUBLISHABLE, "present");
    vi.stubEnv(SERVER, "present");
  });

  it("renders the Clerk form, not the notice, when both keys exist", () => {
    const html = renderToStaticMarkup(createElement(SignInPage));
    expect(html).not.toContain('role="alert"');
    expect(mocks.signIn).toHaveBeenCalledTimes(1);
  });

  it("returns to the dashboard after sign-in by default", () => {
    renderToStaticMarkup(createElement(SignInPage));
    expect(mocks.signIn.mock.calls[0]?.[0]).toMatchObject({
      routing: "path",
      path: "/sign-in",
      fallbackRedirectUrl: "/dashboard",
    });
  });

  it("uses a configured path below /sign-in for the form", () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/sign-in/start");
    renderToStaticMarkup(createElement(SignInPage));
    expect(mocks.signIn.mock.calls[0]?.[0]).toMatchObject({ path: "/sign-in/start" });
  });

  it("passes only the path part, without query or fragment, to the form", () => {
    for (const [setting, expected] of [
      ["/sign-in?x=1", "/sign-in"],
      ["/sign-in#x", "/sign-in"],
      ["/sign-in/start?x=1#y", "/sign-in/start"],
    ] as const) {
      mocks.signIn.mockClear();
      vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", setting);
      renderToStaticMarkup(createElement(SignInPage));
      const props = mocks.signIn.mock.calls[0]?.[0] as { path: string };
      expect(props.path, setting).toBe(expected);
    }
  });

  it("falls back to /sign-in for a same-site path outside /sign-in", () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/welcome/sign-in");
    renderToStaticMarkup(createElement(SignInPage));
    expect(mocks.signIn.mock.calls[0]?.[0]).toMatchObject({ path: "/sign-in" });
  });

  it("never passes an off-site or protected path to the form", () => {
    for (const setting of ["https://elsewhere.example", "//elsewhere.example", "/dashboard"]) {
      mocks.signIn.mockClear();
      vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", setting);
      renderToStaticMarkup(createElement(SignInPage));
      expect(mocks.signIn.mock.calls[0]?.[0], setting).toMatchObject({ path: "/sign-in" });
    }
  });
});

describe("REQ-003-AC1: public page stays usable", () => {
  it("shows the sign-in link with partial or whitespace keys", () => {
    vi.stubEnv(PUBLISHABLE, "present");
    vi.stubEnv(SERVER, "  ");
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).toMatch(/<a [^>]*href="\/sign-in"[^>]*>Sign in to lend or borrow<\/a>/);
  });

  it("links to /sign-in for every off-site or looping setting", () => {
    for (const setting of [
      "//elsewhere.example",
      "/\\elsewhere.example",
      "javascript:alert(1)",
      "/dashboard",
    ]) {
      vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", setting);
      const html = renderToStaticMarkup(createElement(HomePage));
      expect(html, setting).toContain('href="/sign-in"');
      expect(html, setting).not.toContain("elsewhere.example");
    }
  });

  it("does not put key values or the protected route in the public markup", () => {
    vi.stubEnv(PUBLISHABLE, "present");
    vi.stubEnv(SERVER, LEAK_PROBE);
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).not.toContain(LEAK_PROBE);
    expect(html).not.toContain("/dashboard");
  });
});
