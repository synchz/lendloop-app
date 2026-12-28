// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTOMATION_PATHS } from "../../convex/domain/automationContract";
import {
  ADMIN_SUBJECT,
  ISSUER,
  MEMBER_SUBJECT,
  NOON,
  SECRET,
  anyApi,
  dispatch,
  eventIdOf,
  failureBody,
  freezeClock,
  installMockN8n,
  makeTest,
  outboxRow,
  outboxRows,
  postSigned,
  respond,
  restoreClock,
  seedEvent,
  setNow,
} from "../dispatch/support";

/*
 * admin:listDeliveryFailures, edge cases (REQ-030-AC6, REQ-032-AC2/AC4/AC5):
 * admin only, bounded, and what an admin sees after real deliveries have failed.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

type Listing = {
  exhausted: {
    rows: Array<{
      eventId: string;
      attemptCount: number;
      failureCode: string | null;
      failureClass: string;
      correlationIds: string[];
    }>;
    truncated: boolean;
  };
  workflowFailures: {
    rows: Array<{ eventId: string; eventStatus: string | null; correlationId: string | null; errorCode: string }>;
    truncated: boolean;
  };
};

const FORBIDDEN = { data: { code: "FORBIDDEN" } };
const USER_NOT_FOUND = { data: { code: "USER_NOT_FOUND" } };

async function world() {
  const t = makeTest();
  await t.run(async (ctx) => {
    await ctx.db.insert("users", { issuer: ISSUER, subject: ADMIN_SUBJECT, createdAt: NOON });
    await ctx.db.insert("users", { issuer: ISSUER, subject: MEMBER_SUBJECT, createdAt: NOON });
  });
  return {
    t,
    admin: t.withIdentity({ issuer: ISSUER, subject: ADMIN_SUBJECT }),
    member: t.withIdentity({ issuer: ISSUER, subject: MEMBER_SUBJECT }),
  };
}

type Caller = Awaited<ReturnType<typeof world>>["admin"];

async function list(caller: Caller): Promise<Listing> {
  return (await caller.query(anyApi.admin.listDeliveryFailures, {})) as Listing;
}

async function seedFailure(t: ReturnType<typeof makeTest>, eventId: string, overrides: Record<string, unknown> = {}) {
  await t.run(async (ctx) =>
    ctx.db.insert("automationFailures", {
      eventId,
      failureClass: "permanent",
      errorCode: "WORKFLOW_ERROR",
      receivedAt: NOON,
      ...overrides,
    } as never),
  );
}

describe("who may look: forged and borderline callers", () => {
  it("an allowlisted subject with no user row is USER_NOT_FOUND, not an empty list", async () => {
    const t = makeTest();
    const caller = t.withIdentity({ issuer: ISSUER, subject: ADMIN_SUBJECT });
    await expect(list(caller)).rejects.toMatchObject(USER_NOT_FOUND);
  });

  it("an admin who is removed from the allowlist is FORBIDDEN on the next call", async () => {
    const w = await world();
    expect((await list(w.admin)).exhausted.rows).toEqual([]);
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", "");
    await expect(list(w.admin)).rejects.toMatchObject(FORBIDDEN);
  });

  it.each([
    ["a role claim", { role: "admin" }],
    ["an admin flag", { isAdmin: true, admin: true }],
    ["a trusted flag", { trustedLender: true }],
    ["the admin subject as a claim", { adminSubject: ADMIN_SUBJECT }],
  ])("%s on the token does not make a neighbour an admin", async (_name, claims) => {
    const w = await world();
    const caller = w.t.withIdentity({ issuer: ISSUER, subject: MEMBER_SUBJECT, ...claims } as never);
    await expect(list(caller)).rejects.toMatchObject(FORBIDDEN);
  });

  it.each([ADMIN_SUBJECT.toUpperCase(), `${ADMIN_SUBJECT}2`, ` ${ADMIN_SUBJECT}`, ADMIN_SUBJECT.slice(0, -1)])(
    "the subject %j is not the allowlisted subject",
    async (subject) => {
      const w = await world();
      await w.t.run(async (ctx) => ctx.db.insert("users", { issuer: ISSUER, subject, createdAt: NOON }));
      await expect(list(w.t.withIdentity({ issuer: ISSUER, subject }))).rejects.toMatchObject(FORBIDDEN);
    },
  );
});

describe("what an admin sees after real deliveries fail", () => {
  it("a permanent answer from n8n shows as exhausted after one attempt, with a permanent class", async () => {
    const w = await world();
    await seedEvent(w.t);
    installMockN8n(respond(400));
    await dispatch(w.t);

    const { exhausted } = await list(w.admin);
    expect(exhausted.rows).toHaveLength(1);
    expect(exhausted.rows[0]).toMatchObject({
      eventId: eventIdOf(1),
      attemptCount: 1,
      failureCode: "HTTP_400",
      failureClass: "permanent",
    });
  });

  it("five retryable answers show as exhausted after five attempts, with a transient class", async () => {
    const w = await world();
    await seedEvent(w.t);
    installMockN8n(respond(503));
    let now = NOON;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      setNow(now);
      await dispatch(w.t);
      if (attempt < 5) {
        // Not listed while it is still being retried.
        expect((await list(w.admin)).exhausted.rows).toEqual([]);
        now = (await outboxRow(w.t)).nextAttemptAt;
      }
    }
    const { exhausted } = await list(w.admin);
    expect(exhausted.rows).toHaveLength(1);
    expect(exhausted.rows[0]).toMatchObject({ attemptCount: 5, failureCode: "HTTP_503", failureClass: "transient" });
  });

  it("a payload that cannot be sent shows its safe code and no payload", async () => {
    const w = await world();
    await seedEvent(w.t, { withoutPayload: true });
    installMockN8n(respond(200));
    await dispatch(w.t);
    const listing = await list(w.admin);
    expect(listing.exhausted.rows[0]).toMatchObject({ failureCode: "PAYLOAD_INVALID", failureClass: "permanent" });
  });

  it("an event whose fifth attempt never reported back shows LEASE_EXPIRED as transient", async () => {
    const w = await world();
    await seedEvent(w.t, { status: "delivering", attemptCount: 5, leaseToken: "crashed", leaseExpiresAt: NOON - 1 });
    await dispatch(w.t);
    expect((await list(w.admin)).exhausted.rows[0]).toMatchObject({
      attemptCount: 5,
      failureCode: "LEASE_EXPIRED",
      failureClass: "transient",
    });
  });

  it("an exhausted row with no stored code shows a null code and an unknown class", async () => {
    const w = await world();
    await seedEvent(w.t, { status: "exhausted", attemptCount: 3 });
    expect((await list(w.admin)).exhausted.rows[0]).toMatchObject({ failureCode: null, failureClass: "unknown", attemptCount: 3 });
  });

  it("a workflow failure report posted to the signed endpoint is listed with its event and correlation id", async () => {
    const w = await world();
    await seedEvent(w.t, { status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
    const response = await postSigned(
      w.t,
      AUTOMATION_PATHS.failures,
      failureBody({ eventId: eventIdOf(1), idempotencyKey: "fail:1", errorCode: "SMTP_TIMEOUT", correlationId: "corr-77" }),
    );
    expect(response.status).toBe(200);

    const listing = await list(w.admin);
    expect(listing.workflowFailures.rows).toHaveLength(1);
    expect(listing.workflowFailures.rows[0]).toMatchObject({
      eventId: eventIdOf(1),
      eventStatus: "exhausted",
      correlationId: "corr-77",
      errorCode: "SMTP_TIMEOUT",
    });
    expect(listing.exhausted.rows[0].correlationIds).toEqual(["corr-77"]);
  });

  it("nothing in the answer holds the secret, a signature or a lease token, after deliveries and reports", async () => {
    const w = await world();
    await seedEvent(w.t, { n: 1 });
    await seedEvent(w.t, { n: 2, status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503", leaseToken: "tok-9", providerRef: "ref-9" });
    installMockN8n(respond(400));
    await dispatch(w.t);
    await postSigned(w.t, AUTOMATION_PATHS.failures, failureBody({ eventId: eventIdOf(2), idempotencyKey: "fail:2" }));
    const text = JSON.stringify(await list(w.admin));
    for (const leak of [SECRET, "v1=", "tok-9", "ref-9", "leaseToken", "Cordless", "recipient", "payload"]) {
      expect(text, leak).not.toContain(leak);
    }
  });

  it("looking changes no row of the outbox or the failure table", async () => {
    const w = await world();
    await seedEvent(w.t, { n: 1, status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
    await seedFailure(w.t, eventIdOf(1), { correlationId: "corr-1" });
    const outboxBefore = await outboxRows(w.t);
    const failuresBefore = await w.t.run(async (ctx) => ctx.db.query("automationFailures").collect());
    await list(w.admin);
    await list(w.admin);
    expect(await outboxRows(w.t)).toEqual(outboxBefore);
    expect(await w.t.run(async (ctx) => ctx.db.query("automationFailures").collect())).toEqual(failuresBefore);
  });
});

describe("bounds", () => {
  it("exactly 200 workflow failure reports are not truncated, and 201 are", async () => {
    const w = await world();
    for (let n = 1; n <= 200; n += 1) await seedFailure(w.t, `evt_f_${n}`, { receivedAt: NOON + n });
    const exact = await list(w.admin);
    expect(exact.workflowFailures.rows).toHaveLength(200);
    expect(exact.workflowFailures.truncated).toBe(false);

    await seedFailure(w.t, "evt_f_201", { receivedAt: NOON + 201 });
    const over = await list(w.admin);
    expect(over.workflowFailures.rows).toHaveLength(200);
    expect(over.workflowFailures.truncated).toBe(true);
    expect(over.workflowFailures.rows[0].eventId).toBe("evt_f_201");
  });

  it("the two lists are cut independently", async () => {
    const w = await world();
    for (let n = 1; n <= 201; n += 1) await seedFailure(w.t, `evt_f_${n}`, { receivedAt: NOON + n });
    await seedEvent(w.t, { status: "exhausted", lastErrorCode: "HTTP_503" });
    const listing = await list(w.admin);
    expect(listing.workflowFailures.truncated).toBe(true);
    expect(listing.exhausted.truncated).toBe(false);
    expect(listing.exhausted.rows).toHaveLength(1);
  });

  it("collects at most the five newest correlation ids for one event", async () => {
    const w = await world();
    await seedEvent(w.t, { status: "exhausted", attemptCount: 5, lastErrorCode: "HTTP_503" });
    for (let n = 1; n <= 6; n += 1) await seedFailure(w.t, eventIdOf(1), { correlationId: `corr-${n}`, receivedAt: NOON + n });
    const ids = (await list(w.admin)).exhausted.rows[0].correlationIds;
    expect(ids).toHaveLength(5);
    expect(ids).not.toContain("corr-1");
    expect(ids.slice().sort()).toEqual(["corr-2", "corr-3", "corr-4", "corr-5", "corr-6"]);
  });

  it("a report for a different event does not leak its correlation id into this event's row", async () => {
    const w = await world();
    await seedEvent(w.t, { n: 1, status: "exhausted", lastErrorCode: "HTTP_503" });
    await seedFailure(w.t, eventIdOf(2), { correlationId: "corr-of-another-event" });
    expect((await list(w.admin)).exhausted.rows[0].correlationIds).toEqual([]);
  });
});
