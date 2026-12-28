import type { Metadata } from "next";

import { AdminConsole } from "@/features/admin/admin-page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Admin" };

export default function AdminPage() {
  return <AdminConsole />;
}
