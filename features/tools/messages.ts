/*
 * Plain-language text for the stable error codes the listing functions return.
 * The server decides; the UI only shows its answer. Unknown codes and errors
 * without a code get one generic message, so no technical detail is shown.
 */
export const GENERIC_ERROR_MESSAGE = "Something went wrong. Please try again.";

const MESSAGES: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Your session has ended. Please sign in again.",
  USER_NOT_FOUND: "Your account is not ready yet. Please try again.",
  // One message for another user's, a missing and a removed listing.
  TOOL_NOT_FOUND: "That listing is not available to change.",
  LISTING_LOCKED_BY_REQUESTS:
    "This listing has pending or approved requests, so it can't be edited until they are settled.",
  LISTING_HAS_OPEN_REQUESTS:
    "This listing has pending or approved requests, so it can't be removed until they are settled.",
  INVALID_TOOL_NAME:
    "Enter a name of 2 to 80 characters on one line, without control characters.",
  INVALID_TOOL_DESCRIPTION:
    "The description can be up to 500 characters of plain text, without control characters.",
  INVALID_CATEGORY: "Choose a category from the list.",
  INVALID_CONDITION: "Choose a condition from the list.",
};

export function describeToolError(code: unknown): string {
  if (typeof code === "string" && Object.hasOwn(MESSAGES, code)) return MESSAGES[code];
  return GENERIC_ERROR_MESSAGE;
}

/** The stable code carried by a Convex application error, or null. */
export function errorCodeOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("data" in error)) return null;
  const data = (error as { data: unknown }).data;
  if (typeof data !== "object" || data === null || !("code" in data)) return null;
  const code = (data as { code: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** "needs_repair" becomes "Needs repair". */
export function labelFor(value: string): string {
  const text = value.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
