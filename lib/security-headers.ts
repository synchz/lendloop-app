/*
 * Response headers for every page: a Content Security Policy and the usual
 * browser hardening headers. Framework-free, so it is unit tested and used by
 * next.config.ts.
 *
 * The policy is built from the public settings the browser bundle is built with
 * (NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and NEXT_PUBLIC_CONVEX_URL), so it allows
 * exactly the Clerk and Convex hosts that bundle talks to. Next.js reads the
 * headers when the app is built, as it inlines those settings, so a new Clerk
 * instance or Convex deployment needs a new build either way.
 *
 * It is applied whether Clerk is configured or not: without keys the policy just
 * names no Clerk or Convex host. Clerk's own helper (clerkMiddleware's
 * contentSecurityPolicy option) is not used: it runs only when Clerk is
 * configured, and its non-strict policy allows scripts from any https: or http:
 * host. Its strict mode needs a nonce on every page, which makes every page
 * dynamic. Here script-src allows 'unsafe-inline' because the App Router's
 * prerendered pages carry inline scripts without a nonce; scripts from any other
 * host are refused.
 */

export type SecurityHeaderEnv = Readonly<{
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?: string;
  NEXT_PUBLIC_CONVEX_URL?: string;
  NODE_ENV?: string;
}>;

export type ResponseHeader = { key: string; value: string };

// A host name only: letters, digits, dots and hyphens, as a Clerk Frontend API host is.
const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const PUBLISHABLE_KEY_PATTERN = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/;

// Hosts Clerk's components load from or call, besides the instance's own Frontend API.
const CLERK_IMAGES = "https://img.clerk.com";
const CLERK_TELEMETRY = ["https://clerk-telemetry.com", "https://*.clerk-telemetry.com"];
const CLERK_PROTECTION = "https://*.protect.clerk.com";
// Clerk's sign-in checks fetch these hosts on several ports (8443, 18443, 2082 and 992
// were seen besides 443). A source without a port allows only 443, so connect-src
// allows any port; script-src and frame-src load from 443 only.
const CLERK_PROTECTION_CONNECT = "https://*.protect.clerk.com:*";
const CLOUDFLARE_CHALLENGES = "https://challenges.cloudflare.com";

function decodeBase64(text: string): string | null {
  try {
    const normalised = text.replaceAll("-", "+").replaceAll("_", "/");
    return atob(normalised);
  } catch {
    return null;
  }
}

/**
 * The origin of the Clerk Frontend API named by a publishable key
 * (`pk_test_` or `pk_live_` followed by the base64 of `<host>$`), or null when
 * the key is missing or not in that form.
 */
export function clerkFrontendApiOrigin(publishableKey: string | undefined): string | null {
  const match = PUBLISHABLE_KEY_PATTERN.exec((publishableKey ?? "").trim());
  if (match === null) return null;
  const decoded = decodeBase64(match[1]);
  if (decoded === null || !decoded.endsWith("$")) return null;
  const host = decoded.slice(0, -1).toLowerCase();
  return HOST_PATTERN.test(host) ? `https://${host}` : null;
}

/**
 * The origins the Convex client connects to for a deployment URL: the URL's own
 * origin for HTTP and the matching WebSocket origin (wss for https, ws for http).
 * Empty when the URL is missing or not http(s).
 */
export function convexOrigins(convexUrl: string | undefined): string[] {
  const value = (convexUrl ?? "").trim();
  if (value === "") return [];
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return [];
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return [];
  if (url.username !== "" || url.password !== "") return [];
  const socket = url.protocol === "https:" ? "wss:" : "ws:";
  return [url.origin, `${socket}//${url.host}`];
}

/** The Content-Security-Policy value for the given build settings. */
export function contentSecurityPolicy(env: SecurityHeaderEnv): string {
  const clerk = clerkFrontendApiOrigin(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const clerkHosts = clerk === null ? [] : [clerk];
  // `next dev` evaluates code for fast refresh; a production build never needs eval.
  const devEval = env.NODE_ENV === "production" ? [] : ["'unsafe-eval'"];

  const directives: [string, string[]][] = [
    ["default-src", ["'self'"]],
    ["base-uri", ["'self'"]],
    ["object-src", ["'none'"]],
    ["frame-ancestors", ["'none'"]],
    ["form-action", ["'self'"]],
    ["script-src", ["'self'", "'unsafe-inline'", ...devEval, ...clerkHosts, CLOUDFLARE_CHALLENGES, CLERK_PROTECTION]],
    ["style-src", ["'self'", "'unsafe-inline'"]],
    ["img-src", ["'self'", "data:", CLERK_IMAGES]],
    ["font-src", ["'self'"]],
    [
      "connect-src",
      [
        "'self'",
        ...clerkHosts,
        ...CLERK_TELEMETRY,
        CLERK_PROTECTION_CONNECT,
        ...convexOrigins(env.NEXT_PUBLIC_CONVEX_URL),
      ],
    ],
    ["frame-src", ["'self'", CLOUDFLARE_CHALLENGES, CLERK_PROTECTION]],
    ["worker-src", ["'self'", "blob:"]],
  ];
  return directives.map(([name, values]) => `${name} ${values.join(" ")}`).join("; ");
}

/** Every security header the app sends on its pages. */
export function securityHeaders(env: SecurityHeaderEnv): ResponseHeader[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(env) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // frame-ancestors 'none' above; this is for browsers that ignore it.
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  ];
}
