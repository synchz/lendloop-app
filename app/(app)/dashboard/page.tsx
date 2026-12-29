import type { Metadata } from "next";
import Link from "next/link";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return (
    <section aria-labelledby="dashboard-heading">
      <h1 id="dashboard-heading">Dashboard</h1>
      <p className="dashboard-intro">Welcome back — share your tools or borrow from neighbours.</p>
      <ul className="dashboard-grid" aria-label="Your lending and borrowing">
        <li className="quick-action-card">
          <h2><Link href="/tools">Browse tools</Link></h2>
          <p>Find tools available to borrow from your neighbourhood.</p>
        </li>
        <li className="quick-action-card">
          <h2><Link href="/my-listings">My listings</Link></h2>
          <p>Add a new tool or manage your existing listings.</p>
        </li>
        <li className="quick-action-card">
          <h2><Link href="/my-requests">My requests</Link></h2>
          <p>See the status of tools you have asked to borrow.</p>
        </li>
        <li className="quick-action-card">
          <h2><Link href="/incoming-requests">Incoming requests</Link></h2>
          <p>Approve or decline requests on your own tools.</p>
        </li>
      </ul>
    </section>
  );
}
