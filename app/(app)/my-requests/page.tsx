import type { Metadata } from "next";

import { MyRequests } from "@/features/requests/my-requests";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "My requests" };

export default function MyRequestsPage() {
  return <MyRequests />;
}
