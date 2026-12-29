import Link from "next/link";
import type { ReactNode } from "react";

import { RetryButton } from "@/components/retry-button";
import { statusBadgeClass, statusLabel } from "@/features/requests/messages";
import { labelFor } from "@/features/tools/messages";

export type AdminListingRow = {
  id: string;
  name: string;
  category: string;
  /** Used only to name the lender in an action. Never shown. */
  lenderId: string;
  /** A short label such as "Neighbour 0A1B2C3". Never contact data. */
  lenderRef: string;
  lenderTrusted: boolean;
};

export type AdminLoanRow = {
  id: string;
  toolName: string;
  category: string;
  startDate: string;
  endDate: string;
  status: string;
  lenderRef: string;
  borrowerRef: string;
};

export type AdminLenderRow = {
  id: string;
  ref: string;
  trustedLender: boolean;
};

export type AdminList<T> = { rows: readonly T[]; truncated: boolean };

export type AdminState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "signed-out" }
  | { kind: "error" }
  | { kind: "not-authorized" }
  // On the admin list, but the person's profile row does not exist yet. The server
  // still refuses every admin call until it does, so this only explains what to do.
  | { kind: "setup-required" }
  | {
      kind: "ready";
      listings: AdminList<AdminListingRow>;
      loans: AdminList<AdminLoanRow>;
      lenders: AdminList<AdminLenderRow>;
    };

export type AdminActions = {
  askRemove: (id: string) => void;
  cancelRemove: () => void;
  confirmRemove: (id: string) => Promise<void>;
  /** Marks (true) or clears (false) the trusted-lender badge for one user. */
  setTrusted: (id: string, next: boolean) => Promise<void>;
};

export type AdminViewProps = {
  state: AdminState;
  actions: AdminActions;
  /** The listing waiting for the admin to confirm its removal, or null. */
  confirmRemoveId: string | null;
  /** The listing or lender being changed, or null. All buttons wait while one is sent. */
  busyId: string | null;
  /** Result of the last action, announced politely. */
  status: string | null;
  /** The server's answer to the last action when it refused, or null. */
  error: string | null;
  /** The Delivery failures section, shown after the other lists when the page is ready. */
  deliveryFailures?: ReactNode;
};

/** How many rows each admin list holds at most. It mirrors ADMIN_LIST_LIMIT on the server. */
export const ADMIN_LIST_SHOWN = 200;

/** "1 listing shown." or "3 listings shown.": a count with the singular or plural noun. */
export function shownCount(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many} shown.`;
}

// Shown when the server says a list was cut short. There is no paging yet, so say so.
export const LIMITED_NOTE = `Only the most recent entries are shown. This list stops at ${ADMIN_LIST_SHOWN} entries, and older ones are not shown here.`;

/*
 * Presentation only. It lists the data the admin queries return and offers the
 * three admin actions. Hiding this page from other people is a convenience:
 * Convex checks the admin role on every query and mutation, and a refusal is
 * shown as the server's answer. Rows are read by field name, so extra
 * properties (ids, contact data) are never rendered. The trusted-lender badge is
 * text and only appears here, in an authenticated admin view; it grants no rights.
 */
export function AdminView(props: AdminViewProps) {
  const { state, status } = props;
  return (
    <section aria-labelledby="admin-heading" aria-busy={state.kind === "loading"}>
      <h1 id="admin-heading">Admin</h1>
      <p role="status">{status ?? ""}</p>
      <Body {...props} />
    </section>
  );
}

function Body(props: AdminViewProps) {
  const { state } = props;
  switch (state.kind) {
    case "loading":
      return <p role="status">Loading the admin tools…</p>;
    case "unavailable":
      return <p role="status">The admin tools can&apos;t be shown right now.</p>;
    case "signed-out":
      return (
        <p role="alert">
          Your session has ended. Please <Link href="/sign-in">sign in</Link> again to use the admin
          tools.
        </p>
      );
    case "error":
      return (
        <>
          <p role="alert">Could not load the admin tools. Please try again later.</p>
          <RetryButton />
        </>
      );
    case "not-authorized":
      return <p role="alert">You are not allowed to use the admin tools.</p>;
    case "setup-required":
      return (
        <p role="alert">
          Your account is on the admin list, but your LendLoop profile has not been set up yet. Open{" "}
          <Link href="/tools">Browse tools</Link> once to set it up, then reload this page.
        </p>
      );
    case "ready":
      return <Ready {...props} state={state} />;
  }
}

function Ready(props: AdminViewProps & { state: Extract<AdminState, { kind: "ready" }> }) {
  const { state, error } = props;
  return (
    <>
      {error === null ? null : <p role="alert">{error}</p>}
      <p>
        Admins can remove any listing, see all loans and mark a lender trusted, and see notifications that
        could not be delivered. Removing a listing keeps its requests and loans. The badge gives no extra
        rights. Dates are UTC calendar dates and include both the first and the last day.
      </p>
      <Listings {...props} listings={state.listings} />
      <Loans loans={state.loans} />
      <Lenders {...props} lenders={state.lenders} />
      {props.deliveryFailures}
    </>
  );
}

function Listings({
  listings,
  actions,
  confirmRemoveId,
  busyId,
}: AdminViewProps & { listings: AdminList<AdminListingRow> }) {
  const busy = busyId !== null;
  return (
    <section className="admin-section" aria-labelledby="admin-listings-heading">
      <h2 id="admin-listings-heading">Listings</h2>
      {listings.truncated ? <p>{LIMITED_NOTE}</p> : null}
      {/* Plain text, not a status region: a live refresh must not announce it again. */}
      {listings.rows.length === 0 ? null : <p>{shownCount(listings.rows.length, "listing", "listings")}</p>}
      {listings.rows.length === 0 ? (
        <p role="status">There are no active listings.</p>
      ) : (
        <ul aria-labelledby="admin-listings-heading">
          {listings.rows.map((listing) => (
            <li key={listing.id} className="listing-card">
              <strong className="card-heading">{listing.name}</strong>
              <div className="card-meta">
                <span className="badge badge-category">{`Category: ${labelFor(listing.category)}`}</span>
                <span>{`Lender: ${listing.lenderRef}`}</span>
                {listing.lenderTrusted ? (
                  <span className="badge badge-trusted">Trusted lender</span>
                ) : null}
              </div>
              {confirmRemoveId === listing.id ? (
                <div className="confirm-group" role="group" aria-label={`Confirm removal of ${listing.name}`}>
                  <p>
                    Remove &ldquo;{listing.name}&rdquo;? It will no longer be listed. Requests and loans on it are
                    kept.
                  </p>
                  <div className="form-actions">
                    <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void actions.confirmRemove(listing.id)}>
                      Confirm remove
                    </button>
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={actions.cancelRemove}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="card-actions">
                  <button
                    type="button"
                    className="btn btn-danger"
                    aria-label={`Remove listing ${listing.name} by ${listing.lenderRef}`}
                    disabled={busy}
                    onClick={() => actions.askRemove(listing.id)}
                  >
                    Remove
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Loans({ loans }: { loans: AdminList<AdminLoanRow> }) {
  const count = loans.rows.length;
  return (
    <section className="admin-section" aria-labelledby="admin-loans-heading">
      <h2 id="admin-loans-heading">All loans</h2>
      {loans.truncated ? <p>{LIMITED_NOTE}</p> : null}
      {count === 0 ? (
        <p role="status">There are no loans yet.</p>
      ) : (
        <>
          {/* Plain text, not a status region: a live refresh must not announce it again. */}
          <p>{shownCount(count, "loan", "loans")}</p>
          <ul aria-labelledby="admin-loans-heading">
            {loans.rows.map((loan) => (
              <li key={loan.id} className="request-card">
                <strong className="card-heading">{loan.toolName}</strong>
                <div className="card-meta">
                  <span className="badge badge-category">{`Category: ${labelFor(loan.category)}`}</span>
                  <span>{`Dates: ${loan.startDate} to ${loan.endDate}`}</span>
                  <span className={statusBadgeClass(loan.status)}>{`Status: ${statusLabel(loan.status)}`}</span>
                </div>
                <div className="card-meta">
                  <span>{`Lender: ${loan.lenderRef}`}</span>
                  <span>{`Borrower: ${loan.borrowerRef}`}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Lenders({
  lenders,
  actions,
  busyId,
}: AdminViewProps & { lenders: AdminList<AdminLenderRow> }) {
  const busy = busyId !== null;
  return (
    <section className="admin-section" aria-labelledby="admin-lenders-heading">
      <h2 id="admin-lenders-heading">Trusted lenders</h2>
      {lenders.truncated ? <p>{LIMITED_NOTE}</p> : null}
      {/* Plain text, not a status region: a live refresh must not announce it again. */}
      {lenders.rows.length === 0 ? null : <p>{shownCount(lenders.rows.length, "lender", "lenders")}</p>}
      {lenders.rows.length === 0 ? (
        <p role="status">There are no lenders yet.</p>
      ) : (
        <ul aria-labelledby="admin-lenders-heading">
          {lenders.rows.map((lender) => (
            <li key={lender.id} className="listing-card">
              <strong className="card-heading">{lender.ref}</strong>
              <div className="card-meta">
                {lender.trustedLender ? (
                  <span className="badge badge-trusted">Trusted lender</span>
                ) : (
                  <span>Not a trusted lender</span>
                )}
              </div>
              <div className="card-actions">
                {lender.trustedLender ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    aria-label={`Remove mark for trusted lender ${lender.ref}`}
                    disabled={busy}
                    onClick={() => void actions.setTrusted(lender.id, false)}
                  >
                    Remove mark
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    aria-label={`Mark trusted for ${lender.ref}`}
                    disabled={busy}
                    onClick={() => void actions.setTrusted(lender.id, true)}
                  >
                    Mark trusted
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
