// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import schema from "../../convex/schema";
import {
  ensureViewer,
  requireAdmin,
  requireIdentity,
  requireViewer,
} from "../../convex/lib/identity";

/*
 * Additional negative and boundary cases for the server-side identity helpers
 * (REQ-010-AC2, REQ-010-AC3). Synthetic identities: one admin, two users.
 */

const modules = {
  "../../convex/_generated/api.js": async () => ({}),
  "../../convex/schema.ts": () => import("../../convex/schema"),
  "../../convex/lib/identity.ts": () => import("../../convex/lib/identity"),
  "../../convex/domain/authorization.ts": () =>
    import("../../convex/domain/authorization"),
  "../../convex/domain/errors.ts": () => import("../../convex/domain/errors"),
};

const ISSUER = "https://issuer.example";
const ADMIN = "user_synthetic_admin";
const ADMIN_2 = "user_synthetic_admin_2";
const USER_A = "user_synthetic_a";
const USER_B = "user_synthetic_b";
const T0 = Date.parse("2026-01-15T09:00:00Z");
const T1 = Date.parse("2026-01-16T00:00:00Z");

const UNAUTHENTICATED = { data: { code: "UNAUTHENTICATED" } };
const FORBIDDEN = { data: { code: "FORBIDDEN" } };
const USER_NOT_FOUND = { data: { code: "USER_NOT_FOUND" } };

beforeEach(() => {
  vi.setSystemTime(T0);
  vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", ADMIN);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function makeT() {
  return convexTest(schema, modules);
}

type TestDb = ReturnType<typeof makeT>;

function as(t: TestDb, subject: string, extra: object = {}) {
  return t.withIdentity({ issuer: ISSUER, subject, ...extra });
}

async function userRows(t: TestDb) {
  return t.run(async (ctx) => ctx.db.query("users").collect());
}

describe("REQ-010-AC2: admin matching is exact", () => {
  it("does not treat case or padding variants of an admin id as admin", async () => {
    const t = makeT();
    for (const subject of [
      ADMIN.toUpperCase(),
      `${ADMIN}_x`,
      ADMIN.slice(0, -1),
      `${ADMIN} `,
      ` ${ADMIN}`,
    ]) {
      const caller = as(t, subject);
      const viewer = await caller.run((ctx) => ensureViewer(ctx));
      expect(viewer.role, JSON.stringify(subject)).toBe("user");
      await expect(caller.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(FORBIDDEN);
    }
  });

  it("supports several admins and trims the allowlist entries", async () => {
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", ` ${ADMIN} , ${ADMIN_2} ,`);
    const t = makeT();
    for (const subject of [ADMIN, ADMIN_2]) {
      const viewer = await as(t, subject).run((ctx) => ensureViewer(ctx));
      expect(viewer.role, subject).toBe("admin");
    }
    const other = await as(t, USER_A).run((ctx) => ensureViewer(ctx));
    expect(other.role).toBe("user");
  });

  it("does not let a user claim the allowlist through identity claims", async () => {
    const t = makeT();
    const forged = as(t, USER_A, {
      LENDLOOP_ADMIN_CLERK_IDS: USER_A,
      adminClerkIds: [USER_A],
      sub: ADMIN,
      "https://issuer.example/role": "admin",
      public_metadata: { role: "admin" },
      publicMetadata: { role: "admin" },
    });
    const viewer = await forged.run((ctx) => ensureViewer(ctx));
    expect(viewer.role).toBe("user");
    expect(viewer.user.subject).toBe(USER_A);
    await expect(forged.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(FORBIDDEN);
  });

  it("makes an allowlist with only blank entries admit nobody", async () => {
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", " , ,, ");
    const t = makeT();
    const viewer = await as(t, ADMIN).run((ctx) => ensureViewer(ctx));
    expect(viewer.role).toBe("user");
  });
});

describe("REQ-010-AC2: admin still needs a server-side user row", () => {
  it("rejects an allowlisted admin who has no row on the admin path", async () => {
    const t = makeT();
    await expect(as(t, ADMIN).run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(
      USER_NOT_FOUND,
    );
    expect(await userRows(t)).toEqual([]);
  });

  it("does not let one user's row serve another user's session", async () => {
    const t = makeT();
    await as(t, USER_A).run((ctx) => ensureViewer(ctx));
    await expect(as(t, USER_B).run((ctx) => requireViewer(ctx))).rejects.toMatchObject(
      USER_NOT_FOUND,
    );
    expect((await userRows(t)).map((row) => row.subject)).toEqual([USER_A]);
  });
});

describe("REQ-010-AC2: user rows are stable", () => {
  it("keeps the original creation time on later calls", async () => {
    const t = makeT();
    const caller = as(t, USER_A);
    const first = await caller.run((ctx) => ensureViewer(ctx));
    vi.setSystemTime(T1);
    const second = await caller.run((ctx) => ensureViewer(ctx));
    expect(first.user.createdAt).toBe(T0);
    expect(second.user.createdAt).toBe(T0);
    expect(await userRows(t)).toHaveLength(1);
  });

  it("keeps one row per issuer and subject across repeated reads and writes", async () => {
    const t = makeT();
    const caller = as(t, USER_A);
    await caller.run((ctx) => ensureViewer(ctx));
    await caller.run((ctx) => requireViewer(ctx));
    await caller.run((ctx) => ensureViewer(ctx));
    expect(await userRows(t)).toHaveLength(1);
  });

  it("stores only issuer, subject and creation time", async () => {
    const t = makeT();
    await as(t, USER_A, { email: "synthetic@example.invalid", name: "Synthetic" }).run((ctx) =>
      ensureViewer(ctx),
    );
    const [row] = await userRows(t);
    expect(Object.keys(row ?? {}).sort()).toEqual(
      ["_creationTime", "_id", "createdAt", "issuer", "subject"].sort(),
    );
  });
});

describe("REQ-010-AC3: session loss (boundary)", () => {
  it("rejects every helper for a lost session after a row exists", async () => {
    const t = makeT();
    await as(t, USER_A).run((ctx) => ensureViewer(ctx));
    await as(t, ADMIN).run((ctx) => ensureViewer(ctx));
    for (const helper of [requireIdentity, requireViewer, ensureViewer, requireAdmin]) {
      await expect(
        t.run(async (ctx) => {
          await helper(ctx);
        }),
      ).rejects.toMatchObject(UNAUTHENTICATED);
    }
    expect(await userRows(t)).toHaveLength(2);
  });

  it("rejection carries only the code for every failure kind", async () => {
    const t = makeT();
    await as(t, USER_A).run((ctx) => ensureViewer(ctx));
    const failures = [
      t.run((ctx) => requireViewer(ctx)),
      as(t, USER_A).run((ctx) => requireAdmin(ctx)),
      as(t, USER_B).run((ctx) => requireViewer(ctx)),
    ];
    const codes = ["UNAUTHENTICATED", "FORBIDDEN", "USER_NOT_FOUND"];
    for (const [index, failure] of failures.entries()) {
      const error = (await failure.catch((e: unknown) => e)) as { data?: unknown };
      expect(JSON.stringify(error.data)).toBe(JSON.stringify({ code: codes[index] }));
    }
  });

  it("does not keep admin access after the admin is removed from the allowlist", async () => {
    const t = makeT();
    const admin = as(t, ADMIN);
    await admin.run((ctx) => ensureViewer(ctx));
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", "");
    await expect(admin.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(FORBIDDEN);
    await expect(t.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(UNAUTHENTICATED);
  });
});
