import { describe, expect, it } from "vitest";

import { checkAdminRemove } from "../../convex/domain/listing";
import { parseAdminAllowlist, roleForSubject } from "../../convex/domain/authorization";

/*
 * Pure role and admin-removal rules (REQ-021-AC1, AC2). The role comes only from
 * the allowlist text and the authenticated subject: no stored or claimed value.
 */

describe("REQ-021-AC1: parseAdminAllowlist", () => {
  it.each([
    [undefined, []],
    [null, []],
    ["", []],
    [" ", []],
    [",", []],
    [" , ,\t,\n", []],
    ["a", ["a"]],
    [" a , b ", ["a", "b"]],
    ["a,,b,", ["a", "b"]],
    ["a,a,a", ["a"]],
    ["a b", ["a b"]],
  ])("reads %j as %j", (raw, expected) => {
    expect([...parseAdminAllowlist(raw as string | null | undefined)].sort()).toEqual(expected);
  });

  it.each([42, true, {}, [], ["a"]])("treats a non-string (%j) as an empty list", (raw) => {
    expect(parseAdminAllowlist(raw as never).size).toBe(0);
  });

  it("keeps case, so a different case is a different subject", () => {
    const list = parseAdminAllowlist("User_A");
    expect(list.has("User_A")).toBe(true);
    expect(list.has("user_a")).toBe(false);
  });
});

describe("REQ-021-AC1: roleForSubject", () => {
  const list = parseAdminAllowlist("user_admin, user_other_admin");

  it("is admin only for an exact allowlisted subject", () => {
    expect(roleForSubject("user_admin", list)).toBe("admin");
    expect(roleForSubject("user_other_admin", list)).toBe("admin");
  });

  it.each(["user_admin2", "user_admi", "USER_ADMIN", " user_admin", "user_admin ", "user_admin,user_x", "admin", "*"])(
    "is user for %j",
    (subject) => {
      expect(roleForSubject(subject, list)).toBe("user");
    },
  );

  it("is user for an empty subject, whatever the list holds", () => {
    expect(roleForSubject("", list)).toBe("user");
    expect(roleForSubject("", parseAdminAllowlist(",,"))).toBe("user");
  });

  it("is user for everyone when the list is empty", () => {
    expect(roleForSubject("user_admin", parseAdminAllowlist(""))).toBe("user");
  });

  it("follows a changed list on the next call", () => {
    expect(roleForSubject("user_x", parseAdminAllowlist("user_admin"))).toBe("user");
    expect(roleForSubject("user_x", parseAdminAllowlist("user_admin,user_x"))).toBe("admin");
    expect(roleForSubject("user_admin", parseAdminAllowlist("user_x"))).toBe("user");
  });

  it("does not read the role from the list object's own properties", () => {
    const forged = new Set<string>();
    Object.assign(forged, { admin: true, role: "admin" });
    expect(roleForSubject("admin", forged)).toBe("user");
  });
});

describe("REQ-021-AC2: checkAdminRemove", () => {
  it("allows only an active listing, whatever else the input carries", () => {
    const extra = { toolStatus: "active", requestStatuses: ["pending", "approved"], role: "user" };
    expect(checkAdminRemove(extra as never).ok).toBe(true);
  });

  it.each(["removed", "", "ACTIVE", null, 0])("refuses %j with TOOL_REMOVED", (status) => {
    const result = checkAdminRemove({ toolStatus: status as never });
    expect(result.ok).toBe(false);
    expect((result as { ok: boolean; code?: string }).code).toBe("TOOL_REMOVED");
  });
});
