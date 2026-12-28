import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  // A stand-in provider: the test inspects the element and its props, and the
  // component is never rendered, so Clerk's runtime is not needed.
  ClerkProvider: () => null,
}));

vi.mock("@clerk/nextjs", () => ({ ClerkProvider: mocks.ClerkProvider }));

import RootLayout from "../../app/layout";

const KEY_NAMES = ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"];

function setKeys(value: string) {
  for (const name of KEY_NAMES) vi.stubEnv(name, value);
}

function render(): ReactElement<{ signInUrl?: string }> {
  return RootLayout({ children: null }) as ReactElement<{ signInUrl?: string }>;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("REQ-003-AC2: the provider gets the resolved sign-in path", () => {
  it("passes /sign-in when no path is configured", () => {
    setKeys("present");
    const element = render();
    expect(element.type).toBe(mocks.ClerkProvider);
    expect(element.props.signInUrl).toBe("/sign-in");
  });

  it("passes a configured path below /sign-in", () => {
    setKeys("present");
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/sign-in/start");
    expect(render().props.signInUrl).toBe("/sign-in/start");
  });

  it.each([
    "/welcome/sign-in",
    "https://example.com/sign-in",
    "//example.com/sign-in",
    "/sign-in\\evil",
    "/dashboard",
  ])("falls back to /sign-in for the raw value %s", (raw) => {
    setKeys("present");
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", raw);
    expect(render().props.signInUrl).toBe("/sign-in");
  });

  it("renders without the provider when keys are missing", () => {
    setKeys("");
    vi.stubEnv("NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/sign-in/start");
    const element = render();
    expect(element.type).toBe("html");
    expect(element.props.signInUrl).toBeUndefined();
  });
});
