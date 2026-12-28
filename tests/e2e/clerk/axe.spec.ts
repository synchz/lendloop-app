import { expect, test, type Page } from "@playwright/test";

import {
  addListing,
  expectNoAxeViolations,
  removeListing,
  requireUsers,
  signedInContext,
  signInAs,
  uniqueToolName,
  waitForLoaded,
} from "./support";

/*
 * REQ-044: axe-core on every signed-in page, in the light colour scheme, with the WCAG
 * 2.0 and 2.1 level A and AA rules only (the same rules as tests/accessibility). Each
 * page is scanned once it has loaded, so the scan sees the list or the empty state,
 * not the loading line.
 */

test.use({ colorScheme: "light" });

async function scanAfterLoad(page: Page, path: string, heading: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  await waitForLoaded(page);
  await expectNoAxeViolations(page, path);
}

test.describe("axe on the signed-in pages (light scheme)", () => {
  test("an ordinary user's pages have no WCAG A or AA violations", async ({ page }) => {
    requireUsers("user");
    await signInAs(page, "user");
    for (const [path, heading] of [
      ["/dashboard", "Dashboard"],
      ["/tools", "Browse tools"],
      ["/my-listings", "My listings"],
      ["/my-requests", "My requests"],
      ["/incoming-requests", "Incoming requests"],
      ["/admin", "Admin"],
    ] as const) {
      await scanAfterLoad(page, path, heading);
    }
  });

  test("the request form has no WCAG A or AA violations", async ({ browser }) => {
    requireUsers("owner", "user");
    test.setTimeout(180_000);
    const tool = uniqueToolName("Belt sander");
    const owner = await signedInContext(browser, "owner");
    const user = await signedInContext(browser, "user");
    try {
      await addListing(owner.page, { name: tool, category: "Tools", condition: "Good" });
      const page = user.page;
      await page.goto("/tools");
      await waitForLoaded(page);
      const href = await page.getByRole("link", { name: `Request to borrow ${tool}`, exact: true }).getAttribute("href");
      expect(href).toMatch(/^\/tools\/[^/]+\/request$/);
      await scanAfterLoad(page, href ?? "/tools", "Request to borrow");
      await expect(page.getByRole("form", { name: "Request to borrow" })).toBeVisible();
    } finally {
      await removeListing(owner.page, tool).catch(() => undefined);
      await owner.context.close();
      await user.context.close();
    }
  });

  test("the admin page with its lists has no WCAG A or AA violations", async ({ page }) => {
    requireUsers("admin");
    await signInAs(page, "admin");
    // The admin's profile row is set up by the first signed-in page that talks to Convex.
    await scanAfterLoad(page, "/tools", "Browse tools");
    await scanAfterLoad(page, "/admin", "Admin");
    await expect(page.getByRole("heading", { level: 2, name: "Trusted lenders" })).toBeVisible();
  });
});
