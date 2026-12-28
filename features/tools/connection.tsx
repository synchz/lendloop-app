"use client";

import { useAuth } from "@clerk/nextjs";
import { ConvexReactClient, useConvexAuth, useMutation } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { makeFunctionReference } from "convex/server";
import { Component, useEffect, useState, type ReactNode } from "react";

const register = makeFunctionReference<"mutation", Record<string, never>, null>("tools:register");

/** Convex client that sends the signed-in user's token with every call. */
export function AuthedConvex({ url, children }: { url: string; children: ReactNode }) {
  const [client] = useState(() => new ConvexReactClient(url));
  return (
    <ConvexProviderWithClerk client={client} useAuth={useAuth}>
      {children}
    </ConvexProviderWithClerk>
  );
}

export type SessionGate = "loading" | "signed-out" | "failed" | "ready";

/*
 * Waits for the Convex session, then asks the server to create the caller's own
 * user row if it is missing. The server derives who the caller is from the
 * token; nothing about the user is sent. Queries start only when "ready".
 */
export function useSessionGate(): SessionGate {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const registerSelf = useMutation(register);
  const [registered, setRegistered] = useState<"idle" | "done" | "failed">("idle");

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    registerSelf({}).then(
      () => {
        if (active) setRegistered("done");
      },
      () => {
        if (active) setRegistered("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [isAuthenticated, registerSelf]);

  if (isLoading) return "loading";
  if (!isAuthenticated) return "signed-out";
  if (registered === "failed") return "failed";
  return registered === "done" ? "ready" : "loading";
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
