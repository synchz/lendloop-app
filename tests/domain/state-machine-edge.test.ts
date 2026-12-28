import { describe, expect, it } from "vitest";

import { checkApproval, isToolCurrentlyAvailable, type Loan } from "../../convex/domain/availability";
import { BORROW_STATUSES, type BorrowStatus } from "../../convex/domain/catalog";
import { roleForSubject } from "../../convex/domain/authorization";
import { checkAdminRemove, checkOwnerEdit, checkOwnerRemove } from "../../convex/domain/listing";
import {
  actorFor,
  authorizeTransition,
  canTransition,
  isTerminalStatus,
  type Actor,
} from "../../convex/domain/stateMachine";

/*
 * Additional negative cases for the state machine, forged actors, admin
 * limits, removed tools and the listing lock (REQ-020-AC1, REQ-020-AC2,
 * REQ-020-AC4). Users are synthetic.
 */

const REQUEST = { ownerId: "u_owner", borrowerId: "u_borrower" };
const ADMIN_ID = "u_admin";
const OTHER_ID = "u_other";
const TODAY = "2026-12-28";

function code(result: { ok: boolean; code?: string }): string | null {
  return result.ok ? null : (result.code ?? null);
}

const EDGES = new Set(["pending>approved", "pending>declined", "approved>returned"]);
const OWNER_ONLY = new Set(["pending>approved", "pending>declined"]);

describe("full transition matrix for every actor kind", () => {
  const actors: Array<[string, Actor]> = [
    ["owner", { isOwner: true, isBorrower: false }],
    ["borrower", { isOwner: false, isBorrower: true }],
    ["stranger", { isOwner: false, isBorrower: false }],
  ];

  it.each(actors)("%s gets the expected result for all 16 pairs", (name, actor) => {
    for (const from of BORROW_STATUSES) {
      for (const to of BORROW_STATUSES) {
        const key = `${from}>${to}`;
        let expected: string | null;
        if (!actor.isOwner && !actor.isBorrower) expected = "FORBIDDEN";
        else if (!EDGES.has(key)) expected = "INVALID_STATE_TRANSITION";
        else if (OWNER_ONLY.has(key) && !actor.isOwner) expected = "FORBIDDEN";
        else expected = null;
        expect(code(authorizeTransition({ from, to, actor })), `${name} ${key}`).toBe(expected);
      }
    }
  });

  it("a caller who is both owner and borrower follows the owner rules", () => {
    const both: Actor = { isOwner: true, isBorrower: true };
    expect(authorizeTransition({ from: "pending", to: "approved", actor: both }).ok).toBe(true);
    expect(code(authorizeTransition({ from: "declined", to: "approved", actor: both }))).toBe(
      "INVALID_STATE_TRANSITION",
    );
  });
});

describe("terminal states", () => {
  it.each(["declined", "returned"] as const)("%s allows no transition at all", (from) => {
    expect(isTerminalStatus(from)).toBe(true);
    for (const to of BORROW_STATUSES) {
      expect(canTransition(from, to), `${from} -> ${to}`).toBe(false);
    }
  });

  it("does not allow re-declining, re-approving or reopening", () => {
    const owner: Actor = { isOwner: true, isBorrower: false };
    expect(code(authorizeTransition({ from: "declined", to: "declined", actor: owner }))).toBe("INVALID_STATE_TRANSITION");
    expect(code(authorizeTransition({ from: "declined", to: "approved", actor: owner }))).toBe("INVALID_STATE_TRANSITION");
    expect(code(authorizeTransition({ from: "returned", to: "returned", actor: owner }))).toBe("INVALID_STATE_TRANSITION");
    expect(code(authorizeTransition({ from: "returned", to: "pending", actor: owner }))).toBe("INVALID_STATE_TRANSITION");
  });

  it("a repeated return, as a duplicate write, is rejected for owner and borrower", () => {
    for (const actor of [
      { isOwner: true, isBorrower: false },
      { isOwner: false, isBorrower: true },
    ]) {
      expect(code(authorizeTransition({ from: "returned", to: "returned", actor }))).toBe("INVALID_STATE_TRANSITION");
    }
  });

  it("same-state transitions are never allowed", () => {
    for (const status of BORROW_STATUSES) {
      expect(canTransition(status, status), status).toBe(false);
    }
  });

  it("inherited object keys and odd values are not statuses", () => {
    for (const odd of ["toString", "hasOwnProperty", "valueOf", "__proto__", "", "PENDING", "pending ", undefined, null, 0, {}]) {
      expect(isTerminalStatus(odd as never), String(odd)).toBe(false);
      expect(canTransition(odd as never, "approved"), String(odd)).toBe(false);
      expect(canTransition("pending", odd as never), String(odd)).toBe(false);
    }
  });
});

describe("forged actors and ids", () => {
  it("an extra role or admin flag on the actor does not grant anything", () => {
    const forged = { isOwner: false, isBorrower: false, role: "admin", isAdmin: true, trusted: true } as unknown as Actor;
    for (const [from, to] of [
      ["pending", "approved"],
      ["pending", "declined"],
      ["approved", "returned"],
    ] as const) {
      expect(code(authorizeTransition({ from, to, actor: forged })), `${from}>${to}`).toBe("FORBIDDEN");
    }
  });

  it("actorFor ignores everything except the two stored ids", () => {
    const forgedRequest = { ...REQUEST, role: "admin", ownerId: "u_owner" } as typeof REQUEST;
    expect(actorFor(OTHER_ID, forgedRequest)).toEqual({ isOwner: false, isBorrower: false });
  });

  it("matches ids exactly: case, whitespace and look-alikes are strangers", () => {
    for (const caller of ["U_OWNER", "u_owner ", " u_owner", "u_owner\n", "u_owne", "u_owner2", "u_оwner"]) {
      expect(actorFor(caller, REQUEST), JSON.stringify(caller)).toEqual({ isOwner: false, isBorrower: false });
    }
  });

  it("an empty caller id is a stranger even next to non-empty stored ids", () => {
    expect(actorFor("", REQUEST)).toEqual({ isOwner: false, isBorrower: false });
  });

  it("a stranger cannot learn the status of someone else's request from the error", () => {
    const stranger = actorFor(OTHER_ID, REQUEST);
    const codes = new Set<string | null>();
    for (const from of BORROW_STATUSES) {
      for (const to of BORROW_STATUSES) {
        codes.add(code(authorizeTransition({ from, to, actor: stranger })));
      }
    }
    expect([...codes]).toEqual(["FORBIDDEN"]);
  });
});

describe("admin has no approval or return powers", () => {
  const allowlist = new Set([ADMIN_ID]);

  it("recognizes the admin only from the server allowlist", () => {
    expect(roleForSubject(ADMIN_ID, allowlist)).toBe("admin");
    expect(roleForSubject(OTHER_ID, allowlist)).toBe("user");
    expect(roleForSubject("", new Set([""]))).toBe("user");
  });

  it("an admin who is not a party to the request cannot approve, decline or return", () => {
    const actor = actorFor(ADMIN_ID, REQUEST);
    expect(actor).toEqual({ isOwner: false, isBorrower: false });
    for (const [from, to] of [
      ["pending", "approved"],
      ["pending", "declined"],
      ["approved", "returned"],
    ] as const) {
      expect(code(authorizeTransition({ from, to, actor })), `${from}>${to}`).toBe("FORBIDDEN");
    }
  });

  it("an admin who is the borrower still cannot approve or decline, but may return as borrower", () => {
    const actor = actorFor(ADMIN_ID, { ownerId: "u_owner", borrowerId: ADMIN_ID });
    expect(code(authorizeTransition({ from: "pending", to: "approved", actor }))).toBe("FORBIDDEN");
    expect(code(authorizeTransition({ from: "pending", to: "declined", actor }))).toBe("FORBIDDEN");
    expect(authorizeTransition({ from: "approved", to: "returned", actor }).ok).toBe(true);
  });
});

describe("removed tool: approval blocked, return of an approved loan allowed", () => {
  const pending = { id: "r1", status: "pending" as const, startDate: "2026-12-30", endDate: "2026-12-31" };

  it("blocks approval with TOOL_REMOVED", () => {
    expect(code(checkApproval({ toolStatus: "removed", request: pending, otherLoans: [], today: TODAY }))).toBe(
      "TOOL_REMOVED",
    );
  });

  it("still lets the owner and the borrower return an approved loan", () => {
    // The transition rules take no tool status, so removal cannot block a return.
    expect(authorizeTransition({ from: "approved", to: "returned", actor: actorFor("u_owner", REQUEST) }).ok).toBe(true);
    expect(authorizeTransition({ from: "approved", to: "returned", actor: actorFor("u_borrower", REQUEST) }).ok).toBe(true);
  });

  it("does not let a stranger or an admin return it", () => {
    for (const caller of [OTHER_ID, ADMIN_ID]) {
      expect(code(authorizeTransition({ from: "approved", to: "returned", actor: actorFor(caller, REQUEST) }))).toBe(
        "FORBIDDEN",
      );
    }
  });

  it("an overdue approved loan on a removed tool keeps the tool unavailable until returned", () => {
    const overdue: Loan = { id: "a", startDate: "2026-12-01", endDate: "2026-12-10", status: "approved" };
    expect(isToolCurrentlyAvailable({ toolStatus: "removed", loans: [overdue], today: TODAY })).toBe(false);
  });
});

describe("listing lock: LISTING_LOCKED_BY_REQUESTS (edit) and LISTING_HAS_OPEN_REQUESTS (remove)", () => {
  const STATUSES = BORROW_STATUSES as readonly BorrowStatus[];

  it("matches the expectation for every combination of up to three statuses", () => {
    const lists: BorrowStatus[][] = [[]];
    for (const a of STATUSES) {
      lists.push([a]);
      for (const b of STATUSES) {
        lists.push([a, b]);
        for (const c of STATUSES) lists.push([a, b, c]);
      }
    }
    for (const requestStatuses of lists) {
      const locked = requestStatuses.some((s) => s === "pending" || s === "approved");
      expect(code(checkOwnerEdit({ toolStatus: "active", requestStatuses })), requestStatuses.join(",")).toBe(
        locked ? "LISTING_LOCKED_BY_REQUESTS" : null,
      );
      expect(code(checkOwnerRemove({ toolStatus: "active", requestStatuses })), requestStatuses.join(",")).toBe(
        locked ? "LISTING_HAS_OPEN_REQUESTS" : null,
      );
    }
  });

  it("one pending request among many closed ones still locks the listing", () => {
    const requestStatuses: BorrowStatus[] = [...Array<BorrowStatus>(50).fill("returned"), "declined", "pending"];
    expect(code(checkOwnerEdit({ toolStatus: "active", requestStatuses }))).toBe("LISTING_LOCKED_BY_REQUESTS");
    expect(code(checkOwnerRemove({ toolStatus: "active", requestStatuses }))).toBe("LISTING_HAS_OPEN_REQUESTS");
  });

  it("unlocks only after every pending and approved request is closed", () => {
    expect(code(checkOwnerEdit({ toolStatus: "active", requestStatuses: ["approved", "returned"] }))).toBe(
      "LISTING_LOCKED_BY_REQUESTS",
    );
    expect(code(checkOwnerRemove({ toolStatus: "active", requestStatuses: ["approved", "returned"] }))).toBe(
      "LISTING_HAS_OPEN_REQUESTS",
    );
    expect(checkOwnerEdit({ toolStatus: "active", requestStatuses: ["returned", "returned"] }).ok).toBe(true);
    expect(checkOwnerRemove({ toolStatus: "active", requestStatuses: ["returned", "returned"] }).ok).toBe(true);
  });

  it("a removed tool reports TOOL_REMOVED even when requests would also lock it", () => {
    expect(code(checkOwnerEdit({ toolStatus: "removed", requestStatuses: ["approved", "pending"] }))).toBe("TOOL_REMOVED");
    expect(code(checkOwnerRemove({ toolStatus: "removed", requestStatuses: ["approved", "pending"] }))).toBe("TOOL_REMOVED");
  });

  it("fails closed for an unknown tool status", () => {
    expect(code(checkOwnerEdit({ toolStatus: "archived" as never, requestStatuses: [] }))).toBe("TOOL_REMOVED");
    expect(code(checkOwnerRemove({ toolStatus: "archived" as never, requestStatuses: [] }))).toBe("TOOL_REMOVED");
    expect(code(checkAdminRemove({ toolStatus: "archived" as never }))).toBe("TOOL_REMOVED");
    expect(code(checkAdminRemove({ toolStatus: undefined as never }))).toBe("TOOL_REMOVED");
  });

  it("an admin removal is not subject to the owner lock and cannot be repeated", () => {
    expect(checkAdminRemove({ toolStatus: "active" }).ok).toBe(true);
    expect(code(checkAdminRemove({ toolStatus: "removed" }))).toBe("TOOL_REMOVED");
  });
});
