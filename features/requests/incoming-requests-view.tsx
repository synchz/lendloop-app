import Link from "next/link";

import { ReturnLoanButton } from "@/features/loans/return-loan-button";

import { RequestSummary } from "./request-summary";

export type IncomingRequestRow = {
  id: string;
  toolName: string;
  category: string;
  startDate: string;
  endDate: string;
  status: string;
  overdue: boolean;
  /** A short label such as "Neighbour 0A1B2C3". Never contact data or an id. */
  borrowerRef: string;
};

export type IncomingRequestsState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "signed-out" }
  | { kind: "error" }
  | { kind: "ready"; requests: readonly IncomingRequestRow[] };

export type IncomingRequestsActions = {
  approve: (id: string) => Promise<void>;
  decline: (id: string) => Promise<void>;
  markReturned: (id: string) => Promise<void>;
};

export type IncomingRequestsViewProps = {
  state: IncomingRequestsState;
  actions: IncomingRequestsActions;
  /** The request being changed, or null. All buttons wait while one is sent. */
  busyId: string | null;
  /** Result of the last action, announced politely. */
  status: string | null;
  /** The server's answer to the last action when it refused, or null. */
  error: string | null;
};

/*
 * Presentation only. The owner sees requests on their own tools: tool, dates,
 * status and a borrower label, no contact data. Approve and Decline are offered
 * only for a pending request, and Mark returned only for an approved loan. This
 * mirrors what the server will accept; it is not authorization. Convex checks
 * ownership and the transition on every call, rechecks overlap when approving,
 * and a refusal is shown as the server's answer.
 */
export function IncomingRequestsView(props: IncomingRequestsViewProps) {
  const { state, status } = props;
  return (
    <section aria-labelledby="incoming-requests-heading" aria-busy={state.kind === "loading"}>
      <h1 id="incoming-requests-heading">Incoming requests</h1>
      <p>Dates are UTC calendar dates and include both the first and the last day.</p>
      <p role="status">{status ?? ""}</p>
      <Body {...props} />
    </section>
  );
}

function Body(props: IncomingRequestsViewProps) {
  const { state } = props;
  switch (state.kind) {
    case "loading":
      return <p role="status">Loading incoming requests…</p>;
    case "unavailable":
      return <p role="status">Incoming requests can&apos;t be shown right now.</p>;
    case "signed-out":
      return (
        <p role="alert">
          Your session has ended. Please <Link href="/sign-in">sign in</Link> again to see incoming
          requests.
        </p>
      );
    case "error":
      return <p role="alert">Could not load incoming requests. Please try again later.</p>;
    case "ready":
      return <Ready {...props} requests={state.requests} />;
  }
}

function Ready({
  requests,
  actions,
  busyId,
  error,
}: IncomingRequestsViewProps & { requests: readonly IncomingRequestRow[] }) {
  const errorNote = error === null ? null : <p role="alert">{error}</p>;
  if (requests.length === 0) {
    return (
      <>
        {errorNote}
        <p role="status">No one has asked to borrow your tools yet.</p>
      </>
    );
  }
  const count = requests.length;
  const busy = busyId !== null;
  return (
    <>
      {errorNote}
      {/* Plain text, not a status region: a live refresh must not announce it again. */}
      <p>{`${count} ${count === 1 ? "request" : "requests"} shown.`}</p>
      <ul className="card-list" aria-label="Incoming requests">
        {requests.map((request) => {
          const label = `${request.toolName} from ${request.startDate} to ${request.endDate}`;
          return (
            <li key={request.id} className="request-card">
              <RequestSummary
                toolName={request.toolName}
                category={request.category}
                startDate={request.startDate}
                endDate={request.endDate}
                status={request.status}
                overdue={request.overdue}
                borrowerRef={request.borrowerRef}
              />
              {request.status === "pending" ? (
                <div className="card-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    aria-label={`Approve request for ${label}`}
                    disabled={busy}
                    onClick={() => void actions.approve(request.id)}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    aria-label={`Decline request for ${label}`}
                    disabled={busy}
                    onClick={() => void actions.decline(request.id)}
                  >
                    Decline
                  </button>
                </div>
              ) : null}
              {request.status === "approved" ? (
                <div className="card-actions">
                  <ReturnLoanButton
                    toolName={request.toolName}
                    startDate={request.startDate}
                    endDate={request.endDate}
                    busy={busy}
                    onReturn={() => void actions.markReturned(request.id)}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
