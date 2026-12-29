"use client";

import { useMutation } from "convex/react";

import { markReturnedRef } from "@/features/loans/references";
import { ErrorBoundary, useCachedQuery, useHasSharedSession, useSessionGate } from "@/features/tools/connection";
import { resolveConvexUrl } from "@/lib/convex-config";

import { MyRequestsView, type MyRequestsActions, type MyRequestsState } from "./my-requests-view";
import { listMyRequestsRef } from "./references";
import { useActionRunner } from "./use-action-runner";
import { useNow } from "./use-now";

const noActions: MyRequestsActions = {
  markReturned: async () => undefined,
  askConfirm: () => undefined,
  cancelConfirm: () => undefined,
};

function UnavailableView({ kind }: { kind: "unavailable" | "error" }) {
  return <MyRequestsView state={{ kind }} actions={noActions} busyId={null} status={null} error={null} />;
}

/*
 * The signed-in user's own requests. Data comes from `requests:listMine`, which
 * authenticates the caller and returns only their own rows. Without
 * NEXT_PUBLIC_CONVEX_URL the page still renders, with a clear notice.
 */
export function MyRequests() {
  const shared = useHasSharedSession();
  const url = resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL);
  if (url === null || !shared) return <UnavailableView kind="unavailable" />;
  return (
    <ErrorBoundary fallback={<UnavailableView kind="error" />}>
      <LiveMyRequests />
    </ErrorBoundary>
  );
}

function LiveMyRequests() {
  const gate = useSessionGate();
  const requests = useCachedQuery(listMyRequestsRef, gate === "ready" ? {} : "skip");
  const markReturned = useMutation(markReturnedRef);
  const { busyId, status, error, run, confirm, askConfirm, cancelConfirm } = useActionRunner();
  const now = useNow();

  const actions: MyRequestsActions = {
    markReturned: (id) =>
      run(id, async () => {
        const result = await markReturned({ requestId: id });
        return result.alreadyReturned ? "That loan was already marked as returned." : "Marked as returned.";
      }),
    askConfirm,
    cancelConfirm,
  };

  let state: MyRequestsState;
  if (gate === "signed-out") state = { kind: "signed-out" };
  else if (gate === "failed") state = { kind: "error" };
  else if (gate === "loading" || requests === undefined) state = { kind: "loading" };
  else state = { kind: "ready", requests };

  return (
    <MyRequestsView
      state={state}
      actions={actions}
      busyId={busyId}
      status={status}
      error={error}
      confirm={confirm}
      now={now}
    />
  );
}
