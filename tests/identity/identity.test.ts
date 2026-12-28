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
 * Identity and authorization tests (REQ-010-AC2, REQ-010-AC3, REQ-003-AC3).
 *
 * The helpers are exercised through convex-test with synthetic identities:
 * one admin and two users. Roles never come from the identity claims or from
 * arguments, so forged claims must be ignored.
 */

// Explicit module map. The _generated entry is a stub that only marks the
// functions directory for convex-test.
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
const USER_A = "user_synthetic_a";
const USER_B = "user_synthetic_b";
const NOW = Date.parse("2026-01-15T09:00:00Z");

const UNAUTHENTICATED = { data: { code: "UNAUTHENTICATED" } };
const FORBIDDEN = { data: { code: "FORBIDDEN" } };
const USER_NOT_FOUND = { data: { code: "USER_NOT_FOUND" } };

beforeEach(() => {
  vi.setSystemTime(NOW);
  vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", ADMIN);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function setup() {
  const t = convexTest(schema, modules);
  return {
    anonymous: t,
    admin: t.withIdentity({ issuer: ISSUER, subject: ADMIN }),
    userA: t.withIdentity({ issuer: ISSUER, subject: USER_A }),
    userB: t.withIdentity({ issuer: ISSUER, subject: USER_B }),
    t,
  };
}

async function userRows(t: ReturnType<typeof setup>["t"]) {
  return t.run(async (ctx) => ctx.db.query("users").collect());
}

describe("REQ-010-AC2: anonymous callers are rejected", () => {
  it("rejects requireIdentity", async () => {
    const { anonymous } = setup();
    await expect(anonymous.run((ctx) => requireIdentity(ctx))).rejects.toMatchObject(
      UNAUTHENTICATED,
    );
  });

  it("rejects requireViewer, ensureViewer and requireAdmin", async () => {
    const { anonymous } = setup();
    await expect(anonymous.run((ctx) => requireViewer(ctx))).rejects.toMatchObject(
      UNAUTHENTICATED,
    );
    await expect(anonymous.run((ctx) => ensureViewer(ctx))).rejects.toMatchObject(
      UNAUTHENTICATED,
    );
    await expect(anonymous.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(
      UNAUTHENTICATED,
    );
  });

  it("creates no user row for an anonymous call", async () => {
    const { anonymous, t } = setup();
    await anonymous.run((ctx) => ensureViewer(ctx)).catch(() => undefined);
    expect(await userRows(t)).toEqual([]);
  });

  it("rejects an identity with no subject or no issuer", async () => {
    const { t } = setup();
    await expect(
      t.withIdentity({ issuer: ISSUER, subject: "" }).run((ctx) => requireIdentity(ctx)),
    ).rejects.toMatchObject(UNAUTHENTICATED);
    await expect(
      t.withIdentity({ issuer: "", subject: USER_A }).run((ctx) => requireIdentity(ctx)),
    ).rejects.toMatchObject(UNAUTHENTICATED);
  });
});

describe("REQ-010-AC2: a signed-in user maps to a server-side user row", () => {
  it("creates the row from the authenticated subject with the user role", async () => {
    const { userA, t } = setup();
    const viewer = await userA.run((ctx) => ensureViewer(ctx));
    expect(viewer.role).toBe("user");
    expect(viewer.user).toMatchObject({
      issuer: ISSUER,
      subject: USER_A,
      createdAt: NOW,
    });
    expect(await userRows(t)).toHaveLength(1);
  });

  it("is idempotent: a second call returns the same row", async () => {
    const { userA, t } = setup();
    const first = await userA.run((ctx) => ensureViewer(ctx));
    const second = await userA.run((ctx) => ensureViewer(ctx));
    expect(second.user._id).toEqual(first.user._id);
    expect(await userRows(t)).toHaveLength(1);
  });

  it("returns the viewer to read paths once the row exists", async () => {
    const { userA } = setup();
    await userA.run((ctx) => ensureViewer(ctx));
    const viewer = await userA.run((ctx) => requireViewer(ctx));
    expect(viewer.user.subject).toBe(USER_A);
    expect(viewer.role).toBe("user");
  });

  it("does not invent a row on read paths", async () => {
    const { userA, t } = setup();
    await expect(userA.run((ctx) => requireViewer(ctx))).rejects.toMatchObject(
      USER_NOT_FOUND,
    );
    expect(await userRows(t)).toEqual([]);
  });

  it("keeps two users separate", async () => {
    const { userA, userB, t } = setup();
    await userA.run((ctx) => ensureViewer(ctx));
    await userB.run((ctx) => ensureViewer(ctx));
    expect(await userRows(t)).toHaveLength(2);
    const viewerB = await userB.run((ctx) => requireViewer(ctx));
    expect(viewerB.user.subject).toBe(USER_B);
  });

  it("does not map the same subject from another issuer to the existing row", async () => {
    const { userA, t } = setup();
    await userA.run((ctx) => ensureViewer(ctx));
    const foreign = t.withIdentity({
      issuer: "https://other-issuer.example",
      subject: USER_A,
    });
    await expect(foreign.run((ctx) => requireViewer(ctx))).rejects.toMatchObject(
      USER_NOT_FOUND,
    );
  });
});

describe("REQ-010-AC2: admin comes only from the server allowlist", () => {
  it("gives an allowlisted subject the admin role", async () => {
    const { admin } = setup();
    const viewer = await admin.run((ctx) => ensureViewer(ctx));
    expect(viewer.role).toBe("admin");
    const checked = await admin.run((ctx) => requireAdmin(ctx));
    expect(checked.role).toBe("admin");
  });

  it("rejects a signed-in user who is not on the allowlist", async () => {
    const { userA } = setup();
    await userA.run((ctx) => ensureViewer(ctx));
    await expect(userA.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(FORBIDDEN);
  });

  it("changes role as soon as the allowlist changes", async () => {
    const { admin } = setup();
    await admin.run((ctx) => ensureViewer(ctx));
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", USER_A);
    await expect(admin.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(FORBIDDEN);
    const viewer = await admin.run((ctx) => requireViewer(ctx));
    expect(viewer.role).toBe("user");
  });

  it("makes nobody an admin when the allowlist is empty", async () => {
    vi.stubEnv("LENDLOOP_ADMIN_CLERK_IDS", "");
    const { admin } = setup();
    const viewer = await admin.run((ctx) => ensureViewer(ctx));
    expect(viewer.role).toBe("user");
    await expect(admin.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(FORBIDDEN);
  });
});

describe("REQ-010-AC2: forged roles and owners are ignored", () => {
  const forgedClaims = {
    role: "admin",
    roles: ["admin"],
    isAdmin: true,
    admin: true,
    trusted: true,
    ownerId: ADMIN,
    userId: ADMIN,
  };

  it("ignores admin-looking claims on a user who is not on the allowlist", async () => {
    const { t } = setup();
    const forged = t.withIdentity({ issuer: ISSUER, subject: USER_A, ...forgedClaims });
    const viewer = await forged.run((ctx) => ensureViewer(ctx));
    expect(viewer.role).toBe("user");
    expect(viewer.user.subject).toBe(USER_A);
    await expect(forged.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(FORBIDDEN);
  });

  it("ignores claims naming another user as owner", async () => {
    const { t } = setup();
    const forged = t.withIdentity({ issuer: ISSUER, subject: USER_B, ...forgedClaims });
    const viewer = await forged.run((ctx) => ensureViewer(ctx));
    expect(viewer.user.subject).toBe(USER_B);
    const rows = await userRows(t);
    expect(rows.map((row) => row.subject)).toEqual([USER_B]);
  });

  it("has no stored role to forge: the schema rejects a role field", async () => {
    const { t } = setup();
    await expect(
      t.run(async (ctx) =>
        ctx.db.insert("users", {
          issuer: ISSUER,
          subject: USER_A,
          createdAt: NOW,
          role: "admin",
        } as never),
      ),
    ).rejects.toThrow();
  });
});

describe("REQ-010-AC3: session loss does not expose protected data", () => {
  it("rejects the same caller once the session is gone", async () => {
    const { userA, anonymous } = setup();
    await userA.run((ctx) => ensureViewer(ctx));
    await expect(userA.run((ctx) => requireViewer(ctx))).resolves.toBeTruthy();

    // An expired or revoked session reaches Convex as no identity at all.
    await expect(anonymous.run((ctx) => requireViewer(ctx))).rejects.toMatchObject(
      UNAUTHENTICATED,
    );
  });

  it("returns no user data in the rejection", async () => {
    const { userA, anonymous } = setup();
    await userA.run((ctx) => ensureViewer(ctx));
    const error = await anonymous.run((ctx) => requireViewer(ctx)).catch((e: unknown) => e);
    const text = JSON.stringify((error as { data?: unknown }).data);
    expect(text).toBe('{"code":"UNAUTHENTICATED"}');
    expect(text).not.toContain(USER_A);
    expect(text).not.toContain(ISSUER);
  });

  it("does not let a lost admin session keep admin access", async () => {
    const { admin, anonymous } = setup();
    await admin.run((ctx) => ensureViewer(ctx));
    await expect(anonymous.run((ctx) => requireAdmin(ctx))).rejects.toMatchObject(
      UNAUTHENTICATED,
    );
  });
});
