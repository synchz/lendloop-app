"use client";

/*
 * "Try again" for a list that could not be loaded. A failed query is caught by an
 * error boundary that keeps showing its fallback, so the retry reloads the page,
 * which starts the connection and the queries again.
 */
export function RetryButton() {
  return (
    <button type="button" className="btn btn-secondary" onClick={() => window.location.reload()}>
      Try again
    </button>
  );
}
