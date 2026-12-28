import type { Metadata } from "next";

import { ToolsBoard } from "@/features/tools/tools-board";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Browse tools" };

export default function ToolsPage() {
  return <ToolsBoard />;
}
