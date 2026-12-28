/*
 * Stable error codes. Pure data: no framework imports, no messages, no stack
 * traces and no user data, so callers can rely on the code alone.
 *
 * Every code is ASCII, upper case and at most 64 characters. Codes are part of
 * the public contract: add new ones, never rename or reuse one.
 */
export const ERROR_CODES = {
  // Identity and authorization.
  UNAUTHENTICATED: "UNAUTHENTICATED",
  FORBIDDEN: "FORBIDDEN",
  USER_NOT_FOUND: "USER_NOT_FOUND",
  // Lifecycle and state.
  INVALID_STATE_TRANSITION: "INVALID_STATE_TRANSITION",
  TOOL_REMOVED: "TOOL_REMOVED",
  TOOL_NOT_FOUND: "TOOL_NOT_FOUND",
  REQUEST_NOT_FOUND: "REQUEST_NOT_FOUND",
  LISTING_LOCKED_BY_REQUESTS: "LISTING_LOCKED_BY_REQUESTS",
  LISTING_HAS_OPEN_REQUESTS: "LISTING_HAS_OPEN_REQUESTS",
  // Borrowing rules.
  SELF_BORROW_FORBIDDEN: "SELF_BORROW_FORBIDDEN",
  DATE_OVERLAP: "DATE_OVERLAP",
  OVERDUE_LOAN_BLOCKING: "OVERDUE_LOAN_BLOCKING",
  REQUEST_WINDOW_EXPIRED: "REQUEST_WINDOW_EXPIRED",
  // Pending-request limits (Decision 0012).
  DUPLICATE_PENDING_REQUEST: "DUPLICATE_PENDING_REQUEST",
  PENDING_REQUEST_LIMIT_REACHED: "PENDING_REQUEST_LIMIT_REACHED",
  // Automation contract v1 (signed HTTP endpoints). These are the only codes an
  // automation response may carry.
  INVALID_SIGNATURE: "INVALID_SIGNATURE",
  STALE_TIMESTAMP: "STALE_TIMESTAMP",
  INVALID_PAYLOAD: "INVALID_PAYLOAD",
  INVALID_HEADERS: "INVALID_HEADERS",
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  UNSUPPORTED_MEDIA_TYPE: "UNSUPPORTED_MEDIA_TYPE",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  EVENT_ID_MISMATCH: "EVENT_ID_MISMATCH",
  EVENT_NOT_FOUND: "EVENT_NOT_FOUND",
  IDEMPOTENCY_KEY_REUSED: "IDEMPOTENCY_KEY_REUSED",
  CALLBACK_STATE_CONFLICT: "CALLBACK_STATE_CONFLICT",
  AUTOMATION_NOT_CONFIGURED: "AUTOMATION_NOT_CONFIGURED",
  INTERNAL_ERROR: "INTERNAL_ERROR",
  // Input validation.
  INVALID_DATE: "INVALID_DATE",
  INVALID_DATE_RANGE: "INVALID_DATE_RANGE",
  INVALID_CATEGORY: "INVALID_CATEGORY",
  INVALID_CONDITION: "INVALID_CONDITION",
  INVALID_TOOL_NAME: "INVALID_TOOL_NAME",
  INVALID_TOOL_DESCRIPTION: "INVALID_TOOL_DESCRIPTION",
  VALIDATION_ERROR: "VALIDATION_ERROR",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** The only payload an error may carry: its code. */
export function errorData(code: ErrorCode): { code: ErrorCode } {
  return { code };
}

/*
 * Result of a pure rule check. Domain code never throws for a rule failure;
 * the Convex layer turns a failure into a ConvexError with `errorData`.
 */
export type Failure = { ok: false; code: ErrorCode };
export type Success<T> = { ok: true; value: T };
export type Result<T> = Success<T> | Failure;

export function ok<T>(value: T): Success<T> {
  return { ok: true, value };
}

export function fail(code: ErrorCode): Failure {
  return { ok: false, code };
}
