import { clerkMiddleware } from "@clerk/nextjs/server";
import {
  NextResponse,
  type NextFetchEvent,
  type NextMiddleware,
  type NextRequest,
} from "next/server";

import { isClerkConfigured, isProtectedPath, resolveSignInPath } from "@/lib/auth-config";

/*
 * First line of defence for protected routes. The protected layout checks the
 * session again, and Convex authorizes every query and mutation on its own.
 *
 * Without Clerk keys the proxy never calls Clerk (which would fail on every
 * request). Protected routes redirect to sign-in and public routes pass
 * through, so the public page stays usable.
 */

function signInPath(): string {
  return resolveSignInPath(process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL);
}

// clerkMiddleware is overloaded, so ReturnType<> would pick the last overload.
// The handler-plus-options overload used below returns a NextMiddleware.
let clerkHandler: NextMiddleware | undefined;

function getClerkHandler(): NextMiddleware {
  clerkHandler ??= clerkMiddleware(
    async (auth, request) => {
      if (isProtectedPath(request.nextUrl.pathname)) {
        await auth.protect();
      }
    },
    { signInUrl: signInPath() },
  );
  return clerkHandler;
}

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  if (!isClerkConfigured(process.env)) {
    if (isProtectedPath(request.nextUrl.pathname)) {
      return NextResponse.redirect(new URL(signInPath(), request.url));
    }
    return NextResponse.next();
  }
  return getClerkHandler()(request, event);
}

export const config = {
  matcher: [
    // Skip Next.js internals and static files, run on everything else.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
