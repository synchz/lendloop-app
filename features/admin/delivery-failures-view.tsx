import { RetryButton } from "@/components/retry-button";

import type { AdminList } from "./admin-view";
import { LIMITED_NOTE, shownCount } from "./admin-view";
import { failureClassLabel, utcSecond } from "./messages";

/** An outbox event whose delivery Convex gave up on, as admin:listDeliveryFailures returns it. */
export type ExhaustedEventRow = {
  id: string;
  eventId: string;
  eventType: string;
  attemptCount: number;
  failureCode: string | null;
  failureClass: string;
  createdAt: number;
  exhaustedAt: number;
  correlationIds: readonly string[];
};

/** A failure report sent by the n8n error workflow, as admin:listDeliveryFailures returns it. */
export type WorkflowFailureRow = {
  id: string;
  eventId: string;
  eventType: string | null;
  eventStatus: string | null;
  failureClass: string;
  errorCode: string;
  workflowId: string | null;
  executionId: string | null;
  correlationId: string | null;
  receivedAt: number;
};

export type DeliveryFailures = {
  exhausted: AdminList<ExhaustedEventRow>;
  workflowFailures: AdminList<WorkflowFailureRow>;
};

export type DeliveryFailuresState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; failures: DeliveryFailures };

/*
 * Presentation only: the "Delivery failures" section of the admin page. It shows
 * what admin:listDeliveryFailures returns, which Convex gives to admins only:
 * the notification events Convex stopped retrying (exhausted) and the failure
 * reports of failed n8n runs. Rows are read by field name, so nothing else
 * (payload, recipient, lease) can be rendered; the query does not return it
 * anyway. Times are UTC. Nothing here changes anything: recovering an exhausted
 * event is a manual step in the Convex dashboard.
 */
export function DeliveryFailuresView({ state }: { state: DeliveryFailuresState }) {
  return (
    <section
      className="admin-section"
      aria-labelledby="admin-failures-heading"
      aria-busy={state.kind === "loading"}
    >
      <h2 id="admin-failures-heading">Delivery failures</h2>
      <Body state={state} />
    </section>
  );
}

function Body({ state }: { state: DeliveryFailuresState }) {
  switch (state.kind) {
    case "loading":
      return <p role="status">Loading delivery failures…</p>;
    case "error":
      return (
        <>
          <p role="alert">Could not load the delivery failures. Please try again later.</p>
          <RetryButton />
        </>
      );
    case "ready": {
      const { exhausted, workflowFailures } = state.failures;
      if (exhausted.rows.length === 0 && workflowFailures.rows.length === 0) {
        return <p role="status">No delivery failures.</p>;
      }
      return (
        <>
          <p>
            Notification events that were not delivered, and failed n8n runs. Times are UTC. An exhausted event is
            not sent again by itself; recovery is a manual step in the Convex dashboard.
          </p>
          <Exhausted list={exhausted} />
          <Reports list={workflowFailures} />
        </>
      );
    }
  }
}

function Field({ label, value }: { label: string; value: string }) {
  return <span>{`${label}: ${value}`}</span>;
}

function Exhausted({ list }: { list: AdminList<ExhaustedEventRow> }) {
  const count = list.rows.length;
  return (
    <>
      <h3 id="admin-exhausted-heading">Exhausted events</h3>
      {list.truncated ? <p>{LIMITED_NOTE}</p> : null}
      {count === 0 ? (
        <p>No exhausted events.</p>
      ) : (
        <>
          {/* Plain text, not a status region: a live refresh must not announce it again. */}
          <p>{shownCount(count, "exhausted event", "exhausted events")}</p>
          <ul className="card-list" aria-labelledby="admin-exhausted-heading">
            {list.rows.map((row) => (
              <li key={row.id} className="request-card">
                <strong className="card-heading">{row.eventType}</strong>
                <div className="card-meta">
                  <Field label="Attempts" value={String(row.attemptCount)} />
                  <Field label="Failure" value={`${row.failureCode ?? "no code"} (${failureClassLabel(row.failureClass)})`} />
                </div>
                <div className="card-meta">
                  <Field label="Created" value={utcSecond(row.createdAt)} />
                  <Field label="Exhausted" value={utcSecond(row.exhaustedAt)} />
                </div>
                <div className="card-meta">
                  <Field label="Event id" value={row.eventId} />
                  <Field
                    label="Correlation ids"
                    value={row.correlationIds.length === 0 ? "none" : row.correlationIds.join(", ")}
                  />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function Reports({ list }: { list: AdminList<WorkflowFailureRow> }) {
  const count = list.rows.length;
  return (
    <>
      <h3 id="admin-reports-heading">Workflow failure reports</h3>
      {list.truncated ? <p>{LIMITED_NOTE}</p> : null}
      {count === 0 ? (
        <p>No workflow failure reports.</p>
      ) : (
        <>
          {/* Plain text, not a status region: a live refresh must not announce it again. */}
          <p>{shownCount(count, "failure report", "failure reports")}</p>
          <ul className="card-list" aria-labelledby="admin-reports-heading">
            {list.rows.map((row) => (
              <li key={row.id} className="request-card">
                <strong className="card-heading">{row.eventType ?? "Unknown event"}</strong>
                <div className="card-meta">
                  <Field label="Failure" value={`${row.errorCode} (${failureClassLabel(row.failureClass)})`} />
                  <Field label="Event status" value={row.eventStatus ?? "not in the outbox"} />
                  <Field label="Received" value={utcSecond(row.receivedAt)} />
                </div>
                <div className="card-meta">
                  <Field label="Event id" value={row.eventId} />
                  <Field label="Workflow" value={row.workflowId ?? "none"} />
                  <Field label="Execution" value={row.executionId ?? "none"} />
                  <Field label="Correlation id" value={row.correlationId ?? "none"} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
