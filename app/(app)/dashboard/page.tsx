import type { Metadata } from "next";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return (
    <section aria-labelledby="dashboard-heading">
      <h1 id="dashboard-heading">Dashboard</h1>
      <p>You are signed in. Your tools and requests will appear here.</p>
      <ul aria-label="Your lending and borrowing">
        <li>
          <a href="/my-requests">My requests</a>: tools you have asked to borrow.
        </li>
        <li>
          <a href="/incoming-requests">Incoming requests</a>: requests on your tools, to approve or
          decline.
        </li>
      </ul>
    </section>
  );
}
