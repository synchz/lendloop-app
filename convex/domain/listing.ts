/*
 * Listing lifecycle rules. Pure functions: no framework imports.
 *
 * A listing is never physically deleted. Removal sets status "removed".
 * - The owner may edit or archive an active listing only while it has no
 *   pending or approved request.
 * - An admin may remove any active listing. Requests are left untouched:
 *   pending requests stay pending (approval then fails with TOOL_REMOVED) and
 *   approved loans stay approved and can still be marked returned.
 */
import type { BorrowStatus, ToolStatus } from "./catalog";
import { fail, ok, type Result } from "./errors";

export function checkOwnerModify(input: {
  toolStatus: ToolStatus;
  requestStatuses: readonly BorrowStatus[];
}): Result<true> {
  if (input.toolStatus !== "active") return fail("TOOL_REMOVED");
  const locked = input.requestStatuses.some((status) => status === "pending" || status === "approved");
  return locked ? fail("LISTING_LOCKED_BY_REQUESTS") : ok(true);
}

export function checkAdminRemove(input: { toolStatus: ToolStatus }): Result<true> {
  return input.toolStatus === "active" ? ok(true) : fail("TOOL_REMOVED");
}
