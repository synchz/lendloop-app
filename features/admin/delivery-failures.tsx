"use client";

import { useQuery } from "convex/react";

import { ErrorBoundary } from "@/features/tools/connection";

import { DeliveryFailuresView } from "./delivery-failures-view";
import { listDeliveryFailuresRef } from "./references";

/*
 * The admin page's Delivery failures section. It is mounted only inside the
 * ready admin view, so the query is sent only for someone the server has already
 * confirmed as an admin, and Convex checks the role again on this query. A
 * failure of this one query shows the section's own error and leaves the rest of
 * the admin page working.
 */
export function DeliveryFailuresSection() {
  return (
    <ErrorBoundary fallback={<DeliveryFailuresView state={{ kind: "error" }} />}>
      <LiveDeliveryFailures />
    </ErrorBoundary>
  );
}

function LiveDeliveryFailures() {
  const failures = useQuery(listDeliveryFailuresRef, {});
  return (
    <DeliveryFailuresView state={failures === undefined ? { kind: "loading" } : { kind: "ready", failures }} />
  );
}
