"use client";

import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useState } from "react";

import { resolveConvexUrl } from "@/lib/convex-config";

import { ErrorBoundary, useCachedQuery, useHasSharedSession, useSessionGate } from "./connection";
import type { ListingValues } from "./listing-form";
import { describeToolError, errorCodeOf } from "./messages";
import {
  MyListingsView,
  type MyListingRow,
  type MyListingsActions,
  type MyListingsState,
} from "./my-listings-view";

// Arguments carry only listing content or the listing's id. The server derives
// the owner from the signed-in session and checks every change itself.
const listMine = makeFunctionReference<"query", Record<string, never>, MyListingRow[]>(
  "tools:listMine",
);
const createTool = makeFunctionReference<"mutation", ListingValues, string>("tools:create");
const updateTool = makeFunctionReference<"mutation", ListingValues & { toolId: string }, null>(
  "tools:update",
);
const removeTool = makeFunctionReference<"mutation", { toolId: string }, null>("tools:remove");

const noActions: MyListingsActions = {
  create: async () => false,
  startEdit: () => undefined,
  cancelEdit: () => undefined,
  save: async () => false,
  askRemove: () => undefined,
  cancelRemove: () => undefined,
  confirmRemove: async () => undefined,
};

function UnavailableView({ kind }: { kind: "unavailable" | "error" }) {
  return (
    <MyListingsView
      state={{ kind }}
      actions={noActions}
      editingId={null}
      confirmRemoveId={null}
      busy={false}
      status={null}
      formError={null}
      listError={null}
    />
  );
}

/*
 * The signed-in user's own listings, with create, edit and remove. Data comes
 * from `tools:listMine`. Without NEXT_PUBLIC_CONVEX_URL the page still renders,
 * with a clear notice.
 */
export function MyListings() {
  const shared = useHasSharedSession();
  const url = resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL);
  if (url === null || !shared) return <UnavailableView kind="unavailable" />;
  return (
    <ErrorBoundary fallback={<UnavailableView kind="error" />}>
      <LiveMyListings />
    </ErrorBoundary>
  );
}

function LiveMyListings() {
  const gate = useSessionGate();
  const listings = useCachedQuery(listMine, gate === "ready" ? {} : "skip");
  const create = useMutation(createTool);
  const update = useMutation(updateTool);
  const remove = useMutation(removeTool);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  function begin() {
    setBusy(true);
    setStatus(null);
    setFormError(null);
    setListError(null);
  }

  const actions: MyListingsActions = {
    create: async (values) => {
      begin();
      try {
        await create(values);
        setStatus(`Added "${values.name.trim()}".`);
        return true;
      } catch (error) {
        setFormError(describeToolError(errorCodeOf(error)));
        return false;
      } finally {
        setBusy(false);
      }
    },
    startEdit: (id) => {
      setConfirmRemoveId(null);
      setFormError(null);
      setEditingId(id);
    },
    cancelEdit: () => {
      setFormError(null);
      setEditingId(null);
    },
    save: async (id, values) => {
      begin();
      try {
        await update({ toolId: id, ...values });
        setStatus(`Saved changes to "${values.name.trim()}".`);
        setEditingId(null);
        return true;
      } catch (error) {
        setFormError(describeToolError(errorCodeOf(error)));
        return false;
      } finally {
        setBusy(false);
      }
    },
    askRemove: (id) => {
      setEditingId(null);
      setListError(null);
      setConfirmRemoveId(id);
    },
    cancelRemove: () => setConfirmRemoveId(null),
    confirmRemove: async (id) => {
      begin();
      try {
        await remove({ toolId: id });
        setStatus("Listing removed. Past requests are kept.");
      } catch (error) {
        setListError(describeToolError(errorCodeOf(error)));
      } finally {
        setConfirmRemoveId(null);
        setBusy(false);
      }
    },
  };

  let state: MyListingsState;
  if (gate === "signed-out") state = { kind: "signed-out" };
  else if (gate === "failed") state = { kind: "error" };
  else if (gate === "loading" || listings === undefined) state = { kind: "loading" };
  else state = { kind: "ready", listings };

  return (
    <MyListingsView
      state={state}
      actions={actions}
      editingId={editingId}
      confirmRemoveId={confirmRemoveId}
      busy={busy}
      status={status}
      formError={formError}
      listError={listError}
    />
  );
}
