"use client";

import { ConvexProvider, ConvexReactClient, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Component, useState, type ReactNode } from "react";

import { resolveConvexUrl } from "@/lib/convex-config";

import { PublicToolsView, type PublicToolRow } from "./public-tools-view";

const listPublicTools = makeFunctionReference<"query", Record<string, never>, PublicToolRow[]>(
  "publicTools:list",
);

/*
 * The public tool list. Data comes from the Convex query `publicTools:list`,
 * which needs no sign-in. Without NEXT_PUBLIC_CONVEX_URL the page still renders
 * with a clear notice.
 */
export function PublicTools() {
  const url = resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL);
  if (url === null) return <PublicToolsView state={{ kind: "unavailable" }} />;
  return <ConnectedPublicTools url={url} />;
}

function ConnectedPublicTools({ url }: { url: string }) {
  const [client] = useState(() => new ConvexReactClient(url));
  return (
    <ConvexProvider client={client}>
      <ErrorBoundary fallback={<PublicToolsView state={{ kind: "error" }} />}>
        <LiveList />
      </ErrorBoundary>
    </ConvexProvider>
  );
}

function LiveList() {
  const tools = useQuery(listPublicTools, {});
  if (tools === undefined) return <PublicToolsView state={{ kind: "loading" }} />;
  return <PublicToolsView state={{ kind: "ready", tools }} />;
}

// A failed query throws while rendering; show a fixed message, never the error.
class ErrorBoundary extends Component<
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
