/*
 * "Skip to main content" link, the first focusable element of every page. It is
 * hidden off screen until it has keyboard focus (see .skip-link in globals.css), then
 * shows on top of the page. The page's <main> carries id="main-content".
 */
export const MAIN_CONTENT_ID = "main-content";

export function SkipLink() {
  return (
    <a className="skip-link" href={`#${MAIN_CONTENT_ID}`}>
      Skip to main content
    </a>
  );
}
