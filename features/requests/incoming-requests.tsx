"use client";

import { useMutation } from "convex/react";

import { markReturnedRef } from "@/features/loans/references";
import { ErrorBoundary, useCachedQuery, useHasSharedSession, useSessionGate } from "@/features/tools/connection";
import { resolveConvexUrl } from "@/lib/convex-config";

import {
  IncomingRequestsView,
  type IncomingRequestsActions,
  type IncomingRequestsState,
} from "./incoming-requests-view";
import { approveRequestRef, declineRequestRef, listIncomingRequestsRef } from "./references";
import { useActionRunner } from "./use-action-runner";
import { useNow } from "./use-now";

const noActions: IncomingRequestsActions = {
  approve: async () => undefined,
  decline: async () => undefined,
  markReturned: async () => undefined,
  askConfirm: () => undefined,
  cancelConfirm: () => undefined,
};

function UnavailableView({ kind }: { kind: "unavailable" | "error" }) {
  return (
    <IncomingRequestsView state={{ kind }} actions={noActions} busyId={null} status={null} error={null} />
  );
}

/*
 * Requests on the signed-in user's own tools. Data comes from
 * `requests:listIncoming`, which authenticates the caller and returns only
 * requests on tools they own. Without NEXT_PUBLIC_CONVEX_URL the page still
 * renders, with a clear notice.
 */
export function IncomingRequests() {
  const shared = useHasSharedSession();
  const url = resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL);
  if (url === null || !shared) return <UnavailableView kind="unavailable" />;
  return (
    <ErrorBoundary fallback={<UnavailableView kind="error" />}>
      <LiveIncomingRequests />
    </ErrorBoundary>
  );
}

function LiveIncomingRequests() {
  const gate = useSessionGate();
  const requests = useCachedQuery(listIncomingRequestsRef, gate === "ready" ? {} : "skip");
  const approve = useMutation(approveRequestRef);
  const decline = useMutation(declineRequestRef);
  const markReturned = useMutation(markReturnedRef);
  const { busyId, status, error, run, confirm, askConfirm, cancelConfirm } = useActionRunner();
  const now = useNow();

  // Each call names only the request; the server derives who is asking.
  const actions: IncomingRequestsActions = {
    approve: (id) =>
      run(id, async () => {
        await approve({ requestId: id });
        return "Request approved.";
      }),
    decline: (id) =>
      run(id, async () => {
        await decline({ requestId: id });
        return "Request declined.";
      }),
    markReturned: (id) =>
      run(id, async () => {
        const result = await markReturned({ requestId: id });
        return result.alreadyReturned ? "That loan was already marked as returned." : "Marked as returned.";
      }),
    askConfirm,
    cancelConfirm,
  };

  let state: IncomingRequestsState;
  if (gate === "signed-out") state = { kind: "signed-out" };
  else if (gate === "failed") state = { kind: "error" };
  else if (gate === "loading" || requests === undefined) state = { kind: "loading" };
  else state = { kind: "ready", requests };

  return (
    <IncomingRequestsView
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
