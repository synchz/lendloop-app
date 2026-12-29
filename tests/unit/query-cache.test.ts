import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { makeFunctionReference } from "convex/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ live: undefined as unknown, calls: [] as unknown[] }));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({}) }));
vi.mock("convex/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("convex/react")>();
  return {
    ...actual,
    useQuery: (_query: unknown, args: unknown) => {
      mocks.calls.push(args);
      return args === "skip" ? undefined : mocks.live;
    },
  };
});

import { SharedSessionContext, useCachedQuery, type SharedSession } from "../../features/tools/connection";
import {
  deriveSessionGate,
  QueryCache,
  queryCacheKey,
  selectQueryResult,
  SessionQueryCache,
} from "../../features/tools/query-cache";

/*
 * TASK-NAV-CACHE: the last result of each signed-in query is kept in memory for
 * the signed-in user, shown while the live subscription is still loading, and
 * replaced by the live result as soon as it arrives.
 */

const root = resolve(__dirname, "../..");
const listMine = makeFunctionReference<"query", Record<string, never>, string[]>("tools:listMine");

function Probe({ args }: { args: Record<string, never> | "skip" }) {
  const result = useCachedQuery(listMine, args);
  return createElement("output", null, result === undefined ? "loading" : result.join(","));
}

function render(session: SharedSession | null, args: Record<string, never> | "skip" = {}) {
  return renderToStaticMarkup(
    createElement(SharedSessionContext.Provider, { value: session }, createElement(Probe, { args })),
  );
}

beforeEach(() => {
  mocks.live = undefined;
  mocks.calls = [];
});

describe("queryCacheKey", () => {
  it("is the same for the same query and arguments in any key order", () => {
    expect(queryCacheKey("tools:listActive", { a: 1, b: "x" })).toBe(queryCacheKey("tools:listActive", { b: "x", a: 1 }));
  });

  it("differs by query name and by arguments", () => {
    expect(queryCacheKey("tools:listActive", {})).not.toBe(queryCacheKey("tools:listMine", {}));
    expect(queryCacheKey("tools:listActive", { category: "garden" })).not.toBe(
      queryCacheKey("tools:listActive", { category: "power" }),
    );
    expect(queryCacheKey("tools:listActive", {})).not.toBe(queryCacheKey("tools:listActive", { category: "garden" }));
  });

  it("ignores undefined arguments, as Convex does", () => {
    expect(queryCacheKey("tools:listActive", { category: undefined })).toBe(queryCacheKey("tools:listActive", {}));
  });
});

describe("selectQueryResult", () => {
  it("shows the cached value while the live result is loading", () => {
    expect(selectQueryResult("ready", undefined, ["cached"])).toEqual(["cached"]);
  });

  it("prefers the live value over the cached one", () => {
    expect(selectQueryResult("ready", ["live"], ["cached"])).toEqual(["live"]);
  });

  it("returns undefined on a first load with nothing cached", () => {
    expect(selectQueryResult("ready", undefined, undefined)).toBeUndefined();
  });

  it.each(["signed-out", "failed"] as const)("never shows anything when the gate is %s", (gate) => {
    expect(selectQueryResult(gate, undefined, ["cached"])).toBeUndefined();
    expect(selectQueryResult(gate, ["live"], ["cached"])).toBeUndefined();
  });
});

describe("SessionQueryCache", () => {
  it("keeps one cache for the same user", () => {
    const caches = new SessionQueryCache();
    const first = caches.forUser("user_a");
    first?.set("k", 1);
    expect(caches.forUser("user_a")).toBe(first);
    expect(caches.forUser("user_a")?.get("k")).toBe(1);
  });

  it("clears the cache when the signed-in user changes", () => {
    const caches = new SessionQueryCache();
    caches.forUser("user_a")?.set("k", "a's data");
    const next = caches.forUser("user_b");
    expect(next?.get("k")).toBeUndefined();
    expect(next?.size).toBe(0);
  });

  it("has no cache when signed out, and does not bring the old one back", () => {
    const caches = new SessionQueryCache();
    caches.forUser("user_a")?.set("k", "a's data");
    expect(caches.forUser(null)).toBeNull();
    expect(caches.forUser("user_a")?.get("k")).toBeUndefined();
  });
});

describe("deriveSessionGate", () => {
  const base = { isLoading: false, isAuthenticated: true, key: "user_a" };

  it("is loading while Convex auth is loading", () => {
    expect(deriveSessionGate({ ...base, isLoading: true, registration: null })).toBe("loading");
  });

  it("is signed-out without a Convex session", () => {
    expect(deriveSessionGate({ ...base, isAuthenticated: false, key: null, registration: null })).toBe("signed-out");
  });

  it("waits for registration, then is ready or failed", () => {
    expect(deriveSessionGate({ ...base, registration: null })).toBe("loading");
    expect(deriveSessionGate({ ...base, registration: { key: "user_a", status: "done" } })).toBe("ready");
    expect(deriveSessionGate({ ...base, registration: { key: "user_a", status: "failed" } })).toBe("failed");
  });

  it("does not reuse another user's registration", () => {
    expect(deriveSessionGate({ ...base, key: "user_b", registration: { key: "user_a", status: "done" } })).toBe(
      "loading",
    );
  });
});

describe("useCachedQuery", () => {
  const key = queryCacheKey("tools:listMine", {});

  function session(gate: SharedSession["gate"], cached?: string[]): SharedSession {
    const cache = new QueryCache();
    if (cached !== undefined) cache.set(key, cached);
    return { gate, cache };
  }

  it("shows the cached value while the live subscription is loading", () => {
    expect(render(session("ready", ["drill"]))).toBe("<output>drill</output>");
  });

  it("shows the live value instead of the cached one once it arrives", () => {
    mocks.live = ["drill", "ladder"];
    expect(render(session("ready", ["drill"]))).toBe("<output>drill,ladder</output>");
  });

  it("keeps the live subscription open while showing cached data", () => {
    render(session("ready", ["drill"]));
    expect(mocks.calls).toEqual([{}]);
  });

  it("shows the loading state on a first load", () => {
    expect(render(session("ready"))).toBe("<output>loading</output>");
  });

  it.each(["signed-out", "failed"] as const)("shows no cached data when the gate is %s", (gate) => {
    expect(render(session(gate, ["drill"]))).toBe("<output>loading</output>");
  });

  it("shows nothing cached for a skipped query or without a cache", () => {
    expect(render(session("ready", ["drill"]), "skip")).toBe("<output>loading</output>");
    expect(render({ gate: "ready", cache: null })).toBe("<output>loading</output>");
  });
});

describe("one shared session for the signed-in area", () => {
  it("is mounted once in the signed-in layout", () => {
    const layout = readFileSync(resolve(root, "app/(app)/layout.tsx"), "utf8");
    expect(layout).toMatch(/<SharedConvexSession[\s\S]*<AppShell>/);
  });

  it.each([
    "features/tools/tools-board.tsx",
    "features/tools/my-listings.tsx",
    "features/requests/my-requests.tsx",
    "features/requests/incoming-requests.tsx",
    "features/tools/request/request-form.tsx",
    "features/admin/admin-page.tsx",
    "features/admin/admin-nav-link.tsx",
    "features/admin/delivery-failures.tsx",
  ])("%s creates no Convex client of its own", (file) => {
    const source = readFileSync(resolve(root, file), "utf8");
    expect(source).not.toMatch(/AuthedConvex|ConvexReactClient|ConvexProvider/);
    expect(source).toMatch(/useCachedQuery/);
  });
});
