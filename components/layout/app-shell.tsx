import { UserButton } from "@clerk/nextjs";
import Link from "next/link";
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
        <div className="topbar-inner">
          <Link href="/dashboard" className="topbar-brand">
            <svg
              aria-hidden="true"
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
            </svg>
            <span>{PRODUCT_NAME}</span>
          </Link>
          <nav aria-label="Primary" className="topbar-nav">
            <Link href="/dashboard">Dashboard</Link>
            <Link href="/tools">Browse tools</Link>
            <Link href="/my-listings">My listings</Link>
            <Link href="/my-requests">My requests</Link>
            <Link href="/incoming-requests">Incoming requests</Link>
            <AdminNavLink />
          </nav>
          <div className="topbar-actions">
            <UserButton />
          </div>
        </div>
      </header>
      <main id={MAIN_CONTENT_ID}>{children}</main>
    </>
  );
}
