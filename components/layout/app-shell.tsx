import { UserButton } from "@clerk/nextjs";
import type { ReactNode } from "react";

import { MAIN_CONTENT_ID, SkipLink } from "@/components/layout/skip-link";
import { AdminNavLink } from "@/features/admin/admin-nav-link";
import { PRODUCT_NAME } from "@/lib/brand";

/** Signed-in frame: landmarks, a skip link and the account menu. */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <>
      <SkipLink />
      <header>
        <p>{PRODUCT_NAME}</p>
        <nav aria-label="Primary">
          <a href="/dashboard">Dashboard</a> <a href="/tools">Browse tools</a>{" "}
          <a href="/my-listings">My listings</a> <a href="/my-requests">My requests</a>{" "}
          <a href="/incoming-requests">Incoming requests</a> <AdminNavLink />
        </nav>
        <UserButton />
      </header>
      <main id={MAIN_CONTENT_ID}>{children}</main>
    </>
  );
}
