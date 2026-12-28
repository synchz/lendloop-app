/*
 * Overdue selection rules. Pure functions: no framework imports, no clock, no
 * environment and no randomness. The caller supplies every time (as a UTC date
 * derived from an instant it was given), so every result is reproducible. The
 * server reads its clock in the HTTP layer and passes the instant down.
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
  // How long a loan stays reserved for the reminder date once a page has handed it
  // out: 30 minutes. Longer than a normal workflow run, much shorter than a day, so
  // a run that fetched loans and then failed before it sent can be followed by a
  // catch-up run once the time is over. A retry of the same query (same event id) is
  // answered with the same page and does not wait for the reservation to end.
  RESERVATION_MS: 30 * 60 * 1000,
  // The cursor is the reminder date, "_", then "c1_" plus the request id written as
  // lower case hex, so it stays inside the contract's 1..128 characters of
  // A-Z a-z 0-9 _ -. This is the longest request id that fits:
  // (128 - 10 - 1 - 3) / 2.
  CURSOR_PREFIX: "c1_",
  CURSOR_ID_MAX: 57,
  // Used when a stored tool name has nothing printable left after sanitizing.
  FALLBACK_TOOL_NAME: "Tool",
} as const;

// 9999-12-31T23:59:59.999Z, the last instant the date rules can write.
const CLOCK_MAX_MS = 253_402_300_799_999;

/** The UTC day key of an instant: the reminder date for a run at that time. */
export function reminderDateFor(nowMs: number): string {
  return todayUtc(nowMs);
}

/*
 * True for a clock value the server may act on: a finite safe integer, not before
 * 1970 and inside the range of dates the rules can write. The HTTP layer reads the
 * server clock and passes it on; the selection checks it again.
 */
export function isValidClockValue(nowMs: unknown): nowMs is number {
  return typeof nowMs === "number" && Number.isSafeInteger(nowMs) && nowMs >= 0 && nowMs <= CLOCK_MAX_MS;
}

/* ---------- reservation ---------- */

/** When a reservation made at `nowMs` ends. */
export function reservationExpiry(nowMs: number): number {
  return nowMs + OVERDUE.RESERVATION_MS;
}

export type ReminderRowState = { outcome: string; reservedUntil?: number | undefined };

/*
 * What a page does with a loan that is overdue, given the reminder row for the
 * loan and the reminder date, if there is one.
 * - "reserve": there is no row. Insert a reserved row and return the loan.
 * - "renew": the row is a reservation that has ended (it is over at its expiry
 *   instant and later) and no outcome was recorded. Move its expiry and return
 *   the loan; there is still one row for the loan and day.
 * - "skip": a reservation that has not ended, or a recorded outcome (sent, failed
 *   or skipped). The loan is not returned.
 * A reserved row with no usable expiry counts as ended, so it cannot hold a loan
 * for ever.
 */
export type ReservationDecision = "reserve" | "renew" | "skip";

export function reservationDecision(existing: ReminderRowState | null, nowMs: number): ReservationDecision {
  if (existing === null) return "reserve";
  if (existing.outcome !== "reserved") return "skip";
  const until = existing.reservedUntil;
  return typeof until === "number" && Number.isFinite(until) && until > nowMs ? "skip" : "renew";
}

/*
 * Whether a reminder row is still held by the query that was answered at
 * `queryTimeMs` (the time its reservations were made). Used when that query is
 * replayed at `nowMs`: a loan stays on the replayed page only while its row is
 * - still a reservation (no outcome was recorded),
 * - the one that query made (it was last reserved at that same time and ends where
 *   a reservation made then ends, so a later query that took the loan over does
 *   not count), and
 * - not over (it ends after `nowMs`; at the expiry instant and later it is over).
 * A missing row, a recorded outcome, an ended reservation and a reservation made by
 * another query all mean the loan is not held by this query any more.
 */
export function isStillReservedBy(
  row: { outcome: string; receivedAt: number; reservedUntil?: number | undefined } | null,
  queryTimeMs: number,
  nowMs: number,
): boolean {
  if (row === null || row.outcome !== "reserved") return false;
  if (row.receivedAt !== queryTimeMs) return false;
  const until = row.reservedUntil;
  if (typeof until !== "number" || until !== reservationExpiry(queryTimeMs)) return false;
  return until > nowMs;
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

/*
 * The cursor the server issues: the reminder date of the run, "_", then the position
 * cursor above. One run keeps one reminder date across its pages, and a cursor from
 * another UTC date can be told apart and refused. Null when the date or the id
 * cannot be written.
 */
export function issueOverdueCursor(requestId: string, reminderDateUtc: string): string | null {
  if (!isValidDateString(reminderDateUtc)) return null;
  const position = encodeOverdueCursor(requestId);
  return position === null ? null : `${reminderDateUtc}_${position}`;
}

const ISSUED_CURSOR = /^(\d{4}-\d{2}-\d{2})_(c1_[0-9a-f]+)$/;

/*
 * The date and request id an issued cursor names, or null when the text is not a
 * cursor this module made (a position with no date, another shape, an impossible
 * date or an id that cannot be read).
 */
export function readOverdueCursor(cursor: unknown): { requestId: string; reminderDateUtc: string } | null {
  if (typeof cursor !== "string") return null;
  const match = ISSUED_CURSOR.exec(cursor);
  if (match === null || !isValidDateString(match[1])) return null;
  const requestId = decodeOverdueCursor(match[2]);
  return requestId === null ? null : { requestId, reminderDateUtc: match[1] };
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
