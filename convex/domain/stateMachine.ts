/*
 * Borrow request state machine. Pure functions: no framework imports.
 *
 *   pending  -> approved   owner only
 *   pending  -> declined   owner only
 *   approved -> returned   owner or borrower
 *
 * "declined" and "returned" are terminal. There is no cancellation.
 * Availability, dates and tool status are checked in ./availability.
 */
import { BORROW_STATUSES, type BorrowStatus } from "./catalog";
import { fail, ok, type Result } from "./errors";

const ALLOWED_TRANSITIONS: Readonly<Record<BorrowStatus, readonly BorrowStatus[]>> = {
  pending: ["approved", "declined"],
  approved: ["returned"],
  declined: [],
  returned: [],
};

// Transitions that only the tool owner may make.
const OWNER_ONLY: ReadonlySet<string> = new Set(["pending>approved", "pending>declined"]);

export type Actor = { isOwner: boolean; isBorrower: boolean };

function isBorrowStatus(value: unknown): value is BorrowStatus {
  return typeof value === "string" && (BORROW_STATUSES as readonly string[]).includes(value);
}

export function isTerminalStatus(status: BorrowStatus): boolean {
  return isBorrowStatus(status) && ALLOWED_TRANSITIONS[status].length === 0;
}

/** True only for the three documented edges. Unknown statuses are never allowed. */
export function canTransition(from: BorrowStatus, to: BorrowStatus): boolean {
  if (!isBorrowStatus(from) || !isBorrowStatus(to)) return false;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/*
 * Derives the caller's relation to a request from stored ids. The ids come
 * from the database and the authenticated caller, never from arguments.
 */
export function actorFor(
  callerId: string,
  request: { ownerId: string; borrowerId: string },
): Actor {
  return {
    isOwner: callerId !== "" && callerId === request.ownerId,
    isBorrower: callerId !== "" && callerId === request.borrowerId,
  };
}

/*
 * Checks who may make a transition and whether the transition exists.
 * A caller who is neither owner nor borrower is refused first, so the state of
 * someone else's request is not revealed.
 */
export function authorizeTransition(input: {
  from: BorrowStatus;
  to: BorrowStatus;
  actor: Actor;
}): Result<true> {
  const { from, to, actor } = input;
  if (!actor.isOwner && !actor.isBorrower) return fail("FORBIDDEN");
  if (!canTransition(from, to)) return fail("INVALID_STATE_TRANSITION");
  if (OWNER_ONLY.has(`${from}>${to}`) && !actor.isOwner) return fail("FORBIDDEN");
  return ok(true);
}
