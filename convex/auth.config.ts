import type { AuthConfig } from "convex/server";

/*
 * Trust the Clerk issuer named by CLERK_JWT_ISSUER_DOMAIN, for the "convex"
 * audience. If the variable is missing, blank or not an https URL with a host,
 * no provider is trusted and every token is rejected (fail closed).
 */
function trustedIssuer(raw: string | undefined): string | null {
  const value = (raw ?? "").trim();
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname !== "" ? value : null;
  } catch {
    return null;
  }
}

const issuer = trustedIssuer(process.env.CLERK_JWT_ISSUER_DOMAIN);

export default {
  providers: issuer === null ? [] : [{ domain: issuer, applicationID: "convex" }],
} satisfies AuthConfig;
