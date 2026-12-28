import Link from "next/link";

import { ReturnLoanButton } from "@/features/loans/return-loan-button";

import { RequestSummary } from "./request-summary";

export type MyRequestRow = {
  id: string;
  toolName: string;
  category: string;
  startDate: string;
  endDate: string;
  status: string;
  overdue: boolean;
};

export type MyRequestsState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "signed-out" }
  | { kind: "error" }
  | { kind: "ready"; requests: readonly MyRequestRow[] };

export type MyRequestsActions = {
  markReturned: (id: string) => Promise<void>;
};

export type MyRequestsViewProps = {
  state: MyRequestsState;
  actions: MyRequestsActions;
  /** The request being changed, or null. All buttons wait while one is sent. */
  busyId: string | null;
  /** Result of the last action, announced politely. */
  status: string | null;
  /** The server's answer to the last action when it refused, or null. */
  error: string | null;
};

/*
 * Presentation only. The borrower sees their own requests: tool, dates and
 * status. "Mark returned" is offered for an approved loan; the server checks
 * that the caller is the borrower or the owner and that the loan is approved,
 * and a refusal is shown as the server's answer.
 */
export function MyRequestsView(props: MyRequestsViewProps) {
  const { state, status } = props;
  return (
    <section aria-labelledby="my-requests-heading" aria-busy={state.kind === "loading"}>
      <h1 id="my-requests-heading">My requests</h1>
      <p>Dates are UTC calendar dates and include both the first and the last day.</p>
      <p role="status">{status ?? ""}</p>
      <Body {...props} />
    </section>
  );
}

function Body(props: MyRequestsViewProps) {
  const { state } = props;
  switch (state.kind) {
    case "loading":
      return <p role="status">Loading your requests…</p>;
    case "unavailable":
      return <p role="status">Your requests can&apos;t be shown right now.</p>;
    case "signed-out":
      return (
        <p role="alert">
          Your session has ended. Please <Link href="/sign-in">sign in</Link> again to see your
          requests.
        </p>
      );
    case "error":
      return <p role="alert">Could not load your requests. Please try again later.</p>;
    case "ready":
      return <Ready {...props} requests={state.requests} />;
  }
}

function Ready({ requests, actions, busyId, error }: MyRequestsViewProps & { requests: readonly MyRequestRow[] }) {
  const errorNote = error === null ? null : <p role="alert">{error}</p>;
  if (requests.length === 0) {
    return (
      <>
        {errorNote}
        <p role="status">
          You have not asked to borrow anything yet. Find a tool on <Link href="/tools">Browse tools</Link>.
        </p>
      </>
    );
  }
  const count = requests.length;
  return (
    <>
      {errorNote}
      {/* Plain text, not a status region: a live refresh must not announce it again. */}
      <p>{`${count} ${count === 1 ? "request" : "requests"} shown.`}</p>
      <ul className="card-list" aria-label="My requests">
        {requests.map((request) => (
          <li key={request.id} className="request-card">
            <RequestSummary
              toolName={request.toolName}
              category={request.category}
              startDate={request.startDate}
              endDate={request.endDate}
              status={request.status}
              overdue={request.overdue}
            />
            {request.status === "approved" ? (
              <div className="card-actions">
                <ReturnLoanButton
                  toolName={request.toolName}
                  startDate={request.startDate}
                  endDate={request.endDate}
                  busy={busyId !== null}
                  onReturn={() => void actions.markReturned(request.id)}
                />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}
