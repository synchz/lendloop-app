import { describe, expect, it } from "vitest";

import {
  parseAdminAllowlist,
  roleForSubject,
} from "../../convex/domain/authorization";
import { ERROR_CODES, errorData } from "../../convex/domain/errors";

describe("parseAdminAllowlist", () => {
  it("parses a comma-separated list and trims entries", () => {
    const list = parseAdminAllowlist(" user_synthetic_admin ,user_synthetic_admin_2 ");
    expect([...list].sort()).toEqual(["user_synthetic_admin", "user_synthetic_admin_2"]);
  });

  it("drops empty entries", () => {
    expect([...parseAdminAllowlist(",, ,user_synthetic_admin,")]).toEqual([
      "user_synthetic_admin",
    ]);
  });

  it("is empty when the variable is missing or blank", () => {
    expect(parseAdminAllowlist(undefined).size).toBe(0);
    expect(parseAdminAllowlist(null).size).toBe(0);
    expect(parseAdminAllowlist("").size).toBe(0);
    expect(parseAdminAllowlist("  , ,").size).toBe(0);
  });
});

describe("roleForSubject (REQ-010)", () => {
  const allowlist = parseAdminAllowlist("user_synthetic_admin");

  it("gives admin only to an allowlisted subject", () => {
    expect(roleForSubject("user_synthetic_admin", allowlist)).toBe("admin");
  });

  it("gives everyone else the user role", () => {
    expect(roleForSubject("user_synthetic_a", allowlist)).toBe("user");
  });

  it("matches exactly: no case folding, prefixes or substrings", () => {
    expect(roleForSubject("USER_SYNTHETIC_ADMIN", allowlist)).toBe("user");
    expect(roleForSubject("user_synthetic_admin_x", allowlist)).toBe("user");
    expect(roleForSubject("user_synthetic", allowlist)).toBe("user");
  });

  it("never makes an empty subject an admin", () => {
    expect(roleForSubject("", parseAdminAllowlist(",,"))).toBe("user");
    expect(roleForSubject("", allowlist)).toBe("user");
  });

  it("makes nobody an admin when the allowlist is empty", () => {
    expect(roleForSubject("user_synthetic_admin", parseAdminAllowlist(undefined))).toBe(
      "user",
    );
  });
});

describe("error codes", () => {
  it("exposes stable codes with no message or stack", () => {
    // The identity codes are unchanged; the full frozen set is checked in
    // tests/domain/errors.test.ts.
    expect(ERROR_CODES).toMatchObject({
      UNAUTHENTICATED: "UNAUTHENTICATED",
      FORBIDDEN: "FORBIDDEN",
      USER_NOT_FOUND: "USER_NOT_FOUND",
    });
    expect(errorData("UNAUTHENTICATED")).toEqual({ code: "UNAUTHENTICATED" });
  });
});
