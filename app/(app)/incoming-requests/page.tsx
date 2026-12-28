import type { Metadata } from "next";

import { IncomingRequests } from "@/features/requests/incoming-requests";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Incoming requests" };

export default function IncomingRequestsPage() {
  return <IncomingRequests />;
}
