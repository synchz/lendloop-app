import type { Metadata } from "next";

import { RequestForm } from "@/features/tools/request/request-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Request to borrow" };

/*
 * The tool id comes from the address and is only passed to the signed-in client,
 * which compares it with the tools it is allowed to see. Convex authorizes the
 * request itself.
 */
export default async function RequestToolPage({ params }: { params: Promise<{ toolId: string }> }) {
  const { toolId } = await params;
  return <RequestForm toolId={toolId} />;
}
