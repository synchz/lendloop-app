import type { Metadata } from "next";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return (
    <section aria-labelledby="dashboard-heading">
      <h1 id="dashboard-heading">Dashboard</h1>
      <p className="dashboard-intro">Welcome back — share your tools or borrow from neighbours.</p>
      <ul className="dashboard-grid" aria-label="Your lending and borrowing">
        <li className="quick-action-card">
          <h2><a href="/tools">Browse tools</a></h2>
          <p>Find tools available to borrow from your neighbourhood.</p>
        </li>
        <li className="quick-action-card">
          <h2><a href="/my-listings">My listings</a></h2>
          <p>Add a new tool or manage your existing listings.</p>
        </li>
        <li className="quick-action-card">
          <h2><a href="/my-requests">My requests</a></h2>
          <p>See the status of tools you have asked to borrow.</p>
        </li>
        <li className="quick-action-card">
          <h2><a href="/incoming-requests">Incoming requests</a></h2>
          <p>Approve or decline requests on your own tools.</p>
        </li>
      </ul>
    </section>
  );
}
