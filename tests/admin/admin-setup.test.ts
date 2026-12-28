// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN,
  anyApi,
  failureOf,
  freezeClock,
  outboxCount,
  ready,
  restoreClock,
  setup,
  tool,
  toolsRows,
  usersRows,
} from "./support";

/*
 * An allowlisted admin who has no users row yet (REQ-021-AC1, AC5). isAdmin tells
 * that caller to finish setup instead of failing with USER_NOT_FOUND, so the page can
 * show a clear message. It grants nothing: isAdmin stays false and every other admin
 * function still refuses the caller. Fixed UTC clock, synthetic users.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

// failureOf returns the data of the refusal.
const UNAUTHENTICATED = { code: "UNAUTHENTICATED" };
const FORBIDDEN = { code: "FORBIDDEN" };
const USER_NOT_FOUND = { code: "USER_NOT_FOUND" };

describe("an allowlisted admin without a users row", () => {
  it("is told setup is required, and is not reported as an admin", async () => {
    const w = setup();
    expect(await w.admin.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false, setupRequired: true });
  });

  it("creates no row by asking", async () => {
    const w = setup();
    await w.admin.query(anyApi.admin.isAdmin, {});
    expect(await usersRows(w)).toEqual([]);
  });

  it("is still refused by every other admin function, so nothing is widened", async () => {
    const w = await ready();
    const toolId = await tool(w);
    // A second, allowlisted subject with no row yet.
    const lateAdmin = w.t.withIdentity({ issuer: "https://issuer.example", subject: "user_synthetic_late_admin" });
    const usersBefore = await usersRows(w);
    const toolsBefore = await toolsRows(w);
    const eventsBefore = await outboxCount(w);

    // Allowlist both subjects for this test only (restoreClock unstubs it).
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", `${ADMIN},user_synthetic_late_admin`);

    expect(await lateAdmin.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false, setupRequired: true });
    expect(await failureOf(lateAdmin.query(anyApi.admin.listListings, {}))).toEqual(USER_NOT_FOUND);
    expect(await failureOf(lateAdmin.query(anyApi.admin.listLoans, {}))).toEqual(USER_NOT_FOUND);
    expect(await failureOf(lateAdmin.query(anyApi.admin.listLenders, {}))).toEqual(USER_NOT_FOUND);
    expect(await failureOf(lateAdmin.query(anyApi.admin.listDeliveryFailures, {}))).toEqual(USER_NOT_FOUND);
    expect(await failureOf(lateAdmin.mutation(anyApi.admin.removeListing, { toolId }))).toEqual(USER_NOT_FOUND);

    expect(await usersRows(w)).toEqual(usersBefore);
    expect(await toolsRows(w)).toEqual(toolsBefore);
    expect(await outboxCount(w)).toBe(eventsBefore);
  });

  it("is a normal admin as soon as the row exists, with no setup flag", async () => {
    const w = setup();
    await w.admin.mutation(anyApi.tools.register, {});
    expect(await w.admin.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: true });
  });

  it("follows the allowlist: with the id removed the caller gets the same answer as any user without a row", async () => {
    const w = setup();
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", "");
    expect(await failureOf(w.admin.query(anyApi.admin.isAdmin, {}))).toEqual(USER_NOT_FOUND);
  });
});

describe("callers who are not allowlisted admins are unchanged", () => {
  it("a signed-in user without a row still gets USER_NOT_FOUND, and no setup hint", async () => {
    const w = setup();
    expect(await failureOf(w.lender.query(anyApi.admin.isAdmin, {}))).toEqual(USER_NOT_FOUND);
    expect(await failureOf(w.neighbour.query(anyApi.admin.isAdmin, {}))).toEqual(USER_NOT_FOUND);
  });

  it("an anonymous caller is still refused", async () => {
    const w = setup();
    expect(await failureOf(w.anonymous.query(anyApi.admin.isAdmin, {}))).toEqual(UNAUTHENTICATED);
  });

  it("a user with a row is answered false without a setup flag", async () => {
    const w = await ready();
    expect(await w.lender.query(anyApi.admin.isAdmin, {})).toEqual({ isAdmin: false });
  });

  it("other admin functions still refuse a non-admin with FORBIDDEN, row or not", async () => {
    const w = setup();
    expect(await failureOf(w.lender.query(anyApi.admin.listLoans, {}))).toEqual(FORBIDDEN);
  });

  it("forged setup or role arguments are rejected before the handler runs", async () => {
    const w = setup();
    for (const extra of [{ setupRequired: true }, { isAdmin: true }, { role: "admin" }]) {
      await expect(w.admin.query(anyApi.admin.isAdmin, extra as never)).rejects.toThrow();
    }
  });
});
