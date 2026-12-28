import { describe, expect, it } from "vitest";

import {
  isProtectedPath,
  resolveSignInFormPath,
  resolveSignInPath,
} from "../../lib/auth-config";

/*
 * Regression: a query string or fragment must not make a protected path look
 * unprotected. A sign-in setting that points at a protected route would send a
 * signed-out visitor in a redirect loop. Percent-encoded "?" and "#" count too.
 */

describe("REQ-003-AC2: sign-in path with query or fragment (regression)", () => {
  it("falls back when the path before the query is protected", () => {
    for (const value of [
      "/dashboard?x=1",
      "/dashboard/?x=1",
      "/dashboard/deep?x=1",
      "/DASHBOARD?x=1",
      "/%64ashboard?x=1",
      "/dashboard?",
      "/dashboard?next=/sign-in",
    ]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });

  it("falls back when the path before the fragment is protected", () => {
    for (const value of [
      "/dashboard#x",
      "/dashboard/#x",
      "/dashboard/deep#x",
      "/Dashboard#x",
      "/dashboard#",
      "/dashboard?x=1#y",
      "/dashboard#y?x=1",
    ]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });

  it("falls back when the query or fragment marker is percent-encoded", () => {
    for (const value of [
      "/dashboard%3Fx",
      "/dashboard%3fx",
      "/dashboard%23x",
      "/dashboard%3Fx%3D1",
      "/dashboard/deep%3Fx",
      "/DASHBOARD%3Fx",
      "/%64ashboard%3Fx",
      "/dashboard%253Fx",
      "/dashboard%2523x",
    ]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });

  it("still rejects off-site values that carry a query or fragment", () => {
    for (const value of [
      "//elsewhere.example?x=1",
      "//elsewhere.example#x",
      "https://elsewhere.example/sign-in?x=1",
      "/\\elsewhere.example?x=1",
      "?x=1",
      "#x",
    ]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });

  it("keeps a /sign-in path that carries a query or fragment", () => {
    for (const value of [
      "/sign-in?x=1",
      "/sign-in#x",
      "/sign-in?next=/dashboard",
      "/sign-in#/dashboard",
      "/sign-in/factor-one?x=1",
      "/sign-in/factor-one#x",
    ]) {
      expect(resolveSignInPath(value), value).toBe(value);
    }
  });

  it("falls back when the path before the query or fragment is not under /sign-in", () => {
    for (const value of [
      "/account/sign-in?x=1",
      "/account/sign-in#x",
      "/account/sign-in?next=/dashboard",
      "/account/sign-in#/dashboard",
      "/account/sign-in%3Fnext=/dashboard",
      "/welcome/sign-in?x=1",
      "/dashboard-info?x=1",
      "/dashboardx#y",
      "/sign-in-help?x=1",
      "/sign-in%3Fnext=/dashboard",
      "/sign-in%23x",
    ]) {
      expect(resolveSignInPath(value), value).toBe("/sign-in");
    }
  });

  it("passes only the path part to the sign-in form", () => {
    const cases: Array<[string | undefined, string]> = [
      [undefined, "/sign-in"],
      ["", "/sign-in"],
      ["/sign-in", "/sign-in"],
      ["/sign-in?x=1", "/sign-in"],
      ["/sign-in#x", "/sign-in"],
      ["/sign-in?next=/dashboard", "/sign-in"],
      ["/sign-in#/dashboard", "/sign-in"],
      ["/sign-in/factor-one?x=1#y", "/sign-in/factor-one"],
      ["/sign-in/factor-one", "/sign-in/factor-one"],
      ["/welcome/sign-in?x=1", "/sign-in"],
      ["/dashboard?x=1", "/sign-in"],
      ["https://elsewhere.example/sign-in?x=1", "/sign-in"],
      ["//elsewhere.example?x=1", "/sign-in"],
    ];
    for (const [value, expected] of cases) {
      const result = resolveSignInFormPath(value);
      expect(result, String(value)).toBe(expected);
      expect(/[?#]/.test(result), String(value)).toBe(false);
    }
  });

  it("never returns a result whose path part is protected", () => {
    const inputs = [
      "/dashboard?x=1",
      "/dashboard#x",
      "/dashboard%3Fx",
      "/dashboard%23x",
      "/dashboard%253Fx",
      "/dashboard/a?b#c",
    ];
    for (const input of inputs) {
      const result = resolveSignInPath(input);
      const path = result.split(/[?#]/)[0] ?? "";
      expect(isProtectedPath(path), input).toBe(false);
    }
  });
});
