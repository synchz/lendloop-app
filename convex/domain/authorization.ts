/*
 * Role rules. Pure functions: no framework imports.
 *
 * A role is never stored and never read from the client, from token claims or
 * from n8n. It is derived from the authenticated subject and the server
 * allowlist (LENDLOOP_ADMIN_CLERK_IDS) on every call.
 */
export type Role = "user" | "admin";

export function parseAdminAllowlist(raw: string | null | undefined): ReadonlySet<string> {
  if (typeof raw !== "string") return new Set();
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ""),
  );
}

export function roleForSubject(subject: string, allowlist: ReadonlySet<string>): Role {
  if (subject === "") return "user";
  return allowlist.has(subject) ? "admin" : "user";
}
