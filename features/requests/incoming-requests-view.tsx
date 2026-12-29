import Link from "next/link";
import { useId } from "react";

import { ConfirmGroup } from "@/components/confirm-group";
import { RetryButton } from "@/components/retry-button";
import { ReturnAction } from "@/features/loans/return-action";

import { RequestCard } from "./request-card";
import { RequestSummary } from "./request-summary";
import type { PendingConfirm } from "./use-action-runner";

export type IncomingRequestRow = {
  id: string;
  toolName: string;
  category: string;
  startDate: string;
  endDate: string;
  status: string;
  overdue: boolean;
  /** Overdue loans only: when the latest reminder was recorded as sent (epoch ms), else null. */
  lastReminderAt?: number | null;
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
  /** Sends the decline; called from the confirmation step. */
  decline: (id: string) => Promise<void>;
  /** Sends the return; called from the confirmation step. */
  markReturned: (id: string) => Promise<void>;
  /** Opens the confirmation step for a decline or a return. */
  askConfirm: (id: string, action: PendingConfirm["action"]) => void;
  cancelConfirm: () => void;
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
  /** The decline or return waiting for the owner to confirm it, or null. */
  confirm?: PendingConfirm | null;
  /** The clock for "Reminder recorded … ago" (epoch ms). Without it only the UTC time is shown. */
  now?: number;
};

/*
 * Presentation only. The owner sees requests on their own tools: tool, dates,
 * status and a borrower label, no contact data. Approve and Decline are offered
 * only for a pending request, and Mark returned only for an approved loan. This
 * mirrors what the server will accept; it is not authorization. Convex checks
 * ownership and the transition on every call, rechecks overlap when approving,
 * and a refusal is shown as the server's answer. Decline and Mark returned are
 * final, so each first asks for confirmation in place of its buttons.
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
      return (
        <>
          <p role="alert">Could not load incoming requests. Please try again later.</p>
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
}: IncomingRequestsViewProps & { requests: readonly IncomingRequestRow[] }) {
  const errorNote = error === null ? null : <p role="alert">{error}</p>;
  if (requests.length === 0) {
    return (
      <>
        {errorNote}
        <p role="status">
          No one has asked to borrow your tools yet. Requests appear here once a neighbour asks for a tool you
          list on <Link href="/my-listings">My listings</Link>.
        </p>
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
                    borrowerRef={request.borrowerRef}
                  />
                  {request.status === "pending" ? (
                    <DecisionActions
                      request={request}
                      label={label}
                      busy={busy}
                      confirming={confirm?.id === request.id && confirm.action === "decline"}
                      actions={actions}
                      cardId={cardId}
                    />
                  ) : null}
                  {request.status === "approved" ? (
                    <ReturnAction
                      toolName={request.toolName}
                      startDate={request.startDate}
                      endDate={request.endDate}
                      busy={busy}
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
          );
        })}
      </ul>
    </>
  );
}

/*
 * Approve and Decline for one pending request. Declining is final, so Decline
 * first opens a confirmation in place of both buttons. The Decline button's
 * element id comes from useId, so no request id reaches the page.
 */
function DecisionActions({
  request,
  label,
  busy,
  confirming,
  actions,
  cardId,
}: {
  request: IncomingRequestRow;
  label: string;
  busy: boolean;
  confirming: boolean;
  actions: IncomingRequestsActions;
  /** Id of the request card, for focus once the request is declined. */
  cardId: string;
}) {
  const declineId = useId();
  if (confirming) {
    return (
      <ConfirmGroup
        label={`Confirm decline of request for ${label}`}
        confirmText="Confirm decline"
        confirmClassName="btn btn-danger"
        busy={busy}
        onConfirm={() => void actions.decline(request.id)}
        onCancel={actions.cancelConfirm}
        returnFocusId={declineId}
        fallbackFocusId={cardId}
      >
        Decline the request for &ldquo;{request.toolName}&rdquo; from {request.startDate} to {request.endDate}? This
        is final: a declined request can&apos;t be approved later.
      </ConfirmGroup>
    );
  }
  return (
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
        id={declineId}
        className="btn btn-secondary"
        aria-label={`Decline request for ${label}`}
        disabled={busy}
        onClick={() => actions.askConfirm(request.id, "decline")}
      >
        Decline
      </button>
    </div>
  );
}
