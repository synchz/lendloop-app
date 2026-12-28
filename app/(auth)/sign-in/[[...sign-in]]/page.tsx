import { SignIn } from "@clerk/nextjs";
import type { Metadata } from "next";
import Link from "next/link";

import { MAIN_CONTENT_ID, SkipLink } from "@/components/layout/skip-link";
import {
  AFTER_SIGN_IN_PATH,
  isClerkConfigured,
  resolveSignInFormPath,
} from "@/lib/auth-config";

// The key check must run per request, never be frozen at build time.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage() {
  if (!isClerkConfigured(process.env)) {
    return (
      <>
        <SkipLink />
        <main id={MAIN_CONTENT_ID}>
          <div className="auth-center">
            <h1>Sign in</h1>
            <p role="alert">Sign-in is not available right now. Please try again later.</p>
            <p>
              <Link href="/">Back to home</Link>
            </p>
          </div>
        </main>
      </>
    );
  }

  return (
    <>
      <SkipLink />
      <main id={MAIN_CONTENT_ID}>
        <div className="auth-center">
          <h1>Sign in</h1>
          <SignIn
            routing="path"
            path={resolveSignInFormPath(process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL)}
            fallbackRedirectUrl={AFTER_SIGN_IN_PATH}
          />
        </div>
      </main>
    </>
  );
}
