import { describe, expect, it } from "vitest";

import {
  AFTER_SIGN_IN_PATH,
  DEFAULT_SIGN_IN_PATH,
  decideAccess,
  isClerkConfigured,
  isProtectedPath,
  resolveSignInPath,
} from "../../lib/auth-config";

const PUBLISHABLE = "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY";
const SERVER = "CLERK_SECRET_KEY";

// Builds an environment where the named variables hold a non-empty dummy
// value. The value itself is irrelevant to the check under test.
function envWith(names: string[], value = "present"): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, value]));
}

describe("REQ-010-AC1: missing keys fail closed", () => {
  it("is configured only when both keys are present", () => {
    expect(isClerkConfigured(envWith([PUBLISHABLE, SERVER]))).toBe(true);
    expect(isClerkConfigured({})).toBe(false);
    expect(isClerkConfigured(envWith([PUBLISHABLE]))).toBe(false);
    expect(isClerkConfigured(envWith([SERVER]))).toBe(false);
  });

  it("treats empty and whitespace-only keys as missing", () => {
    expect(isClerkConfigured(envWith([PUBLISHABLE], ""))).toBe(false);
    expect(isClerkConfigured({ ...envWith([PUBLISHABLE]), ...envWith([SERVER], "   ") })).toBe(
      false,
    );
  });

  it("denies access when Clerk is not configured, even with a user id", () => {
    expect(decideAccess({ clerkConfigured: false, userId: "user_synthetic_a" })).toBe(
      "sign-in",
    );
  });

  it("denies access without a session user", () => {
    expect(decideAccess({ clerkConfigured: true, userId: null })).toBe("sign-in");
    expect(decideAccess({ clerkConfigured: true, userId: undefined })).toBe("sign-in");
    expect(decideAccess({ clerkConfigured: true, userId: "" })).toBe("sign-in");
  });

  it("allows access only with Clerk configured and a session user", () => {
    expect(decideAccess({ clerkConfigured: true, userId: "user_synthetic_a" })).toBe(
      "allow",
    );
  });
});

describe("REQ-010-AC1: protected paths", () => {
  it("protects the dashboard and everything below it", () => {
    for (const path of ["/dashboard", "/dashboard/", "/dashboard/anything/deep"]) {
      expect(isProtectedPath(path), path).toBe(true);
    }
  });

  it("does not protect public and sign-in routes", () => {
    for (const path of ["/", "/sign-in", "/sign-in/factor-one", "/dashboards"]) {
      expect(isProtectedPath(path), path).toBe(false);
    }
  });

  it("ignores letter case and percent-encoding", () => {
    expect(isProtectedPath("/Dashboard")).toBe(true);
    expect(isProtectedPath("/%64ashboard")).toBe(true);
    expect(isProtectedPath("/dashboard%2Fx")).toBe(true);
  });

  it("fails closed on a path that cannot be decoded", () => {
    expect(isProtectedPath("/%E0%A4%A")).toBe(true);
  });
});

describe("REQ-003-AC2: configured sign-in path", () => {
  it("defaults to /sign-in", () => {
    expect(DEFAULT_SIGN_IN_PATH).toBe("/sign-in");
    expect(resolveSignInPath(undefined)).toBe("/sign-in");
    expect(resolveSignInPath("")).toBe("/sign-in");
    expect(resolveSignInPath("   ")).toBe("/sign-in");
  });

  it("accepts /sign-in and paths below it", () => {
    expect(resolveSignInPath("/sign-in")).toBe("/sign-in");
    expect(resolveSignInPath("  /sign-in ")).toBe("/sign-in");
    expect(resolveSignInPath("/sign-in/")).toBe("/sign-in/");
    expect(resolveSignInPath("/sign-in/factor-one")).toBe("/sign-in/factor-one");
    expect(resolveSignInPath("/sign-in/a/b")).toBe("/sign-in/a/b");
  });

  it("falls back for a same-site path that is not /sign-in or below it", () => {
    for (const value of [
      "/welcome/sign-in",
      "  /welcome/sign-in ",
      "/account/sign-in",
      "/sign-in-help",
      "/sign-ins",
      "/sign-inx/a",
      "/Sign-In",
      "/SIGN-IN/a",
      "/",
      "/login",
    ]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });

  it("rejects absolute URLs, protocol-relative URLs and backslashes", () => {
    for (const value of [
      "https://elsewhere.example/sign-in",
      "//elsewhere.example/sign-in",
      "/\\elsewhere.example",
      "sign-in",
      "javascript:alert(1)",
    ]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });

  it("rejects control characters and a protected path (redirect loop)", () => {
    expect(resolveSignInPath("/sign-in\r\nx")).toBe("/sign-in");
    expect(resolveSignInPath("/dashboard")).toBe("/sign-in");
  });
});

describe("REQ-003-AC3: return route after sign-in", () => {
  it("returns to the dashboard", () => {
    expect(AFTER_SIGN_IN_PATH).toBe("/dashboard");
    expect(isProtectedPath(AFTER_SIGN_IN_PATH)).toBe(true);
  });
});
