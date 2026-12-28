import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: mocks.auth }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@clerk/nextjs", () => ({ UserButton: () => null }));

import AppLayout, { dynamic } from "../../app/(app)/layout";
import DashboardPage from "../../app/(app)/dashboard/page";

const KEY_NAMES = ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"];

function setKeys(value: string) {
  for (const name of KEY_NAMES) vi.stubEnv(name, value);
}

beforeEach(() => {
  mocks.auth.mockReset();
  mocks.redirect.mockClear();
  vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("REQ-010-AC1: protected shell redirects visitors without a session", () => {
  it("redirects to sign-in when there is no session user", async () => {
    setKeys("present");
    mocks.auth.mockResolvedValue({ userId: null });
    await expect(AppLayout({ children: "secret-area" })).rejects.toThrow(
      "NEXT_REDIRECT:/sign-in",
    );
    expect(mocks.redirect).toHaveBeenCalledWith("/sign-in");
  });

  it("fails closed without calling Clerk when keys are missing", async () => {
    setKeys("");
    mocks.auth.mockResolvedValue({ userId: "user_synthetic_a" });
    await expect(AppLayout({ children: "secret-area" })).rejects.toThrow(
      "NEXT_REDIRECT:/sign-in",
    );
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it("follows a configured path below /sign-in", async () => {
    setKeys("present");
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/sign-in/start");
    mocks.auth.mockResolvedValue({ userId: null });
    await expect(AppLayout({ children: null })).rejects.toThrow(
      "NEXT_REDIRECT:/sign-in/start",
    );
  });

  it("falls back to /sign-in for a same-site path outside /sign-in", async () => {
    setKeys("present");
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/welcome/sign-in");
    mocks.auth.mockResolvedValue({ userId: null });
    await expect(AppLayout({ children: null })).rejects.toThrow("NEXT_REDIRECT:/sign-in");
    expect(mocks.redirect).toHaveBeenCalledWith("/sign-in");
  });

  it("renders the shell for a signed-in user", async () => {
    setKeys("present");
    mocks.auth.mockResolvedValue({ userId: "user_synthetic_a" });
    const element = await AppLayout({ children: "dashboard-content" });
    expect(element).toBeTruthy();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

describe("REQ-010-AC3: session loss does not expose the protected area", () => {
  it("allows a session, then redirects once the session is gone", async () => {
    setKeys("present");
    mocks.auth.mockResolvedValueOnce({ userId: "user_synthetic_a" });
    await expect(AppLayout({ children: "dashboard-content" })).resolves.toBeTruthy();

    mocks.auth.mockResolvedValueOnce({ userId: null });
    await expect(AppLayout({ children: "dashboard-content" })).rejects.toThrow(
      "NEXT_REDIRECT:/sign-in",
    );
  });

  it("is rendered per request so a build-time decision is never reused", () => {
    expect(dynamic).toBe("force-dynamic");
  });
});

describe("REQ-003-AC3: dashboard is the authenticated landing route", () => {
  it("exports a dashboard page", () => {
    expect(typeof DashboardPage).toBe("function");
  });
});
