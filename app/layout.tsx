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

  // Without keys the provider would throw, so the page renders without it. The
  // public page is prerendered, so for that page this choice is made once at
  // build time, from the keys present during the build. It uses no Clerk
  // components. Routes rendered per request make the same choice on each request.
  return isClerkConfigured(process.env) ? <ClerkProvider>{page}</ClerkProvider> : page;
}
