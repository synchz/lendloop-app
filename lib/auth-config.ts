/*
 * Framework-free sign-in configuration and routing decisions for the web app.
 *
 * These helpers only decide where a visitor goes. They are not authorization:
 * Convex authenticates and authorizes every protected query and mutation.
 */

export type AuthEnv = Readonly<Record<string, string | undefined>>;

export const DEFAULT_SIGN_IN_PATH = "/sign-in";
export const AFTER_SIGN_IN_PATH = "/dashboard";
export const PROTECTED_PATH_PREFIXES: readonly string[] = ["/dashboard"];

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
 * The sign-in page path. Only a same-site absolute path is accepted, so a
 * setting can never send visitors to another site. Anything else, including a
 * path that would loop through a protected route (with or without a query or
 * fragment), falls back to /sign-in.
 */
export function resolveSignInPath(configured: string | undefined): string {
  const value = (configured ?? "").trim();
  if (value === "") return DEFAULT_SIGN_IN_PATH;
  if (!value.startsWith("/") || value.startsWith("//")) return DEFAULT_SIGN_IN_PATH;
  if (value.includes("\\") || hasControlCharacter(value)) {
    return DEFAULT_SIGN_IN_PATH;
  }
  if (isProtectedPath(pathWithoutQueryOrFragment(value))) return DEFAULT_SIGN_IN_PATH;
  return value;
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
