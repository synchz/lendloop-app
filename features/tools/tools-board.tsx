"use client";

import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useState } from "react";

import { TOOL_CATEGORIES, type ToolCategory } from "@/convex/domain/catalog";
import { resolveConvexUrl } from "@/lib/convex-config";

import { AuthedConvex, ErrorBoundary, useSessionGate } from "./connection";
import { ToolListView, type ToolListState, type ToolRow } from "./tool-list-view";

const listActive = makeFunctionReference<"query", { category?: ToolCategory }, ToolRow[]>(
  "tools:listActive",
);

// The caller's own active listings. Used only to leave the request link off
// their own tools; the server refuses a request on one's own tool regardless.
const listOwn = makeFunctionReference<"query", Record<string, never>, { id: string }[]>(
  "tools:listMine",
);

function asCategory(value: string): ToolCategory | "" {
  return (TOOL_CATEGORIES as readonly string[]).includes(value) ? (value as ToolCategory) : "";
}

const ignore = () => undefined;

/*
 * Discovery for signed-in users. Data comes from `tools:listActive`, which
 * authenticates the caller and computes availability on the server. Without
 * NEXT_PUBLIC_CONVEX_URL the page still renders, with a clear notice.
 */
export function ToolsBoard() {
  const url = resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL);
  if (url === null) {
    return <ToolListView state={{ kind: "unavailable" }} category="" onCategoryChange={ignore} />;
  }
  return (
    <AuthedConvex url={url}>
      <ErrorBoundary
        fallback={<ToolListView state={{ kind: "error" }} category="" onCategoryChange={ignore} />}
      >
        <LiveToolList />
      </ErrorBoundary>
    </AuthedConvex>
  );
}

function LiveToolList() {
  const gate = useSessionGate();
  const [category, setCategory] = useState<ToolCategory | "">("");
  const tools = useQuery(
    listActive,
    gate === "ready" ? (category === "" ? {} : { category }) : "skip",
  );
  const own = useQuery(listOwn, gate === "ready" ? {} : "skip");

  let state: ToolListState;
  if (gate === "signed-out") state = { kind: "signed-out" };
  else if (gate === "failed") state = { kind: "error" };
  else if (gate === "loading" || tools === undefined) state = { kind: "loading" };
  else state = { kind: "ready", tools };

  // Until the caller's own listings are known no request link is offered.
  const ownIds = own === undefined ? null : new Set(own.map((listing) => listing.id));
  const requestableIds =
    state.kind === "ready" && ownIds !== null
      ? state.tools.filter((tool) => !ownIds.has(tool.id)).map((tool) => tool.id)
      : undefined;

  return (
    <ToolListView
      state={state}
      category={category}
      onCategoryChange={(value) => setCategory(asCategory(value))}
      requestableIds={requestableIds}
    />
  );
}
