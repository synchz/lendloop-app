import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import proxy from "../../proxy";

/*
 * Proxy negative cases without usable Clerk keys. The Clerk-configured branch
 * needs Clerk's runtime and is covered by manual evidence only.
 */

const event = {} as Parameters<typeof proxy>[1];
const ORIGIN = "http://localhost:3000";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
  vi.stubEnv("CLERK_SECRET_KEY", "");
  vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function run(path: string, headers?: Record<string, string>) {
  return (await proxy(new NextRequest(`${ORIGIN}${path}`, { headers }), event)) as Response;
}

describe("REQ-010-AC1: one key is not enough", () => {
  it("redirects protected routes with only the publishable key", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "present");
    const response = await run("/dashboard");
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in`);
  });

  it("redirects protected routes with only the server key", async () => {
    vi.stubEnv("CLERK_SECRET_KEY", "present");
    const response = await run("/dashboard/deep");
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in`);
  });

  it("treats whitespace-only keys as missing", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "   ");
    vi.stubEnv("CLERK_SECRET_KEY", "\t");
    const response = await run("/dashboard");
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in`);
  });

  it("keeps public routes usable with only one key", async () => {
    vi.stubEnv("CLERK_SECRET_KEY", "present");
    for (const path of ["/", "/sign-in"]) {
      const response = await run(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("location"), path).toBeNull();
    }
  });
});

describe("REQ-010-AC1: forged session hints do not open protected routes", () => {
  it("ignores a forged session cookie and auth headers", async () => {
    const response = await run("/dashboard", {
      cookie: "__session=forged; __clerk_db_jwt=forged",
      authorization: "Bearer forged",
      "x-clerk-auth-status": "signed-in",
      "x-clerk-auth-user-id": "user_synthetic_admin",
    });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in`);
  });

  it("redirects odd spellings of a protected path", async () => {
    for (const path of ["/DASHBOARD", "/%44ashboard/x", "/dashboard/../dashboard", "/%E0%A4%A"]) {
      const response = await run(path);
      expect(response.status, path).toBe(307);
      expect(response.headers.get("location"), path).toBe(`${ORIGIN}/sign-in`);
    }
  });

  it("does not redirect names that only share a prefix", async () => {
    for (const path of ["/dashboards", "/dashboard-info"]) {
      const response = await run(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("location"), path).toBeNull();
    }
  });
});

describe("REQ-003-AC2: the redirect target never leaves the site", () => {
  it("falls back to /sign-in for every off-site or looping setting", async () => {
    for (const setting of [
      "//elsewhere.example/sign-in",
      "/\\elsewhere.example",
      "http://elsewhere.example",
      "javascript:alert(1)",
      "/dashboard",
      "/%64ashboard",
      "/welcome/sign-in",
      "/sign-in/../dashboard",
    ]) {
      vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", setting);
      const response = await run("/dashboard");
      expect(response.headers.get("location"), setting).toBe(`${ORIGIN}/sign-in`);
    }
  });

  it("always redirects to the request origin", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/sign-in/start");
    const location = (await run("/dashboard")).headers.get("location") ?? "";
    expect(new URL(location).origin).toBe(ORIGIN);
  });
});
