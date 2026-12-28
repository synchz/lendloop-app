/*
 * Frozen vocabularies and limits. Pure data: no framework imports.
 *
 * convex/lib/validators.ts mirrors these lists as Convex validators and a test
 * checks that the two stay identical.
 */
export const TOOL_CATEGORIES = [
  "tools",
  "electronics",
  "kitchen",
  "garden",
  "sports",
  "outdoor",
  "home",
  "other",
] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

export const TOOL_CONDITIONS = ["new", "good", "fair", "needs_repair"] as const;
export type ToolCondition = (typeof TOOL_CONDITIONS)[number];

// A listing is never deleted; removal is a status change.
export const TOOL_STATUSES = ["active", "removed"] as const;
export type ToolStatus = (typeof TOOL_STATUSES)[number];

export const BORROW_STATUSES = ["pending", "approved", "declined", "returned"] as const;
export type BorrowStatus = (typeof BORROW_STATUSES)[number];

export const OUTBOX_STATUSES = ["pending", "delivering", "sent", "exhausted"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const LIMITS = {
  TOOL_NAME_MIN: 2,
  TOOL_NAME_MAX: 80,
  TOOL_DESCRIPTION_MAX: 500,
  CLERK_SUBJECT_MIN: 1,
  CLERK_SUBJECT_MAX: 255,
  // Longest loan, counted in inclusive calendar days.
  MAX_LOAN_DAYS: 14,
  // Latest start date, in calendar days after today (UTC).
  MAX_START_DAYS_AHEAD: 90,
  // Most open (pending) requests one borrower may hold across all tools
  // (Decision 0012). Declined, approved and returned requests do not count.
  MAX_PENDING_REQUESTS_PER_BORROWER: 10,
  // Most rows My requests and Incoming requests read, newest first.
  REQUEST_LIST_LIMIT: 200,
} as const;
