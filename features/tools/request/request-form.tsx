"use client";

import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useState } from "react";

import { describeRequestError } from "@/features/requests/messages";
import { createRequestRef } from "@/features/requests/references";
import { useNow } from "@/features/requests/use-now";
import { ErrorBoundary, useCachedQuery, useHasSharedSession, useSessionGate } from "@/features/tools/connection";
import { errorCodeOf } from "@/features/tools/messages";
import { todayUtc } from "@/convex/domain/dates";
import { resolveConvexUrl } from "@/lib/convex-config";

import { RequestFormView, type RequestFormState, type RequestFormValues } from "./request-form-view";

// The tool's name and category come from the existing signed-in queries. The
// own-listing list only decides whether the form is offered; the server refuses
// a request on the caller's own tool whatever this page shows.
type ListedTool = { id: string; name: string; category: string };

const listActive = makeFunctionReference<"query", Record<string, never>, ListedTool[]>("tools:listActive");
const listMine = makeFunctionReference<"query", Record<string, never>, ListedTool[]>("tools:listMine");

const ignore = async () => false;

function StaticView({ kind }: { kind: "unavailable" | "error" }) {
  return <RequestFormView state={{ kind }} busy={false} error={null} sent={false} onSubmit={ignore} />;
}

/*
 * The request form for one tool, reachable from Browse tools. Without
 * NEXT_PUBLIC_CONVEX_URL the page still renders, with a clear notice.
 */
export function RequestForm({ toolId }: { toolId: string }) {
  const shared = useHasSharedSession();
  const url = resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL);
  if (url === null || !shared) return <StaticView kind="unavailable" />;
  return (
    <ErrorBoundary fallback={<StaticView kind="error" />}>
      <LiveRequestForm toolId={toolId} />
    </ErrorBoundary>
  );
}

function LiveRequestForm({ toolId }: { toolId: string }) {
  const gate = useSessionGate();
  const tools = useCachedQuery(listActive, gate === "ready" ? {} : "skip");
  const own = useCachedQuery(listMine, gate === "ready" ? {} : "skip");
  const create = useMutation(createRequestRef);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const today = todayUtc(useNow());

  // Only the tool and the form's two dates are sent. The server derives the
  // borrower, the owner, the status and every time.
  async function submit(values: RequestFormValues): Promise<boolean> {
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      await create({ toolId, startDate: values.startDate, endDate: values.endDate });
      setSent(true);
      return true;
    } catch (failure) {
      setError(describeRequestError(errorCodeOf(failure)));
      return false;
    } finally {
      setBusy(false);
    }
  }

  let state: RequestFormState;
  if (gate === "signed-out") state = { kind: "signed-out" };
  else if (gate === "failed") state = { kind: "error" };
  else if (gate === "loading" || tools === undefined || own === undefined) state = { kind: "loading" };
  else {
    const tool = tools.find((candidate) => candidate.id === toolId);
    const isOwn = own.some((candidate) => candidate.id === toolId);
    state =
      tool === undefined || isOwn
        ? { kind: "not-requestable" }
        : { kind: "ready", tool: { name: tool.name, category: tool.category } };
  }

  return <RequestFormView state={state} busy={busy} error={error} sent={sent} onSubmit={submit} today={today} />;
}
