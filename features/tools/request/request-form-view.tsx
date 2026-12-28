"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { labelFor } from "@/features/tools/messages";

/** The only fields the form sends besides the tool. The server derives everything else. */
export type RequestFormValues = {
  startDate: string;
  endDate: string;
};

export type RequestFormState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "signed-out" }
  | { kind: "error" }
  | { kind: "not-requestable" }
  | { kind: "ready"; tool: { name: string; category: string } };

export type RequestFormViewProps = {
  state: RequestFormState;
  /** True while the request is being sent. */
  busy: boolean;
  /** The server's answer when it refused the request, or null. */
  error: string | null;
  /** True once the server accepted a request, announced politely. */
  sent: boolean;
  /** Resolves to true when the server accepted the request. */
  onSubmit: (values: RequestFormValues) => Promise<boolean>;
};

const EMPTY: RequestFormValues = { startDate: "", endDate: "" };

/*
 * Presentation only. The hints repeat the agreed limits for help; the server is
 * the only authority on dates, on whether the tool can be requested and on
 * whether the caller owns it, and its answer is shown linked to the inputs.
 */
export function RequestFormView(props: RequestFormViewProps) {
  const { state } = props;
  return (
    <section aria-labelledby="request-heading" aria-busy={state.kind === "loading"}>
      <h1 id="request-heading">Request to borrow</h1>
      <Body {...props} />
    </section>
  );
}

function Body(props: RequestFormViewProps) {
  const { state } = props;
  switch (state.kind) {
    case "loading":
      return <p role="status">Loading tool details…</p>;
    case "unavailable":
      return <p role="status">The request form can&apos;t be shown right now.</p>;
    case "signed-out":
      return (
        <p role="alert">
          Your session has ended. Please <Link href="/sign-in">sign in</Link> again to send a request.
        </p>
      );
    case "error":
      return <p role="alert">Could not load the tool. Please try again later.</p>;
    case "not-requestable":
      return (
        <p role="alert">
          This tool can&apos;t be requested. It may have been removed, or it may be your own listing.{" "}
          <Link href="/tools">Back to Browse tools</Link>
        </p>
      );
    case "ready":
      return <Ready {...props} tool={state.tool} />;
  }
}

function Ready({
  tool,
  busy,
  error,
  sent,
  onSubmit,
}: RequestFormViewProps & { tool: { name: string; category: string } }) {
  const [values, setValues] = useState<RequestFormValues>(EMPTY);
  const describedBy = error === null ? "request-help" : "request-help request-error";

  function set(field: keyof RequestFormValues, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const accepted = await onSubmit(values);
    if (accepted) setValues(EMPTY);
  }

  return (
    <>
      <div className="tool-preview">
        <strong>{tool.name}</strong>
        <span className="badge badge-category">{`Category: ${labelFor(tool.category)}`}</span>
      </div>
      <p role="status">
        {sent ? (
          <>
            Request sent. The owner will decide. Follow it in <Link href="/my-requests">My requests</Link>.
          </>
        ) : (
          ""
        )}
      </p>
      <div className="form-card">
        <form onSubmit={handleSubmit} aria-label="Request to borrow">
          {error === null ? null : (
            <p id="request-error" role="alert">
              {error}
            </p>
          )}
          <p id="request-help" className="form-help">
            Dates are UTC calendar dates and include both the first and the last day. A loan can last up
            to 14 days and must start within 90 days. Sending a request does not reserve the tool: the
            owner decides, and approval is checked again at that time.
          </p>
          <div className="form-date-row">
            <div className="form-row">
              <label htmlFor="request-start">Start date</label>
              <input
                id="request-start"
                name="startDate"
                type="date"
                required
                value={values.startDate}
                onChange={(event) => set("startDate", event.target.value)}
                aria-describedby={describedBy}
              />
            </div>
            <div className="form-row">
              <label htmlFor="request-end">End date</label>
              <input
                id="request-end"
                name="endDate"
                type="date"
                required
                value={values.endDate}
                onChange={(event) => set("endDate", event.target.value)}
                aria-describedby={describedBy}
              />
            </div>
          </div>
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Send request
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
