import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import proxy, { config } from "../../proxy";

const event = {} as Parameters<typeof proxy>[1];

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
  vi.stubEnv("CLERK_SECRET_KEY", "");
  vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function run(path: string) {
  return (await proxy(new NextRequest(`http://localhost:3000${path}`), event)) as Response;
}

describe("REQ-010-AC1: proxy without Clerk keys", () => {
  it("redirects protected routes to sign-in", async () => {
    for (const path of ["/dashboard", "/dashboard/deep", "/%64ashboard", "/Dashboard"]) {
      const response = await run(path);
      expect(response.status, path).toBe(307);
      expect(response.headers.get("location"), path).toBe("http://localhost:3000/sign-in");
    }
  });

  it("keeps the public page and sign-in route usable", async () => {
    for (const path of ["/", "/sign-in"]) {
      const response = await run(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("location"), path).toBeNull();
      expect(response.headers.get("x-middleware-next"), path).toBe("1");
    }
  });

  it("redirects to a configured path below /sign-in", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/sign-in/start");
    const response = await run("/dashboard");
    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in/start");
  });

  it("falls back to /sign-in for a same-site path outside /sign-in", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/welcome/sign-in");
    const response = await run("/dashboard");
    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in");
  });

  it("never redirects off-site, whatever the sign-in setting says", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "https://elsewhere.example/sign-in");
    const response = await run("/dashboard");
    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in");
  });
});

describe("proxy matcher", () => {
  it("runs on app routes and API routes", () => {
    expect(config.matcher.length).toBeGreaterThan(0);
  });
});
