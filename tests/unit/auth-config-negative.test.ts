import { describe, expect, it } from "vitest";

import {
  decideAccess,
  isClerkConfigured,
  isProtectedPath,
  resolveSignInPath,
} from "../../lib/auth-config";

/*
 * Negative and boundary cases for the sign-in routing helpers. These helpers
 * only decide where a visitor goes; Convex authorizes every protected call.
 */

const PUBLISHABLE = "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY";
const SERVER = "CLERK_SECRET_KEY";

describe("REQ-010-AC1: missing keys fail closed (negative)", () => {
  it("treats tab and newline only keys as missing", () => {
    expect(isClerkConfigured({ [PUBLISHABLE]: "\t\n", [SERVER]: "present" })).toBe(false);
    expect(isClerkConfigured({ [PUBLISHABLE]: "present", [SERVER]: "\r\n " })).toBe(false);
  });

  it("treats explicitly undefined keys as missing", () => {
    expect(isClerkConfigured({ [PUBLISHABLE]: undefined, [SERVER]: undefined })).toBe(false);
    expect(isClerkConfigured({ [PUBLISHABLE]: "present", [SERVER]: undefined })).toBe(false);
  });

  it("ignores unrelated variables that look like keys", () => {
    expect(isClerkConfigured({ CLERK_PUBLISHABLE_KEY: "present", SECRET: "present" })).toBe(
      false,
    );
  });

  it("denies access with no keys and no user, in every combination", () => {
    for (const userId of [null, undefined, "", "user_synthetic_a"]) {
      expect(decideAccess({ clerkConfigured: false, userId }), String(userId)).toBe("sign-in");
    }
  });

  it("denies access when the user id is not a string", () => {
    expect(
      decideAccess({ clerkConfigured: true, userId: 42 as unknown as string }),
    ).toBe("sign-in");
    expect(
      decideAccess({ clerkConfigured: true, userId: {} as unknown as string }),
    ).toBe("sign-in");
  });
});

describe("REQ-010-AC1: protected path matching (boundary)", () => {
  it("protects mixed-case and partially encoded spellings", () => {
    for (const path of [
      "/DASHBOARD",
      "/DashBoard/x",
      "/%44ashboard/x",
      "/dash%62oard",
      "/dashboard/%2e%2e/dashboard",
      "/dashboard/../dashboard",
    ]) {
      expect(isProtectedPath(path), path).toBe(true);
    }
  });

  it("protects an undecodable path whatever it contains", () => {
    for (const path of ["/%", "/%zz", "/dashboard%", "/%C0%AF"]) {
      expect(isProtectedPath(path), path).toBe(true);
    }
  });

  it("does not protect names that only share a prefix", () => {
    for (const path of ["/dash", "/dashboard-info", "/dashboardx/a", "/sign-in/dashboard"]) {
      expect(isProtectedPath(path), path).toBe(false);
    }
  });
});

describe("REQ-003-AC2: sign-in path open redirects (negative)", () => {
  it("rejects off-site and non-path values", () => {
    for (const value of [
      "http://elsewhere.example",
      "HTTPS://elsewhere.example/sign-in",
      "//elsewhere.example",
      "///elsewhere.example",
      "\\\\elsewhere.example",
      "/\\elsewhere.example",
      "\\/elsewhere.example",
      "data:text/html,x",
      "javascript:alert(1)",
      "elsewhere.example/sign-in",
      "?next=/sign-in",
      "#/sign-in",
    ]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });

  it("rejects control characters anywhere in the value", () => {
    for (const value of [
      "/sign-in\t",
      "/sign\tin",
      "/sign-in\n/x",
      "/sign-in\u0000",
      "/sign-in\u007f",
      "/\r\n//elsewhere.example",
    ]) {
      // Every result is the default path, whether trimmed or rejected.
      expect(resolveSignInPath(value), JSON.stringify(value)).toBe("/sign-in");
    }
  });

  it("never returns an off-site or protected result for any listed input", () => {
    const inputs = [
      undefined,
      "",
      "/dashboard",
      "/Dashboard",
      "/%64ashboard",
      "/dashboard/deep",
      "//elsewhere.example",
      "https://elsewhere.example",
      "/\\elsewhere.example",
    ];
    for (const input of inputs) {
      const result = resolveSignInPath(input);
      expect(result.startsWith("/"), String(input)).toBe(true);
      expect(result.startsWith("//"), String(input)).toBe(false);
      expect(result.includes("\\"), String(input)).toBe(false);
      expect(isProtectedPath(result), String(input)).toBe(false);
    }
  });

  it("falls back for a protected path in any spelling (redirect loop)", () => {
    for (const value of ["/dashboard", "/DASHBOARD", "/%64ashboard", "/dashboard/x"]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });

  it("keeps /sign-in and a path below it unchanged", () => {
    expect(resolveSignInPath("/sign-in")).toBe("/sign-in");
    expect(resolveSignInPath("/sign-in/factor-one")).toBe("/sign-in/factor-one");
  });

  it("falls back for a plain same-site path outside /sign-in", () => {
    expect(resolveSignInPath("/account/sign-in")).toBe("/sign-in");
    expect(resolveSignInPath("/welcome/sign-in")).toBe("/sign-in");
  });

  it("falls back when dot segments or encoded separators could leave /sign-in", () => {
    for (const value of [
      "/sign-in/../dashboard",
      "/sign-in/..",
      "/sign-in/./x",
      "/sign-in/%2e%2e/dashboard",
      "/sign-in/%2E%2E/dashboard",
      "/sign-in/%2e%2e%2fdashboard",
      "/sign-in/%5C..%5Cdashboard",
      "/sign-in%2Fx",
      "/sign-in%3Fx",
    ]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });
});
