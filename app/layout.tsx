import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import type { ReactNode } from "react";

import { isClerkConfigured, resolveSignInPath } from "@/lib/auth-config";
import { PRODUCT_NAME, PRODUCT_TAGLINE } from "@/lib/brand";

import "./globals.css";

// A page that sets its own title gets "<title> · LendLoop"; the public page keeps the name alone.
export const metadata: Metadata = {
  title: { default: PRODUCT_NAME, template: `%s · ${PRODUCT_NAME}` },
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
  // The provider gets the same resolved path as the app's own link and redirects,
  // so it never reads the raw NEXT_PUBLIC_CLERK_SIGN_IN_URL value.
  return isClerkConfigured(process.env) ? (
    <ClerkProvider signInUrl={resolveSignInPath(process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL)}>
      {page}
    </ClerkProvider>
  ) : (
    page
  );
}
