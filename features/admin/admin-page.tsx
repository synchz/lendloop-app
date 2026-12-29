"use client";

import { useMutation } from "convex/react";
import { useState } from "react";

import { ErrorBoundary, useCachedQuery, useHasSharedSession, useSessionGate } from "@/features/tools/connection";
import { errorCodeOf } from "@/features/tools/messages";
import { resolveConvexUrl } from "@/lib/convex-config";

import { AdminView, type AdminActions, type AdminState } from "./admin-view";
import { DeliveryFailuresSection } from "./delivery-failures";
import { describeAdminError } from "./messages";
import {
  isAdminRef,
  listLendersRef,
  listListingsRef,
  listLoansRef,
  markTrustedRef,
  removeListingRef,
  unmarkTrustedRef,
} from "./references";

const noActions: AdminActions = {
  askRemove: () => undefined,
  cancelRemove: () => undefined,
  confirmRemove: async () => undefined,
  setTrusted: async () => undefined,
};

function UnavailableView({ kind }: { kind: "unavailable" | "error" }) {
  return (
    <AdminView
      state={{ kind }}
      actions={noActions}
      confirmRemoveId={null}
      busyId={null}
      status={null}
      error={null}
    />
  );
}

/*
 * The admin page. Data comes from the admin queries, which authenticate the
 * caller and check the admin role on the server; this component only asks
 * `admin:isAdmin` so it can show a clear "not allowed" message to everyone else.
 * That is a convenience, not authorization. Without NEXT_PUBLIC_CONVEX_URL the
 * page still renders, with a clear notice.
 */
export function AdminConsole() {
  const shared = useHasSharedSession();
  const url = resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL);
  if (url === null || !shared) return <UnavailableView kind="unavailable" />;
  return (
    <ErrorBoundary fallback={<UnavailableView kind="error" />}>
      <LiveAdmin />
    </ErrorBoundary>
  );
}

function LiveAdmin() {
  const gate = useSessionGate();
  const who = useCachedQuery(isAdminRef, gate === "ready" ? {} : "skip");
  // The lists are requested only for an admin. The server refuses anyone else.
  const adminArgs = who?.isAdmin === true ? {} : "skip";
  const listings = useCachedQuery(listListingsRef, adminArgs);
  const loans = useCachedQuery(listLoansRef, adminArgs);
  const lenders = useCachedQuery(listLendersRef, adminArgs);

  const removeListing = useMutation(removeListingRef);
  const markTrusted = useMutation(markTrustedRef);
  const unmarkTrusted = useMutation(unmarkTrustedRef);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // One change at a time; a refusal is shown as the server's plain-language answer.
  async function run(id: string, work: () => Promise<string>): Promise<void> {
    if (busyId !== null) return;
    setBusyId(id);
    setStatus(null);
    setError(null);
    try {
      setStatus(await work());
    } catch (failure) {
      setError(describeAdminError(errorCodeOf(failure)));
    } finally {
      setBusyId(null);
      setConfirmRemoveId(null);
    }
  }

  const actions: AdminActions = {
    askRemove: (id) => {
      setError(null);
      setConfirmRemoveId(id);
    },
    cancelRemove: () => setConfirmRemoveId(null),
    confirmRemove: (id) =>
      run(id, async () => {
        const result = await removeListing({ toolId: id });
        return result.alreadyRemoved
          ? "That listing was already removed."
          : "Listing removed. Requests and loans are kept.";
      }),
    setTrusted: (id, next) =>
      run(id, async () => {
        if (next) {
          await markTrusted({ userId: id });
          return "Marked as a trusted lender.";
        }
        await unmarkTrusted({ userId: id });
        return "Removed the trusted lender mark.";
      }),
  };

  let state: AdminState;
  if (gate === "signed-out") state = { kind: "signed-out" };
  else if (gate === "failed") state = { kind: "error" };
  else if (gate === "loading" || who === undefined) state = { kind: "loading" };
  else if (!who.isAdmin) state = who.setupRequired === true ? { kind: "setup-required" } : { kind: "not-authorized" };
  else if (listings === undefined || loans === undefined || lenders === undefined) state = { kind: "loading" };
  else state = { kind: "ready", listings, loans, lenders };

  return (
    <AdminView
      state={state}
      actions={actions}
      confirmRemoveId={confirmRemoveId}
      busyId={busyId}
      status={status}
      error={error}
      deliveryFailures={state.kind === "ready" ? <DeliveryFailuresSection /> : null}
    />
  );
}
