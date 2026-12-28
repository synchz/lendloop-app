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

import AppLayout from "../../app/(app)/layout";

const PUBLISHABLE = "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY";
const SERVER = "CLERK_SECRET_KEY";

beforeEach(() => {
  mocks.auth.mockReset();
  mocks.redirect.mockClear();
  vi.stubEnv(PUBLISHABLE, "present");
  vi.stubEnv(SERVER, "present");
  vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("REQ-010-AC1: protected shell negative cases", () => {
  it("redirects when the session user id is empty or missing", async () => {
    for (const session of [{ userId: "" }, { userId: undefined }, {}]) {
      mocks.auth.mockResolvedValueOnce(session);
      await expect(AppLayout({ children: "secret-area" })).rejects.toThrow(
        "NEXT_REDIRECT:/sign-in",
      );
    }
  });

  it("redirects without calling Clerk when only the publishable key is set", async () => {
    vi.stubEnv(SERVER, "");
    mocks.auth.mockResolvedValue({ userId: "user_synthetic_a" });
    await expect(AppLayout({ children: "secret-area" })).rejects.toThrow(
      "NEXT_REDIRECT:/sign-in",
    );
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it("redirects without calling Clerk when only the server key is set", async () => {
    vi.stubEnv(PUBLISHABLE, "  ");
    mocks.auth.mockResolvedValue({ userId: "user_synthetic_a" });
    await expect(AppLayout({ children: "secret-area" })).rejects.toThrow(
      "NEXT_REDIRECT:/sign-in",
    );
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it("never redirects off-site, whatever the sign-in setting says", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    for (const setting of ["https://elsewhere.example", "//elsewhere.example", "/dashboard"]) {
      vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", setting);
      await expect(AppLayout({ children: null }), setting).rejects.toThrow(
        "NEXT_REDIRECT:/sign-in",
      );
    }
  });
});

describe("REQ-010-AC3: session loss and failures do not render the shell", () => {
  it("does not render when the session check itself fails", async () => {
    mocks.auth.mockRejectedValue(new Error("session service unavailable"));
    await expect(AppLayout({ children: "secret-area" })).rejects.toThrow(
      "session service unavailable",
    );
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("checks the session again on every request", async () => {
    mocks.auth
      .mockResolvedValueOnce({ userId: "user_synthetic_a" })
      .mockResolvedValueOnce({ userId: "user_synthetic_a" })
      .mockResolvedValueOnce({ userId: null })
      .mockResolvedValueOnce({ userId: "user_synthetic_b" });
    await expect(AppLayout({ children: "x" })).resolves.toBeTruthy();
    await expect(AppLayout({ children: "x" })).resolves.toBeTruthy();
    await expect(AppLayout({ children: "x" })).rejects.toThrow("NEXT_REDIRECT:/sign-in");
    await expect(AppLayout({ children: "x" })).resolves.toBeTruthy();
    expect(mocks.auth).toHaveBeenCalledTimes(4);
  });

  it("loses access when the keys are removed after a signed-in request", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_synthetic_a" });
    await expect(AppLayout({ children: "x" })).resolves.toBeTruthy();
    vi.stubEnv(SERVER, "");
    await expect(AppLayout({ children: "x" })).rejects.toThrow("NEXT_REDIRECT:/sign-in");
  });
});
