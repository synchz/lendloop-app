import { ConvexError, v } from "convex/values";

import { errorData, type ErrorCode, type Result } from "../domain/errors";

/*
 * Reusable Convex runtime validators and safe error helpers.
 *
 * Convex validators check shape and enum membership. Lengths, dates, text rules
 * and state transitions are checked by convex/domain and must be run inside the
 * function (see validateToolInput, validateRequestDates, authorizeTransition).
 *
 * The enum literals below mirror convex/domain/catalog.ts; a test keeps them
 * identical. Argument shapes deliberately contain no owner, borrower, role,
 * trusted flag, status, availability or overdue field: the server derives those.
 */

export const categoryValidator = v.union(
  v.literal("tools"),
  v.literal("electronics"),
  v.literal("kitchen"),
  v.literal("garden"),
  v.literal("sports"),
  v.literal("outdoor"),
  v.literal("home"),
  v.literal("other"),
);

export const conditionValidator = v.union(
  v.literal("new"),
  v.literal("good"),
  v.literal("fair"),
  v.literal("needs_repair"),
);

export const toolStatusValidator = v.union(v.literal("active"), v.literal("removed"));

export const borrowStatusValidator = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("returned"),
);

export const outboxStatusValidator = v.union(
  v.literal("pending"),
  v.literal("delivering"),
  v.literal("sent"),
  v.literal("exhausted"),
);

// Tool content supplied by the owner. Length and text rules: validateToolInput.
const toolContentArgs = {
  name: v.string(),
  category: categoryValidator,
  condition: conditionValidator,
  description: v.optional(v.string()),
};

export const createToolArgs = { ...toolContentArgs };

export const updateToolArgs = { toolId: v.id("tools"), ...toolContentArgs };

export const removeToolArgs = { toolId: v.id("tools") };

// Dates are YYYY-MM-DD strings; validateRequestDates checks them.
export const createBorrowRequestArgs = {
  toolId: v.id("tools"),
  startDate: v.string(),
  endDate: v.string(),
};

// Approve, decline and return are separate functions that each fix the target
// status, so the client can only name the request.
export const requestTransitionArgs = { requestId: v.id("borrowRequests") };

/** Throw a ConvexError whose data is only the stable code. */
export function throwDomainError(code: ErrorCode): never {
  throw new ConvexError(errorData(code));
}

/** Return the value of a successful rule check, or throw its stable code. */
export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) return throwDomainError(result.code);
  return result.value;
}
