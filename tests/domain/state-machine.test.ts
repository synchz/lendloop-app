import { describe, expect, it } from "vitest";

import { BORROW_STATUSES } from "../../convex/domain/catalog";
import {
  actorFor,
  authorizeTransition,
  canTransition,
  isTerminalStatus,
} from "../../convex/domain/stateMachine";

/*
 * Borrow request state machine (REQ-020-AC1, REQ-020-AC2, REQ-020-AC4).
 *
 *   pending  -> approved  (owner only)
 *   pending  -> declined  (owner only)
 *   approved -> returned  (owner or borrower)
 *
 * "declined" and "returned" are terminal. There is no borrower cancellation.
 */

const OWNER = { isOwner: true, isBorrower: false };
const BORROWER = { isOwner: false, isBorrower: true };
const STRANGER = { isOwner: false, isBorrower: false };

const VALID_EDGES = new Set(["pending>approved", "pending>declined", "approved>returned"]);

function code(result: { ok: boolean; code?: string }): string | null {
  return result.ok ? null : (result.code ?? null);
}

describe("REQ-020-AC1: the documented transitions", () => {
  it("freezes the status list", () => {
    expect([...BORROW_STATUSES]).toEqual(["pending", "approved", "declined", "returned"]);
  });

  it("allows exactly three transitions out of the 16 pairs", () => {
    for (const from of BORROW_STATUSES) {
      for (const to of BORROW_STATUSES) {
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(VALID_EDGES.has(`${from}>${to}`));
      }
    }
  });

  it("marks declined and returned as terminal", () => {
    expect(isTerminalStatus("declined")).toBe(true);
    expect(isTerminalStatus("returned")).toBe(true);
    expect(isTerminalStatus("pending")).toBe(false);
    expect(isTerminalStatus("approved")).toBe(false);
  });

  it("has no cancellation transition for any status", () => {
    for (const from of BORROW_STATUSES) {
      expect(canTransition(from, "cancelled" as never)).toBe(false);
    }
  });

  it("rejects unknown statuses on either side", () => {
    expect(canTransition("unknown" as never, "approved")).toBe(false);
    expect(canTransition("pending", "unknown" as never)).toBe(false);
    expect(canTransition("__proto__" as never, "approved")).toBe(false);
    expect(canTransition("constructor" as never, "approved")).toBe(false);
  });
});

describe("REQ-020-AC2: owner decisions", () => {
  it("lets the owner approve and decline a pending request", () => {
    expect(authorizeTransition({ from: "pending", to: "approved", actor: OWNER }).ok).toBe(true);
    expect(authorizeTransition({ from: "pending", to: "declined", actor: OWNER }).ok).toBe(true);
  });

  it("forbids the borrower from approving or declining", () => {
    expect(code(authorizeTransition({ from: "pending", to: "approved", actor: BORROWER }))).toBe("FORBIDDEN");
    expect(code(authorizeTransition({ from: "pending", to: "declined", actor: BORROWER }))).toBe("FORBIDDEN");
  });

  it("forbids a stranger from every transition", () => {
    for (const [from, to] of [
      ["pending", "approved"],
      ["pending", "declined"],
      ["approved", "returned"],
    ] as const) {
      expect(code(authorizeTransition({ from, to, actor: STRANGER })), `${from} -> ${to}`).toBe("FORBIDDEN");
    }
  });
});

describe("REQ-020-AC2: returning a loan", () => {
  it("lets the owner or the borrower mark an approved loan returned", () => {
    expect(authorizeTransition({ from: "approved", to: "returned", actor: OWNER }).ok).toBe(true);
    expect(authorizeTransition({ from: "approved", to: "returned", actor: BORROWER }).ok).toBe(true);
  });

  it("does not let a pending request be returned", () => {
    expect(code(authorizeTransition({ from: "pending", to: "returned", actor: OWNER }))).toBe(
      "INVALID_STATE_TRANSITION",
    );
    expect(code(authorizeTransition({ from: "pending", to: "returned", actor: BORROWER }))).toBe(
      "INVALID_STATE_TRANSITION",
    );
  });

  it("does not let an approved loan be declined or sent back to pending", () => {
    for (const to of ["declined", "pending", "approved"] as const) {
      expect(code(authorizeTransition({ from: "approved", to, actor: OWNER })), to).toBe(
        "INVALID_STATE_TRANSITION",
      );
    }
  });
});

describe("REQ-020-AC2: terminal states reject every transition", () => {
  it.each(["declined", "returned"] as const)("rejects all moves out of %s for owner and borrower", (from) => {
    for (const to of BORROW_STATUSES) {
      for (const actor of [OWNER, BORROWER]) {
        expect(code(authorizeTransition({ from, to, actor })), `${from} -> ${to}`).toBe(
          "INVALID_STATE_TRANSITION",
        );
      }
    }
  });

  it("does not reveal the state of a request to a stranger", () => {
    for (const from of BORROW_STATUSES) {
      for (const to of BORROW_STATUSES) {
        expect(code(authorizeTransition({ from, to, actor: STRANGER }))).toBe("FORBIDDEN");
      }
    }
  });

  it("rejects a status the machine does not know", () => {
    expect(
      code(authorizeTransition({ from: "cancelled" as never, to: "returned", actor: OWNER })),
    ).toBe("INVALID_STATE_TRANSITION");
    expect(
      code(authorizeTransition({ from: "approved", to: "cancelled" as never, actor: BORROWER })),
    ).toBe("INVALID_STATE_TRANSITION");
  });
});

describe("actorFor: derived from stored ids, never from input", () => {
  it("recognizes the owner, the borrower and a stranger", () => {
    expect(actorFor("u_owner", { ownerId: "u_owner", borrowerId: "u_borrower" })).toEqual(OWNER);
    expect(actorFor("u_borrower", { ownerId: "u_owner", borrowerId: "u_borrower" })).toEqual(BORROWER);
    expect(actorFor("u_other", { ownerId: "u_owner", borrowerId: "u_borrower" })).toEqual(STRANGER);
  });

  it("never treats an empty caller id as a participant", () => {
    expect(actorFor("", { ownerId: "", borrowerId: "" })).toEqual(STRANGER);
  });
});
