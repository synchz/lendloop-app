import { expect, test } from "@playwright/test";

import { PROTECTED_ROUTES } from "../support";

import { requireUsers, signInAs, signOut } from "./support";

/*
 * REQ-003, REQ-010: after signing out through the account menu, every protected route
 * sends the visitor to sign-in again and shows none of the protected page.
 */

test.describe("sign-out", () => {
  test("after signing out, every protected route redirects to sign-in", async ({ page }) => {
    requireUsers("user");
    await signInAs(page, "user");
    await page.goto("/tools");
    await expect(page.getByRole("heading", { level: 1, name: "Browse tools" })).toBeVisible();

    await signOut(page);

    for (const route of PROTECTED_ROUTES) {
      await page.goto(route);
      await expect(page, route).toHaveURL(/\/sign-in(\/[^?#]*)?([?#].*)?$/);
      await expect(page.getByRole("heading", { level: 1, name: "Sign in" }), route).toBeVisible();
      await expect(page.getByRole("button", { name: "Open user menu" }), route).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "Primary" }), route).toHaveCount(0);
    }
  });
});
