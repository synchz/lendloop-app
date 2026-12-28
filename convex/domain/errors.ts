/*
 * Stable error codes. Pure data: no framework imports, no messages, no stack
 * traces and no user data, so callers can rely on the code alone.
 */
export const ERROR_CODES = {
  UNAUTHENTICATED: "UNAUTHENTICATED",
  FORBIDDEN: "FORBIDDEN",
  USER_NOT_FOUND: "USER_NOT_FOUND",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export function errorData(code: ErrorCode): { code: ErrorCode } {
  return { code };
}
