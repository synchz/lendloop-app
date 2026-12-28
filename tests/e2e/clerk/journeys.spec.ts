import { expect, test } from "@playwright/test";

import { primaryNav, signInAs } from "./support";

/*
 * REQ-044: signed-in journeys with a real Clerk instance, a real Convex deployment and
 * the synthetic test users. They run only through `npm run test:e2e:clerk`, which
 * refuses to start unless every setting is present, so they never skip.
 *
 * Nothing here bypasses sign-in: each test types into the real sign-in form (see
 * support.ts). The credentials come from the environment (names in .env.example)
 * and are never logged. The listing, two-user, admin, sign-out, keyboard and axe
 * journeys are in the other files of this folder.
 */

test.describe("ordinary signed-in user", () => {
  test("signs in, lands on the dashboard and sees the primary navigation", async ({ page }) => {
    await signInAs(page, "user");
    await expect(page).toHaveTitle("Dashboard · LendLoop");
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    for (const name of ["Dashboard", "Browse tools", "My listings", "My requests", "Incoming requests"]) {
      await expect(primaryNav(page).getByRole("link", { name })).toBeVisible();
    }
  });

  test("does not see an Admin link and is told /admin is not for them", async ({ page }) => {
    await signInAs(page, "user");
    await expect(primaryNav(page).getByRole("link", { name: "Admin" })).toHaveCount(0);
    await page.goto("/admin");
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("You are not allowed to use the admin tools.");
    await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
  });

  test("reaches every signed-in page with its heading and the skip link", async ({ page }) => {
    await signInAs(page, "user");
    const pages = [
      { path: "/tools", heading: "Browse tools" },
      { path: "/my-listings", heading: "My listings" },
      { path: "/my-requests", heading: "My requests" },
      { path: "/incoming-requests", heading: "Incoming requests" },
    ];
    for (const { path, heading } of pages) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
    }
  });

  test("signed-in pages have no horizontal scrolling at 360 px", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await signInAs(page, "user");
    for (const path of ["/dashboard", "/tools", "/my-listings", "/my-requests", "/incoming-requests"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(wide, path).toBe(false);
    }
  });
});

test.describe("admin", () => {
  test("sees the Admin link and the three admin lists", async ({ page }) => {
    await signInAs(page, "admin");
    // The admin's own profile row is set up by the first signed-in page that talks to Convex.
    await page.goto("/tools");
    await expect(page.getByRole("heading", { level: 1, name: "Browse tools" })).toBeVisible();
    await primaryNav(page).getByRole("link", { name: "Admin" }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { level: 1, name: "Admin" })).toBeVisible();
    for (const name of ["Listings", "All loans", "Trusted lenders"]) {
      await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
    }
  });
});
