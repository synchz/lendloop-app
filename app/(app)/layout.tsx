import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AppShell } from "@/components/layout/app-shell";
import { decideAccess, isClerkConfigured, resolveSignInPath } from "@/lib/auth-config";

// The session decision must be made per request, never at build time.
export const dynamic = "force-dynamic";

/*
 * Protected shell. Visitors without a session, and every visitor when Clerk is
 * not configured, are sent to sign-in. This is a routing check only; Convex
 * authorizes every query and mutation independently.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const clerkConfigured = isClerkConfigured(process.env);
  const userId = clerkConfigured ? (await auth()).userId : null;

  if (decideAccess({ clerkConfigured, userId }) !== "allow") {
    redirect(resolveSignInPath(process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL));
  }

  return <AppShell>{children}</AppShell>;
}
