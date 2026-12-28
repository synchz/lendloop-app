import { resolveSignInPath } from "@/lib/auth-config";

/** Public call to action. Works without any Clerk keys; it is a plain link. */
export function SignInLink() {
  return (
    <a href={resolveSignInPath(process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL)} className="sign-in-cta">
      Sign in to lend or borrow
    </a>
  );
}
