import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import type { ReactNode } from "react";

import { isClerkConfigured } from "@/lib/auth-config";
import { PRODUCT_NAME, PRODUCT_TAGLINE } from "@/lib/brand";

import "./globals.css";

export const metadata: Metadata = {
  title: PRODUCT_NAME,
  description: PRODUCT_TAGLINE,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const page = (
    <html lang="en">
      <body>{children}</body>
    </html>
  );

  // Without keys the provider would throw, so the public page renders without it.
  return isClerkConfigured(process.env) ? <ClerkProvider>{page}</ClerkProvider> : page;
}
