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

/** An instant as a UTC date and time to the second: "2026-12-28 09:00:12 UTC". */
export function utcSecond(instantMs: number): string {
  const iso = new Date(instantMs).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

const FAILURE_CLASS_LABELS: Readonly<Record<string, string>> = {
  transient: "transient",
  permanent: "permanent",
  unknown: "unknown",
};

/** The failure class in words; an unexpected value reads "unknown". */
export function failureClassLabel(value: string): string {
  return Object.hasOwn(FAILURE_CLASS_LABELS, value) ? FAILURE_CLASS_LABELS[value] : "unknown";
}
