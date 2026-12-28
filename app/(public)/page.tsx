import { MAIN_CONTENT_ID, SkipLink } from "@/components/layout/skip-link";
import { SignInLink } from "@/components/layout/sign-in-link";
import { PublicTools } from "@/features/tools/public/public-tools";
import { PRODUCT_NAME, PRODUCT_TAGLINE } from "@/lib/brand";

export default function HomePage() {
  return (
    <>
      <SkipLink />
      <main id={MAIN_CONTENT_ID}>
        <h1>{PRODUCT_NAME}</h1>
        <p>{PRODUCT_TAGLINE}</p>
        <PublicTools />
        <p>
          <SignInLink />
        </p>
      </main>
    </>
  );
}
