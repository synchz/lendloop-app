import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Convex auth provider configuration (REQ-010-AC2). The issuer comes from
 * CLERK_JWT_ISSUER_DOMAIN. A missing or unusable issuer yields no providers,
 * so no token is accepted.
 */

async function loadProviders() {
  vi.resetModules();
  const mod = await import("../../convex/auth.config");
  return mod.default.providers;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("convex/auth.config", () => {
  it("trusts the configured Clerk issuer for the convex audience", async () => {
    vi.stubEnv("CLERK_JWT_ISSUER_DOMAIN", "https://issuer.example");
    expect(await loadProviders()).toEqual([
      { domain: "https://issuer.example", applicationID: "convex" },
    ]);
  });

  it("trims the configured value", async () => {
    vi.stubEnv("CLERK_JWT_ISSUER_DOMAIN", "  https://issuer.example ");
    expect(await loadProviders()).toEqual([
      { domain: "https://issuer.example", applicationID: "convex" },
    ]);
  });

  it("trusts no issuer when the variable is missing or blank", async () => {
    vi.stubEnv("CLERK_JWT_ISSUER_DOMAIN", "");
    expect(await loadProviders()).toEqual([]);
    vi.stubEnv("CLERK_JWT_ISSUER_DOMAIN", "   ");
    expect(await loadProviders()).toEqual([]);
  });

  it("trusts no issuer when the value is not an https URL", async () => {
    for (const value of ["issuer.example", "http://issuer.example", "not a url"]) {
      vi.stubEnv("CLERK_JWT_ISSUER_DOMAIN", value);
      expect(await loadProviders(), value).toEqual([]);
    }
  });
});
