import { expect, test, type Page } from "@playwright/test";

import {
  addListing,
  expectKeyboardPass,
  removeListing,
  requireUsers,
  signedInContext,
  signInAs,
  uniqueToolName,
  waitForLoaded,
  type KeyboardControl,
} from "./support";

/*
 * REQ-044, WCAG 2.1.1, 2.4.1, 2.4.3 and 2.4.7 on the signed-in pages: from the
 * keyboard alone, the skip link is the first stop and moves to the main content, Tab
 * reaches the navigation, the account menu and the main controls of each page in
 * reading order, and whatever has focus shows a focus indicator. What a screen reader
 * announces cannot be checked from Playwright; that pass is manual.
 */

// Every control a keyboard user can reach inside <main>, in document order (no page
// sets a tabindex, so this is the tab order), up to `max` of them.
async function mainControls(page: Page, max = 6): Promise<KeyboardControl[]> {
  const all = page.getByRole("main").locator("a[href], button:not([disabled]), input, select, textarea");
  const count = Math.min(await all.count(), max);
  return Array.from({ length: count }, (_, index) => ({ locator: all.nth(index), label: `main control ${index + 1}` }));
}

function opener(page: Page, path: string, heading: string) {
  return async () => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await waitForLoaded(page);
  };
}

test.describe("keyboard on the signed-in pages", () => {
  test("Browse tools: the category filter and a request link", async ({ browser }) => {
    requireUsers("owner", "user");
    test.setTimeout(180_000);
    const tool = uniqueToolName("Ladder");
    const owner = await signedInContext(browser, "owner");
    const user = await signedInContext(browser, "user");
    try {
      await addListing(owner.page, { name: tool, category: "Tools", condition: "Good" });
      const page = user.page;
      await expectKeyboardPass(page, opener(page, "/tools", "Browse tools"), [
        { locator: page.getByRole("combobox", { name: "Category" }), label: "category filter" },
        {
          locator: page.getByRole("link", { name: `Request to borrow ${tool}`, exact: true }),
          label: "request link",
          // Other people's tools may come first in the list.
          limit: 400,
        },
      ]);
      // Enter on the focused request link opens the request form.
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/tools\/[^/]+\/request$/);
    } finally {
      await removeListing(owner.page, tool).catch(() => undefined);
      await owner.context.close();
      await user.context.close();
    }
  });

  test("the request form: both dates and the send button", async ({ browser }) => {
    requireUsers("owner", "user");
    test.setTimeout(180_000);
    const tool = uniqueToolName("Pressure washer");
    const owner = await signedInContext(browser, "owner");
    const user = await signedInContext(browser, "user");
    try {
      await addListing(owner.page, { name: tool, category: "Garden", condition: "Good" });
      const page = user.page;
      await page.goto("/tools");
      await waitForLoaded(page);
      const href = await page.getByRole("link", { name: `Request to borrow ${tool}`, exact: true }).getAttribute("href");
      expect(href).toMatch(/^\/tools\/[^/]+\/request$/);
      await expectKeyboardPass(page, opener(page, href ?? "/tools", "Request to borrow"), [
        { locator: page.getByLabel("Start date"), label: "start date" },
        { locator: page.getByLabel("End date"), label: "end date" },
        { locator: page.getByRole("button", { name: "Send request" }), label: "send request" },
      ]);
    } finally {
      await removeListing(owner.page, tool).catch(() => undefined);
      await owner.context.close();
      await user.context.close();
    }
  });

  test("My listings: every field of the add form and its button", async ({ page }) => {
    requireUsers("user");
    await signInAs(page, "user");
    const form = page.getByRole("form", { name: "Add a tool" });
    await expectKeyboardPass(page, opener(page, "/my-listings", "My listings"), [
      { locator: form.getByRole("textbox", { name: "Name" }), label: "name" },
      { locator: form.getByRole("combobox", { name: "Category" }), label: "category" },
      { locator: form.getByRole("combobox", { name: "Condition" }), label: "condition" },
      { locator: form.getByRole("textbox", { name: "Short description (optional)" }), label: "description" },
      { locator: form.getByRole("button", { name: "Add tool" }), label: "add tool" },
    ]);
  });

  test("My requests: the controls of the list or of the empty state", async ({ page }) => {
    requireUsers("user");
    await signInAs(page, "user");
    const open = opener(page, "/my-requests", "My requests");
    await open();
    await expectKeyboardPass(page, open, await mainControls(page));
  });

  test("Incoming requests: the controls of the list or of the empty state", async ({ page }) => {
    requireUsers("owner");
    await signInAs(page, "owner");
    const open = opener(page, "/incoming-requests", "Incoming requests");
    await open();
    await expectKeyboardPass(page, open, await mainControls(page));
  });

  test("Admin: the admin actions", async ({ page }) => {
    requireUsers("admin");
    await signInAs(page, "admin");
    // The admin's profile row is set up by the first signed-in page that talks to Convex.
    await opener(page, "/tools", "Browse tools")();
    const open = opener(page, "/admin", "Admin");
    await open();
    await expect(page.getByRole("heading", { level: 2, name: "Listings" })).toBeVisible();
    await expectKeyboardPass(page, open, await mainControls(page));
  });
});
