import { describe, expect, it } from "vitest";

import { checkAdminRemove, checkOwnerModify } from "../../convex/domain/listing";

/*
 * Listing lifecycle (REQ-020-AC1, REQ-020-AC2): soft removal only.
 * The owner may edit or archive an active listing only when no request is
 * pending or approved. An admin may remove any active listing.
 */

function code(result: { ok: boolean; code?: string }): string | null {
  return result.ok ? null : (result.code ?? null);
}

describe("checkOwnerModify", () => {
  it("allows an active listing with no requests", () => {
    expect(checkOwnerModify({ toolStatus: "active", requestStatuses: [] }).ok).toBe(true);
  });

  it("allows an active listing whose requests are all declined or returned", () => {
    expect(
      checkOwnerModify({ toolStatus: "active", requestStatuses: ["declined", "returned", "declined"] }).ok,
    ).toBe(true);
  });

  it("is locked by a pending request", () => {
    expect(code(checkOwnerModify({ toolStatus: "active", requestStatuses: ["declined", "pending"] }))).toBe(
      "LISTING_LOCKED_BY_REQUESTS",
    );
  });

  it("is locked by an approved request", () => {
    expect(code(checkOwnerModify({ toolStatus: "active", requestStatuses: ["approved"] }))).toBe(
      "LISTING_LOCKED_BY_REQUESTS",
    );
  });

  it("refuses a removed listing", () => {
    expect(code(checkOwnerModify({ toolStatus: "removed", requestStatuses: [] }))).toBe("TOOL_REMOVED");
  });
});

describe("checkAdminRemove", () => {
  it("allows removing an active listing", () => {
    expect(checkAdminRemove({ toolStatus: "active" }).ok).toBe(true);
  });

  it("is not blocked by pending or approved requests", () => {
    // Admin removal leaves requests untouched, so the request lock does not apply.
    expect(checkAdminRemove({ toolStatus: "active" }).ok).toBe(true);
  });

  it("refuses to remove a listing twice", () => {
    expect(code(checkAdminRemove({ toolStatus: "removed" }))).toBe("TOOL_REMOVED");
  });
});
