/*
 * In-memory cache of the last result of each signed-in query, so a page the
 * user returns to can show what it showed before while its live subscription
 * reconnects. The live result always wins as soon as it arrives. The cache lives
 * only in the browser tab's memory, belongs to one signed-in user and is dropped
 * when that user signs out or another user signs in.
 */

export type SessionGate = "loading" | "signed-out" | "failed" | "ready";

/** A stable key for a query: its function name and its arguments, with keys sorted. */
export function queryCacheKey(name: string, args: Record<string, unknown>): string {
  return `${name}:${stableStringify(args)}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

export class QueryCache {
  private readonly results = new Map<string, unknown>();

  get(key: string): unknown {
    return this.results.get(key);
  }

  set(key: string, value: unknown): void {
    this.results.set(key, value);
  }

  get size(): number {
    return this.results.size;
  }
}

/*
 * Hands out one QueryCache per signed-in user. Asking for a different user, or
 * for no user (signed out), drops the previous cache so one person's results
 * are never shown to another.
 */
export class SessionQueryCache {
  private owner: string | null = null;
  private cache = new QueryCache();

  forUser(userId: string | null): QueryCache | null {
    if (userId !== this.owner) {
      this.owner = userId;
      this.cache = new QueryCache();
    }
    return userId === null ? null : this.cache;
  }
}

/*
 * What a page should show for one query: the live result when there is one,
 * else the last result seen for the same query in this session, else
 * undefined (the page shows its loading state). Nothing is shown from the cache
 * once the session is signed out or failed.
 */
export function selectQueryResult<T>(gate: SessionGate, live: T | undefined, cached: T | undefined): T | undefined {
  if (gate === "signed-out" || gate === "failed") return undefined;
  return live !== undefined ? live : cached;
}

export type Registration = { key: string; status: "done" | "failed" } | null;

/*
 * The session gate from the Convex auth state and the registration result. The
 * registration counts only for the user it was made for (`key`).
 */
export function deriveSessionGate(input: {
  isLoading: boolean;
  isAuthenticated: boolean;
  key: string | null;
  registration: Registration;
}): SessionGate {
  if (input.isLoading) return "loading";
  if (!input.isAuthenticated) return "signed-out";
  // Convex has a session but the user id is not known yet: still loading.
  if (input.key === null) return "loading";
  if (input.registration === null || input.registration.key !== input.key) return "loading";
  return input.registration.status === "done" ? "ready" : "failed";
}
