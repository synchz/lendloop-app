import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Issuer validation for the Convex auth provider (REQ-010-AC2, REQ-010-AC3).
 * An issuer that is missing or not an https URL with a host trusts nothing, so
 * every token is rejected.
 */

const NAME = "CLERK_JWT_ISSUER_DOMAIN";

async function loadProviders() {
  vi.resetModules();
  const mod = await import("../../convex/auth.config");
  return mod.default.providers;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("convex/auth.config negative cases", () => {
  it("trusts no issuer when the variable is not set at all", async () => {
    const saved = process.env[NAME];
    delete process.env[NAME];
    try {
      expect(await loadProviders()).toEqual([]);
    } finally {
      if (saved !== undefined) process.env[NAME] = saved;
    }
  });

  it("trusts no issuer for other schemes", async () => {
    for (const value of [
      "ftp://issuer.example",
      "ws://issuer.example",
      "javascript:alert(1)",
      "data:text/plain,issuer",
      "file:///issuer",
      "HTTP://issuer.example",
    ]) {
      vi.stubEnv(NAME, value);
      expect(await loadProviders(), value).toEqual([]);
    }
  });

  it("trusts no issuer for a scheme with no host", async () => {
    for (const value of ["https://", "https:///", "https://:443", "//issuer.example"]) {
      vi.stubEnv(NAME, value);
      expect(await loadProviders(), value).toEqual([]);
    }
  });

  it("trusts no issuer when the host contains whitespace", async () => {
    vi.stubEnv(NAME, "https://issuer .example");
    expect(await loadProviders()).toEqual([]);
  });

  it("trusts exactly one provider and always for the convex audience", async () => {
    vi.stubEnv(NAME, "https://issuer.example");
    vi.stubEnv("CLERK_JWT_AUDIENCE", "attacker-audience");
    const providers = await loadProviders();
    expect(providers).toHaveLength(1);
    expect(providers[0]).toMatchObject({ applicationID: "convex" });
  });

  it("does not trust a comma-separated list of issuers", async () => {
    vi.stubEnv(NAME, "https://issuer.example,https://other.example");
    const providers = await loadProviders();
    expect(providers.length).toBeLessThanOrEqual(1);
    for (const provider of providers) {
      expect(provider).not.toMatchObject({ domain: "https://other.example" });
    }
  });
});
