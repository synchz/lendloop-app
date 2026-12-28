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

  let state: ToolListState;
  if (gate === "signed-out") state = { kind: "signed-out" };
  else if (gate === "failed") state = { kind: "error" };
  else if (gate === "loading" || tools === undefined) state = { kind: "loading" };
  else state = { kind: "ready", tools };

  return (
    <ToolListView
      state={state}
      category={category}
      onCategoryChange={(value) => setCategory(asCategory(value))}
    />
  );
}
