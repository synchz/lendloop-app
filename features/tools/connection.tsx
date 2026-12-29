"use client";

import { useAuth } from "@clerk/nextjs";
import { ConvexReactClient, useConvexAuth, useMutation, useQuery } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { getFunctionName, makeFunctionReference, type FunctionReference } from "convex/server";
import { Component, createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import {
  deriveSessionGate,
  queryCacheKey,
  selectQueryResult,
  SessionQueryCache,
  type QueryCache,
  type Registration,
  type SessionGate,
} from "./query-cache";

export type { SessionGate } from "./query-cache";

const register = makeFunctionReference<"mutation", Record<string, never>, null>("tools:register");

export type SharedSession = { gate: SessionGate; cache: QueryCache | null };

// Exported for tests; pages read it through the hooks below.
export const SharedSessionContext = createContext<SharedSession | null>(null);

/*
 * One Convex client for the whole signed-in area, mounted by the signed-in
 * layout. It sends the signed-in user's token with every call and keeps the
 * session gate and the query cache, so moving between pages reuses the
 * connection instead of starting a new one. Without a valid Convex URL nothing
 * is mounted and each page shows its own "not configured" notice.
 */
export function SharedConvexSession({ url, children }: { url: string | null; children: ReactNode }) {
  if (url === null) return children;
  return <AuthedConvex url={url}>{children}</AuthedConvex>;
}

function AuthedConvex({ url, children }: { url: string; children: ReactNode }) {
  const [client] = useState(() => new ConvexReactClient(url));
  return (
    <ConvexProviderWithClerk client={client} useAuth={useAuth}>
      <SessionGateProvider>{children}</SessionGateProvider>
    </ConvexProviderWithClerk>
  );
}

/*
 * Waits for the Convex session, then asks the server once per signed-in user to
 * create the caller's own user row if it is missing. The server derives who the
 * caller is from the token; nothing about the user is sent. Queries start only
 * when the gate is "ready".
 */
function SessionGateProvider({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { userId } = useAuth();
  const registerSelf = useMutation(register);
  const [registration, setRegistration] = useState<Registration>(null);
  const [caches] = useState(() => new SessionQueryCache());

  const key = isAuthenticated && userId ? userId : null;

  useEffect(() => {
    if (key === null || registration?.key === key) return;
    let active = true;
    registerSelf({}).then(
      () => {
        if (active) setRegistration({ key, status: "done" });
      },
      () => {
        if (active) setRegistration({ key, status: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [key, registration, registerSelf]);

  const gate = deriveSessionGate({ isLoading, isAuthenticated, key, registration });
  // The cache belongs to one user. Signing out or switching user drops it.
  const cache = caches.forUser(gate === "signed-out" || !userId ? null : userId);
  const value = useMemo(() => ({ gate, cache }), [gate, cache]);

  return <SharedSessionContext.Provider value={value}>{children}</SharedSessionContext.Provider>;
}

/** True inside the signed-in layout's shared Convex session. */
export function useHasSharedSession(): boolean {
  return useContext(SharedSessionContext) !== null;
}

/** The shared session gate. Outside the shared session it stays "loading". */
export function useSessionGate(): SessionGate {
  return useContext(SharedSessionContext)?.gate ?? "loading";
}

/*
 * useQuery that also remembers the last result for this query and arguments.
 * While the live subscription has no result yet (for example right after
 * navigating back to a page), the remembered result is returned; as soon as
 * the server sends a result, that one is returned and remembered instead. The
 * subscription itself is the normal Convex one, so server updates arrive as
 * before. Nothing is returned from the cache once the session is signed out or
 * failed.
 */
export function useCachedQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: Query["_args"] | "skip",
): Query["_returnType"] | undefined {
  const session = useContext(SharedSessionContext);
  const live = useQuery(query, args) as Query["_returnType"] | undefined;
  const cache = session?.cache ?? null;
  const gate = session?.gate ?? "loading";
  const key = args === "skip" ? null : queryCacheKey(getFunctionName(query), args);

  useEffect(() => {
    if (cache !== null && key !== null && live !== undefined && gate === "ready") cache.set(key, live);
  }, [cache, key, live, gate]);

  const cached = cache !== null && key !== null ? (cache.get(key) as Query["_returnType"] | undefined) : undefined;
  return selectQueryResult(gate, live, cached);
}

// A failed query throws while rendering; show a fixed view, never the error.
export class ErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
