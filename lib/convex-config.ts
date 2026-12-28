/*
 * The Convex deployment URL for the browser, or null when it is missing or not
 * an http(s) URL. The public page uses null to show a notice instead of
 * failing, so the build and the page work without any keys.
 */
export function resolveConvexUrl(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:" ? trimmed : null;
  } catch {
    return null;
  }
}
