import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";
import {
  clerkFrontendApiOrigin,
  contentSecurityPolicy,
  convexOrigins,
  securityHeaders,
} from "../../lib/security-headers";

/*
 * The response headers built from the public build settings. Keys and deployment
 * addresses are assembled at run time from harmless parts, so no file holds a
 * value that looks like a real key or deployment.
 */

const CLERK_HOST = "example-instance-12.clerk.accounts.dev";
const publishableKey = (host: string, type = "test") => `pk_${type}_${btoa(`${host}$`)}`;
const CONVEX_URL = `https://example-deployment-34${".convex"}${".cloud"}`;

function directives(policy: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    map.set(name, values);
  }
  return map;
}

describe("clerkFrontendApiOrigin", () => {
  it("decodes the Frontend API host from a development or production publishable key", () => {
    expect(clerkFrontendApiOrigin(publishableKey(CLERK_HOST))).toBe(`https://${CLERK_HOST}`);
    expect(clerkFrontendApiOrigin(publishableKey("clerk.example.org", "live"))).toBe("https://clerk.example.org");
  });

  it.each([
    ["missing", undefined],
    ["blank", "  "],
    ["another prefix", `sk_test_${btoa(`${CLERK_HOST}$`)}`],
    ["no terminating dollar", `pk_test_${btoa(CLERK_HOST)}`],
    ["not base64", "pk_test_%%%"],
    ["a host with a path", publishableKey("example.org/evil")],
    ["a host with a space", publishableKey("example.org evil.org")],
    ["a header break", publishableKey("example.org\r\nX-Evil: 1")],
    ["a single label", publishableKey("localhost")],
  ])("refuses a key that is %s", (_label, key) => {
    expect(clerkFrontendApiOrigin(key)).toBeNull();
  });
});

describe("convexOrigins", () => {
  it("allows the deployment over https and wss", () => {
    expect(convexOrigins(CONVEX_URL)).toEqual([CONVEX_URL, CONVEX_URL.replace("https:", "wss:")]);
  });

  it("allows a local deployment over http and ws, with its port", () => {
    expect(convexOrigins("http://127.0.0.1:3210")).toEqual(["http://127.0.0.1:3210", "ws://127.0.0.1:3210"]);
  });

  it.each([undefined, "", "not a url", "ftp://example.org", "https://user:pw@example.org"])(
    "gives nothing for %s",
    (value) => {
      expect(convexOrigins(value)).toEqual([]);
    },
  );
});

describe("contentSecurityPolicy", () => {
  const configured = directives(
    contentSecurityPolicy({
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: publishableKey(CLERK_HOST),
      NEXT_PUBLIC_CONVEX_URL: CONVEX_URL,
      NODE_ENV: "production",
    }),
  );

  it("refuses framing, plugins and foreign base and form targets", () => {
    expect(configured.get("default-src")).toEqual(["'self'"]);
    expect(configured.get("frame-ancestors")).toEqual(["'none'"]);
    expect(configured.get("object-src")).toEqual(["'none'"]);
    expect(configured.get("base-uri")).toEqual(["'self'"]);
    expect(configured.get("form-action")).toEqual(["'self'"]);
  });

  it("loads Clerk's script from the instance's Frontend API and the Turnstile challenge, and no other host", () => {
    const scripts = configured.get("script-src") ?? [];
    expect(scripts).toContain(`https://${CLERK_HOST}`);
    expect(scripts).toContain("https://challenges.cloudflare.com");
    expect(scripts).not.toContain("https:");
    expect(scripts).not.toContain("http:");
    expect(scripts).not.toContain("*");
    expect(scripts).not.toContain("'unsafe-eval'");
  });

  it("connects to Clerk, Clerk telemetry and the Convex deployment over https and wss", () => {
    const connect = configured.get("connect-src") ?? [];
    expect(connect).toEqual(
      expect.arrayContaining([
        "'self'",
        `https://${CLERK_HOST}`,
        "https://clerk-telemetry.com",
        CONVEX_URL,
        CONVEX_URL.replace("https:", "wss:"),
      ]),
    );
  });

  it("lets Clerk's sign-in checks connect to its protection hosts on any port, as they use 8443, 18443, 2082 and 992", () => {
    expect(configured.get("connect-src")).toContain("https://*.protect.clerk.com:*");
    expect(configured.get("script-src")).toContain("https://*.protect.clerk.com");
    expect(configured.get("frame-src")).toContain("https://*.protect.clerk.com");
  });

  it("allows Clerk images, the Turnstile frame and blob workers", () => {
    expect(configured.get("img-src")).toContain("https://img.clerk.com");
    expect(configured.get("frame-src")).toContain("https://challenges.cloudflare.com");
    expect(configured.get("worker-src")).toEqual(["'self'", "blob:"]);
  });

  it("names no Clerk or Convex host when the app is built without keys", () => {
    const keyless = contentSecurityPolicy({ NODE_ENV: "production" });
    expect(keyless).not.toMatch(/clerk\.accounts|convex/);
    expect(directives(keyless).get("connect-src")).toContain("'self'");
  });

  it("allows eval only outside a production build, for the development server", () => {
    expect(directives(contentSecurityPolicy({ NODE_ENV: "development" })).get("script-src")).toContain(
      "'unsafe-eval'",
    );
  });
});

describe("securityHeaders and next.config.ts", () => {
  it("sends the hardening headers with fixed values", () => {
    const headers = new Map(securityHeaders({}).map(({ key, value }) => [key, value]));
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    expect(headers.get("Content-Security-Policy")).toMatch(/frame-ancestors 'none'/);
  });

  it("applies them to every path", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe("/:path*");
    expect(rules[0].headers.map((header) => header.key)).toEqual(securityHeaders({}).map((header) => header.key));
  });
});
