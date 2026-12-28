import { GENERIC_ERROR_MESSAGE } from "@/features/tools/messages";

/*
 * Plain-language text for the stable error codes the admin functions give. The
 * server decides; the UI only shows its answer. Unknown codes and errors without
 * a code get one generic message, so no technical detail is shown.
 */
const MESSAGES: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Your session has ended. Please sign in again.",
  FORBIDDEN: "You are not allowed to do that.",
  TOOL_NOT_FOUND: "That listing no longer exists.",
  USER_NOT_FOUND: "That person could not be found.",
};

export function describeAdminError(code: unknown): string {
  if (typeof code === "string" && Object.hasOwn(MESSAGES, code)) return MESSAGES[code];
  return GENERIC_ERROR_MESSAGE;
}
