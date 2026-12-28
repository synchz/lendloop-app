import { expect, test, type Page } from "@playwright/test";

/*
 * REQ-044: signed-in journeys with a real Clerk instance, a real Convex deployment, one
 * ordinary test user and one test admin. They run only through `npm run test:e2e:clerk`,
 * which refuses to start unless every setting is present, so they never skip.
 *
 * Nothing here bypasses sign-in: each test types into the real sign-in form. The
 * credentials come from the environment (names in .env.example) and are never logged.
 * These specs have NOT been run yet: no Clerk keys or test users exist. The first run
 * with real settings may need the field names below adjusted to the instance's
 * sign-in options.
 */

function setting(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") throw new Error(`${name} is not set; use npm run test:e2e:clerk`);
  return value;
}

// Fills the real Clerk sign-in form: identifier, continue, password, continue.
async function signInAs(page: Page, emailName: string, passwordName: string) {
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await page.getByLabel(/email address|username/i).first().fill(setting(emailName));
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Password", { exact: true }).fill(setting(passwordName));
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForURL("**/dashboard");
}

const primaryNav = (page: Page) => page.getByRole("navigation", { name: "Primary" });

test.describe("ordinary signed-in user", () => {
  test("signs in, lands on the dashboard and sees the primary navigation", async ({ page }) => {
    await signInAs(page, "LENDLOOP_E2E_USER_EMAIL", "LENDLOOP_E2E_USER_PASSWORD");
    await expect(page).toHaveTitle("Dashboard · LendLoop");
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    for (const name of ["Dashboard", "Browse tools", "My listings", "My requests", "Incoming requests"]) {
      await expect(primaryNav(page).getByRole("link", { name })).toBeVisible();
    }
  });

  test("does not see an Admin link and is told /admin is not for them", async ({ page }) => {
    await signInAs(page, "LENDLOOP_E2E_USER_EMAIL", "LENDLOOP_E2E_USER_PASSWORD");
    await expect(primaryNav(page).getByRole("link", { name: "Admin" })).toHaveCount(0);
    await page.goto("/admin");
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("You are not allowed to use the admin tools.");
    await expect(page.getByRole("button")).toHaveCount(0);
  });

  test("reaches every signed-in page with its heading and the skip link", async ({ page }) => {
    await signInAs(page, "LENDLOOP_E2E_USER_EMAIL", "LENDLOOP_E2E_USER_PASSWORD");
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
    await signInAs(page, "LENDLOOP_E2E_USER_EMAIL", "LENDLOOP_E2E_USER_PASSWORD");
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
    await signInAs(page, "LENDLOOP_E2E_ADMIN_EMAIL", "LENDLOOP_E2E_ADMIN_PASSWORD");
    await primaryNav(page).getByRole("link", { name: "Admin" }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { level: 1, name: "Admin" })).toBeVisible();
    for (const name of ["Listings", "All loans", "Trusted lenders"]) {
      await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
    }
  });
});
