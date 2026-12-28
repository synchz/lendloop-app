import type { Metadata } from "next";

import { MyListings } from "@/features/tools/my-listings";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "My listings" };

export default function MyListingsPage() {
  return <MyListings />;
}
