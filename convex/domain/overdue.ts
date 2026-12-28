/*
 * Overdue selection rules. Pure functions: no framework imports, no clock, no
 * environment and no randomness. The caller supplies every time (as a UTC date
 * derived from an instant it was given), so every result is reproducible.
 *
 * A loan is overdue when its request is approved and its end date is before the
 * server's UTC date. It becomes overdue at 00:00:00.000Z on the calendar day after
 * its end date. A returned loan is never overdue; pending and declined requests
 * were never loans. Overdue status is derived from stored data only: nothing here
 * accepts it from n8n or the client.
 *
 * One reminder is owed per loan per UTC day. The reminder key is
 * reminderKeyFor(requestId, reminderDateUtc), so the same loan on the same day
 * always has the same key.
 */
import { OVERDUE_QUERY_LIMIT_MAX, reminderKeyFor } from "./automationContract";
import { LIMITS } from "./catalog";
import { isOverdueOn, isValidDateString, todayUtc } from "./dates";
import { isSafeId } from "./events";
import { codePointLength, hasControlCharacter } from "./text";

export const OVERDUE = {
  // Most loans one page reads. A page may therefore hold fewer items than the
  // limit asked for (for example when many loans were already reminded today);
  // it then carries a cursor and the caller keeps asking until the cursor is null.
  SCAN_MAX: 200,
  // The cursor is "c1_" plus the request id written as lower case hex, so it stays
  // inside the contract's 1..128 characters of A-Z a-z 0-9 _ -. This is the longest
  // request id that fits: (128 - 3) / 2.
  CURSOR_PREFIX: "c1_",
  CURSOR_ID_MAX: 62,
  // Used when a stored tool name has nothing printable left after sanitizing.
  FALLBACK_TOOL_NAME: "Tool",
} as const;

/** The UTC day key of an instant: the reminder date for a run at that time. */
export function reminderDateFor(nowMs: number): string {
  return todayUtc(nowMs);
}

/*
 * True when the loan is approved and its end date is before `today` (a UTC date).
 * Anything else, including an unknown status or a malformed end date, is not
 * overdue. It does not throw.
 */
export function isOverdueLoan(loan: { status: string; endDate: string }, today: string): boolean {
  if (loan.status !== "approved") return false;
  if (!isValidDateString(loan.endDate) || !isValidDateString(today)) return false;
  return isOverdueOn(loan.endDate, today);
}

/** The page size the query accepts: a whole number from 1 to 100. */
export function isValidPageLimit(limit: unknown): limit is number {
  return typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 1 && limit <= OVERDUE_QUERY_LIMIT_MAX;
}

/* ---------- cursor ---------- */

const HEX = "0123456789abcdef";
const CURSOR_BODY = /^[0-9a-f]+$/;

/*
 * The cursor names the last loan a page looked at. It is the request id in hex
 * after a version prefix. Ids are printable ASCII (no space), so every character
 * is one byte. Returns null for an id that cannot be written this way.
 */
export function encodeOverdueCursor(requestId: string): string | null {
  if (typeof requestId !== "string" || requestId.length < 1 || requestId.length > OVERDUE.CURSOR_ID_MAX) return null;
  let hex = "";
  for (let index = 0; index < requestId.length; index += 1) {
    const code = requestId.charCodeAt(index);
    if (code < 0x21 || code > 0x7e) return null;
    hex += HEX[code >> 4] + HEX[code & 0x0f];
  }
  return `${OVERDUE.CURSOR_PREFIX}${hex}`;
}

/* The request id a cursor names, or null when the cursor is not one this module made. */
export function decodeOverdueCursor(cursor: unknown): string | null {
  if (typeof cursor !== "string" || !cursor.startsWith(OVERDUE.CURSOR_PREFIX)) return null;
  const body = cursor.slice(OVERDUE.CURSOR_PREFIX.length);
  if (body.length < 2 || body.length > OVERDUE.CURSOR_ID_MAX * 2 || body.length % 2 !== 0 || !CURSOR_BODY.test(body)) {
    return null;
  }
  let id = "";
  for (let index = 0; index < body.length; index += 2) {
    const code = parseInt(body.slice(index, index + 2), 16);
    if (code < 0x21 || code > 0x7e) return null;
    id += String.fromCharCode(code);
  }
  return id;
}

/* ---------- item ---------- */

/*
 * Makes a stored tool name safe to hand to a workflow: control, line separator,
 * lone surrogate and bidirectional characters are removed (the same set a listing
 * name and an event payload refuse), the text is normalized to NFC and trimmed,
 * and it is cut to the listing limit. A name with nothing left becomes a fixed
 * fallback, so a loan is never dropped because of its name.
 */
export function safeReminderToolName(name: string): string {
  const kept = Array.from(typeof name === "string" ? name : "").filter((character) => !hasControlCharacter(character));
  const cleaned = kept.join("").normalize("NFC").trim();
  const limited = codePointLength(cleaned) > LIMITS.TOOL_NAME_MAX ? Array.from(cleaned).slice(0, LIMITS.TOOL_NAME_MAX).join("").trim() : cleaned;
  return limited === "" ? OVERDUE.FALLBACK_TOOL_NAME : limited;
}

/*
 * One loan to remind about. This is the whole of it: the deterministic key, the
 * request id, the tool name as it was when the request was made, the due date and
 * the borrower's user reference (the same reference an event uses as its
 * recipient). No lender, no contact detail, no document.
 */
export type OverdueItem = {
  reminderKey: string;
  requestId: string;
  toolName: string;
  endDate: string;
  recipientUserId: string;
};

/*
 * Builds the item for one stored loan, copying only the allowlisted fields. Returns
 * null when an id cannot be used in a key (never the case for a Convex id).
 */
export function buildOverdueItem(
  loan: { _id: string; borrowerId: string; toolNameAtRequest: string; endDate: string },
  reminderDateUtc: string,
): OverdueItem | null {
  if (!isSafeId(loan._id) || !isSafeId(loan.borrowerId)) return null;
  return {
    reminderKey: reminderKeyFor(loan._id, reminderDateUtc),
    requestId: loan._id,
    toolName: safeReminderToolName(loan.toolNameAtRequest),
    endDate: loan.endDate,
    recipientUserId: loan.borrowerId,
  };
}
