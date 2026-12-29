import Link from "next/link";

import { RetryButton } from "@/components/retry-button";
import { ReturnAction } from "@/features/loans/return-action";

import { RequestCard } from "./request-card";
import { RequestSummary } from "./request-summary";
import type { PendingConfirm } from "./use-action-runner";

export type MyRequestRow = {
  id: string;
  toolName: string;
  category: string;
  startDate: string;
  endDate: string;
  status: string;
  overdue: boolean;
  /** Overdue loans only: when the latest reminder was recorded as sent (epoch ms), else null. */
  lastReminderAt?: number | null;
};

export type MyRequestsState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "signed-out" }
  | { kind: "error" }
  | { kind: "ready"; requests: readonly MyRequestRow[] };

export type MyRequestsActions = {
  /** Sends the return; called from the confirmation step. */
  markReturned: (id: string) => Promise<void>;
  /** Opens the confirmation step for a return. */
  askConfirm: (id: string, action: "return") => void;
  cancelConfirm: () => void;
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
  /** The return waiting for the borrower to confirm it, or null. */
  confirm?: PendingConfirm | null;
  /** The clock for "Reminder recorded … ago" (epoch ms). Without it only the UTC time is shown. */
  now?: number;
};

/*
 * Presentation only. The borrower sees their own requests: tool, dates and
 * status. "Mark returned" is offered for an approved loan; the server checks
 * that the caller is the borrower or the owner and that the loan is approved,
 * and a refusal is shown as the server's answer. Marking a loan returned is
 * final, so it first asks for confirmation in place of the button.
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
      return (
        <>
          <p role="alert">Could not load your requests. Please try again later.</p>
          <RetryButton />
        </>
      );
    case "ready":
      return <Ready {...props} requests={state.requests} />;
  }
}

function Ready({
  requests,
  actions,
  busyId,
  error,
  confirm = null,
  now,
}: MyRequestsViewProps & { requests: readonly MyRequestRow[] }) {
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
          <RequestCard key={request.id}>
            {(cardId) => (
              <>
                <RequestSummary
                  toolName={request.toolName}
                  category={request.category}
                  startDate={request.startDate}
                  endDate={request.endDate}
                  status={request.status}
                  overdue={request.overdue}
                  lastReminderAt={request.lastReminderAt}
                  now={now}
                />
                {request.status === "approved" ? (
                  <ReturnAction
                    toolName={request.toolName}
                    startDate={request.startDate}
                    endDate={request.endDate}
                    busy={busyId !== null}
                    confirming={confirm?.id === request.id && confirm.action === "return"}
                    onAsk={() => actions.askConfirm(request.id, "return")}
                    onConfirm={() => void actions.markReturned(request.id)}
                    onCancel={actions.cancelConfirm}
                    cardId={cardId}
                  />
                ) : null}
              </>
            )}
          </RequestCard>
        ))}
      </ul>
    </>
  );
}
