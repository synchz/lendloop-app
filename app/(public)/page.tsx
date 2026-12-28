import { MAIN_CONTENT_ID, SkipLink } from "@/components/layout/skip-link";
import { SignInLink } from "@/components/layout/sign-in-link";
import { PublicTools } from "@/features/tools/public/public-tools";
import { PRODUCT_NAME, PRODUCT_TAGLINE } from "@/lib/brand";

export default function HomePage() {
  return (
    <>
      <SkipLink />
      <main id={MAIN_CONTENT_ID}>
        <div className="hero">
          <div className="hero-brand">
            <svg
              aria-hidden="true"
              width="36"
              height="36"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
            </svg>
            <h1>{PRODUCT_NAME}</h1>
          </div>
          <p className="hero-tagline">{PRODUCT_TAGLINE}</p>
          <div className="hero-cta">
            <SignInLink />
          </div>
        </div>
        <PublicTools />
      </main>
    </>
  );
}
