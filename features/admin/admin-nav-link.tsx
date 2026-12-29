"use client";

import Link from "next/link";

import { ErrorBoundary, useCachedQuery, useHasSharedSession, useSessionGate } from "@/features/tools/connection";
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
  const shared = useHasSharedSession();
  const url = resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL);
  if (url === null || !shared) return null;
  return (
    <ErrorBoundary fallback={null}>
      <LiveAdminLink />
    </ErrorBoundary>
  );
}

function LiveAdminLink() {
  const gate = useSessionGate();
  const who = useCachedQuery(isAdminRef, gate === "ready" ? {} : "skip");
  if (who?.isAdmin === true) return <Link href="/admin">Admin</Link>;
  return null;
}
