/*
 * Framework-free sign-in configuration and routing decisions for the web app.
 *
 * These helpers only decide where a visitor goes. They are not authorization:
 * Convex authenticates and authorizes every protected query and mutation.
 */

export type AuthEnv = Readonly<Record<string, string | undefined>>;

export const DEFAULT_SIGN_IN_PATH = "/sign-in";
export const AFTER_SIGN_IN_PATH = "/dashboard";
export const PROTECTED_PATH_PREFIXES: readonly string[] = [
  "/dashboard",
  "/tools",
  "/my-listings",
  "/my-requests",
  "/incoming-requests",
  "/admin",
];

function present(value: string | undefined): boolean {
  return typeof value === "string" && value.trim() !== "";
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Clerk is usable only when both the browser key and the server key exist. */
export function isClerkConfigured(env: AuthEnv): boolean {
  return present(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) && present(env.CLERK_SECRET_KEY);
}

/** True for a protected route. Undecodable paths count as protected. */
export function isProtectedPath(pathname: string): boolean {
  let path: string;
  try {
    path = decodeURIComponent(pathname).toLowerCase();
  } catch {
    return true;
  }
  return PROTECTED_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

const MAX_DECODE_PASSES = 5;

/**
 * The path part of a value, without query or fragment. A "?" or "#" counts
 * whether it is written plainly or percent-encoded (also encoded twice), since
 * a server may decode it before routing. An undecodable value is returned as
 * it stands, and isProtectedPath treats it as protected.
 */
function pathWithoutQueryOrFragment(value: string): string {
  let current = value;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    const cut = current.search(/[?#]/);
    if (cut !== -1) current = current.slice(0, cut);
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return current;
    }
    if (decoded === current) return current;
    current = decoded;
  }
  return current;
}

/**
 * True when the path part is exactly /sign-in or below it. The check is on the
 * path as written, so "/sign-in%2Fx" or "/sign-ins" do not count. Dot segments
 * and backslashes (also percent-encoded) are refused because a browser could
 * resolve them to a path outside /sign-in.
 */
function isSignInRoutePath(value: string): boolean {
  const cut = value.search(/[?#]/);
  const written = cut === -1 ? value : value.slice(0, cut);
  if (written !== DEFAULT_SIGN_IN_PATH && !written.startsWith(`${DEFAULT_SIGN_IN_PATH}/`)) {
    return false;
  }
  const decoded = pathWithoutQueryOrFragment(value);
  if (decoded.includes("\\") || hasControlCharacter(decoded)) return false;
  return !decoded.split("/").some((segment) => segment === "." || segment === "..");
}

/**
 * The sign-in page path. The only sign-in route is /sign-in and the paths
 * below it, so a configured value is accepted only when its path part is
 * exactly /sign-in or starts with /sign-in/. Anything else falls back to
 * /sign-in: other same-site paths, full URLs, protocol-relative values,
 * backslashes, control characters and a protected path (with or without a
 * query or fragment, which would loop). A query or fragment on an accepted
 * value is kept; use resolveSignInFormPath where only the path is wanted.
 */
export function resolveSignInPath(configured: string | undefined): string {
  const value = (configured ?? "").trim();
  if (value === "") return DEFAULT_SIGN_IN_PATH;
  if (!value.startsWith("/") || value.startsWith("//")) return DEFAULT_SIGN_IN_PATH;
  if (value.includes("\\") || hasControlCharacter(value)) {
    return DEFAULT_SIGN_IN_PATH;
  }
  if (isProtectedPath(pathWithoutQueryOrFragment(value))) return DEFAULT_SIGN_IN_PATH;
  if (!isSignInRoutePath(value)) return DEFAULT_SIGN_IN_PATH;
  return value;
}

/** The sign-in path for the sign-in form: the resolved path without query or fragment. */
export function resolveSignInFormPath(configured: string | undefined): string {
  const resolved = resolveSignInPath(configured);
  const cut = resolved.search(/[?#]/);
  return cut === -1 ? resolved : resolved.slice(0, cut);
}

export type AccessDecision = "allow" | "sign-in";

/** Fail closed: allow only with Clerk configured and a session user. */
export function decideAccess(input: {
  clerkConfigured: boolean;
  userId: string | null | undefined;
}): AccessDecision {
  if (!input.clerkConfigured) return "sign-in";
  if (typeof input.userId !== "string" || input.userId === "") return "sign-in";
  return "allow";
}
