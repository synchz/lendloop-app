import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AppShell } from "@/components/layout/app-shell";
import { SharedConvexSession } from "@/features/tools/connection";
import { decideAccess, isClerkConfigured, resolveSignInPath } from "@/lib/auth-config";
import { resolveConvexUrl } from "@/lib/convex-config";

// The session decision must be made per request, never at build time.
export const dynamic = "force-dynamic";

/*
 * Protected shell. Visitors without a session, and every visitor when Clerk is
 * not configured, are sent to sign-in. This is a routing check only; Convex
 * authorizes every query and mutation independently.
 *
 * The layout stays mounted across in-app navigation, so the one Convex
 * connection, the session check and the remembered query results it holds are
 * reused by every signed-in page.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const clerkConfigured = isClerkConfigured(process.env);
  const userId = clerkConfigured ? (await auth()).userId : null;

  if (decideAccess({ clerkConfigured, userId }) !== "allow") {
    redirect(resolveSignInPath(process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL));
  }

  return (
    <SharedConvexSession url={resolveConvexUrl(process.env.NEXT_PUBLIC_CONVEX_URL)}>
      <AppShell>{children}</AppShell>
    </SharedConvexSession>
  );
}
