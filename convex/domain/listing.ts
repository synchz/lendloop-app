/*
 * Listing lifecycle rules. Pure functions: no framework imports.
 *
 * A listing is never physically deleted. Removal sets status "removed".
 * - The owner may edit an active listing only while it has no pending or
 *   approved request (LISTING_LOCKED_BY_REQUESTS), and may remove it only under
 *   the same condition (LISTING_HAS_OPEN_REQUESTS).
 * - An admin may remove any active listing. Requests are left untouched:
 *   pending requests stay pending (approval then fails with TOOL_REMOVED) and
 *   approved loans stay approved and can still be marked returned.
 */
import type { BorrowStatus, ToolStatus } from "./catalog";
import { fail, ok, type Result } from "./errors";

type OwnerListingInput = {
  toolStatus: ToolStatus;
  requestStatuses: readonly BorrowStatus[];
};

function hasOpenRequest(requestStatuses: readonly BorrowStatus[]): boolean {
  return requestStatuses.some((status) => status === "pending" || status === "approved");
}

export function checkOwnerEdit(input: OwnerListingInput): Result<true> {
  if (input.toolStatus !== "active") return fail("TOOL_REMOVED");
  return hasOpenRequest(input.requestStatuses) ? fail("LISTING_LOCKED_BY_REQUESTS") : ok(true);
}

export function checkOwnerRemove(input: OwnerListingInput): Result<true> {
  if (input.toolStatus !== "active") return fail("TOOL_REMOVED");
  return hasOpenRequest(input.requestStatuses) ? fail("LISTING_HAS_OPEN_REQUESTS") : ok(true);
}

export function checkAdminRemove(input: { toolStatus: ToolStatus }): Result<true> {
  return input.toolStatus === "active" ? ok(true) : fail("TOOL_REMOVED");
}
