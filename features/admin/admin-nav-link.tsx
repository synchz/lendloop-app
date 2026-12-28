"use client";

import { useQuery } from "convex/react";

import { AuthedConvex, ErrorBoundary, useSessionGate } from "@/features/tools/connection";
import { resolveConvexUrl } from "@/lib/convex-config";

import { isAdminRef } from "./references";

/*
 * A link to /admin that appears only when the server says the signed-in caller is
 * an admin (`admin:isAdmin`, derived from the server allowlist). Until then, and
 * for everyone else, and when Convex is not configured, it renders nothing, so no
 * admin path is shown to other people. This is a convenience: /admin and every
 * admin function check the role again on the server.
 */
export function AdminNavLink() {
  const url = resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL);
  if (url === null) return null;
  return (
    <AuthedConvex url={url}>
      <ErrorBoundary fallback={null}>
        <LiveAdminLink />
      </ErrorBoundary>
    </AuthedConvex>
  );
}

function LiveAdminLink() {
  const gate = useSessionGate();
  const who = useQuery(isAdminRef, gate === "ready" ? {} : "skip");
  if (who?.isAdmin === true) return <a href="/admin">Admin</a>;
  return null;
}
