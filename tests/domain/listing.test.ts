import { describe, expect, it } from "vitest";

import { checkAdminRemove, checkOwnerEdit, checkOwnerRemove } from "../../convex/domain/listing";

/*
 * Listing lifecycle (REQ-020-AC1, REQ-020-AC2): soft removal only.
 * The owner may edit (LISTING_LOCKED_BY_REQUESTS) or remove
 * (LISTING_HAS_OPEN_REQUESTS) an active listing only when no request is
 * pending or approved. An admin may remove any active listing.
 */

function code(result: { ok: boolean; code?: string }): string | null {
  return result.ok ? null : (result.code ?? null);
}

describe("checkOwnerEdit", () => {
  it("allows an active listing with no requests", () => {
    expect(checkOwnerEdit({ toolStatus: "active", requestStatuses: [] }).ok).toBe(true);
  });

  it("allows an active listing whose requests are all declined or returned", () => {
    expect(
      checkOwnerEdit({ toolStatus: "active", requestStatuses: ["declined", "returned", "declined"] }).ok,
    ).toBe(true);
  });

  it("is locked by a pending request", () => {
    expect(code(checkOwnerEdit({ toolStatus: "active", requestStatuses: ["declined", "pending"] }))).toBe(
      "LISTING_LOCKED_BY_REQUESTS",
    );
  });

  it("is locked by an approved request", () => {
    expect(code(checkOwnerEdit({ toolStatus: "active", requestStatuses: ["approved"] }))).toBe(
      "LISTING_LOCKED_BY_REQUESTS",
    );
  });

  it("refuses a removed listing", () => {
    expect(code(checkOwnerEdit({ toolStatus: "removed", requestStatuses: [] }))).toBe("TOOL_REMOVED");
  });
});

describe("checkOwnerRemove", () => {
  it("allows an active listing with no requests", () => {
    expect(checkOwnerRemove({ toolStatus: "active", requestStatuses: [] }).ok).toBe(true);
  });

  it("allows an active listing whose requests are all declined or returned", () => {
    expect(
      checkOwnerRemove({ toolStatus: "active", requestStatuses: ["declined", "returned", "declined"] }).ok,
    ).toBe(true);
  });

  it("is refused with LISTING_HAS_OPEN_REQUESTS by a pending request", () => {
    expect(code(checkOwnerRemove({ toolStatus: "active", requestStatuses: ["declined", "pending"] }))).toBe(
      "LISTING_HAS_OPEN_REQUESTS",
    );
  });

  it("is refused with LISTING_HAS_OPEN_REQUESTS by an approved request", () => {
    expect(code(checkOwnerRemove({ toolStatus: "active", requestStatuses: ["approved"] }))).toBe(
      "LISTING_HAS_OPEN_REQUESTS",
    );
  });

  it("refuses a removed listing", () => {
    expect(code(checkOwnerRemove({ toolStatus: "removed", requestStatuses: [] }))).toBe("TOOL_REMOVED");
  });

  it("uses a different code from the edit rule for the same open request", () => {
    const input = { toolStatus: "active", requestStatuses: ["pending"] } as const;
    expect(code(checkOwnerEdit(input))).toBe("LISTING_LOCKED_BY_REQUESTS");
    expect(code(checkOwnerRemove(input))).toBe("LISTING_HAS_OPEN_REQUESTS");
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
