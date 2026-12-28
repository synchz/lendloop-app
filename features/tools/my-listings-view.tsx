import Link from "next/link";

import { ListingForm, EMPTY_LISTING, type ListingValues } from "./listing-form";
import { labelFor } from "./messages";

export type MyListingRow = {
  id: string;
  name: string;
  category: string;
  condition: string;
  description: string;
  available: boolean;
  /** True while a pending or approved request exists. Shown, never enforced here. */
  locked: boolean;
};

export type MyListingsState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "signed-out" }
  | { kind: "error" }
  | { kind: "ready"; listings: readonly MyListingRow[] };

export type MyListingsActions = {
  create: (values: ListingValues) => Promise<boolean>;
  startEdit: (id: string) => void;
  cancelEdit: () => void;
  save: (id: string, values: ListingValues) => Promise<boolean>;
  askRemove: (id: string) => void;
  cancelRemove: () => void;
  confirmRemove: (id: string) => Promise<void>;
};

export type MyListingsViewProps = {
  state: MyListingsState;
  actions: MyListingsActions;
  editingId: string | null;
  confirmRemoveId: string | null;
  /** True while a change is being sent. */
  busy: boolean;
  /** Result of the last action, announced politely. */
  status: string | null;
  /** The server's answer to the create or edit form, or null. */
  formError: string | null;
  /** The server's answer to a removal, or null. */
  listError: string | null;
};

/*
 * Presentation only. The buttons reflect what the server will accept, but the
 * server checks ownership and state on every call; hiding or disabling a
 * button is not authorization. Each failure shows the server's answer.
 */
export function MyListingsView(props: MyListingsViewProps) {
  const { state, status } = props;
  return (
    <section aria-labelledby="my-listings-heading" aria-busy={state.kind === "loading"}>
      <h1 id="my-listings-heading">My listings</h1>
      <p role="status">{status ?? ""}</p>
      <Body {...props} />
    </section>
  );
}

function Body(props: MyListingsViewProps) {
  const { state } = props;
  switch (state.kind) {
    case "loading":
      return <p role="status">Loading your listings…</p>;
    case "unavailable":
      return <p role="status">Your listings can&apos;t be shown right now.</p>;
    case "signed-out":
      return (
        <p role="alert">
          Your session has ended. Please <Link href="/sign-in">sign in</Link> again to manage your
          listings.
        </p>
      );
    case "error":
      return <p role="alert">Could not load your listings. Please try again later.</p>;
    case "ready":
      return <Ready {...props} listings={state.listings} />;
  }
}

function Ready(props: MyListingsViewProps & { listings: readonly MyListingRow[] }) {
  const { listings, actions, editingId, busy, formError, listError } = props;
  return (
    <>
      <h2 id="add-tool-heading">Add a tool</h2>
      <ListingForm
        idPrefix="new-listing"
        mode="create"
        initial={EMPTY_LISTING}
        busy={busy}
        error={editingId === null ? formError : null}
        onSubmit={actions.create}
      />
      <h2 id="your-listings-heading">Your listings</h2>
      {listError === null ? null : <p role="alert">{listError}</p>}
      {listings.length === 0 ? (
        <p role="status">You have no listings yet. Add a tool above to share it.</p>
      ) : (
        <ul aria-labelledby="your-listings-heading">
          {listings.map((listing) => (
            <li key={listing.id}>
              {editingId === listing.id ? (
                <ListingForm
                  idPrefix={`edit-${listing.id}`}
                  mode="edit"
                  initial={{
                    name: listing.name,
                    category: listing.category,
                    condition: listing.condition,
                    description: listing.description,
                  }}
                  busy={busy}
                  error={formError}
                  onSubmit={(values) => actions.save(listing.id, values)}
                  onCancel={actions.cancelEdit}
                />
              ) : (
                <Row {...props} listing={listing} />
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Row({ listing, actions, confirmRemoveId, busy }: MyListingsViewProps & { listing: MyListingRow }) {
  const lockNoteId = `locked-${listing.id}`;
  const blocked = listing.locked || busy;
  return (
    <>
      <strong>{listing.name}</strong>
      <br />
      <span>{`Category: ${labelFor(listing.category)}`}</span>
      {" · "}
      <span>{`Condition: ${labelFor(listing.condition)}`}</span>
      {" · "}
      <span>{listing.available ? "Available today" : "Not available today"}</span>
      {listing.description === "" ? null : (
        <p style={{ whiteSpace: "pre-line" }}>{listing.description}</p>
      )}
      {listing.locked ? (
        <p id={lockNoteId}>
          This listing has pending or approved requests, so it can&apos;t be edited or removed
          yet.
        </p>
      ) : null}
      {confirmRemoveId === listing.id ? (
        <div role="group" aria-label={`Confirm removal of ${listing.name}`}>
          <p>
            Remove &ldquo;{listing.name}&rdquo;? It will no longer be listed. Past requests are
            kept.
          </p>
          <button type="button" onClick={() => void actions.confirmRemove(listing.id)} disabled={busy}>
            Confirm remove
          </button>{" "}
          <button type="button" onClick={actions.cancelRemove} disabled={busy}>
            Cancel
          </button>
        </div>
      ) : (
        <p>
          <button
            type="button"
            aria-label={`Edit ${listing.name}`}
            aria-describedby={listing.locked ? lockNoteId : undefined}
            disabled={blocked}
            onClick={() => actions.startEdit(listing.id)}
          >
            Edit
          </button>{" "}
          <button
            type="button"
            aria-label={`Remove ${listing.name}`}
            aria-describedby={listing.locked ? lockNoteId : undefined}
            disabled={blocked}
            onClick={() => actions.askRemove(listing.id)}
          >
            Remove
          </button>
        </p>
      )}
    </>
  );
}
