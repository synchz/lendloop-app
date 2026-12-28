import { expect, test } from "@playwright/test";

import { PROTECTED_ROUTES } from "./support";

/*
 * REQ-044 (with REQ-010): a signed-out visitor who opens a protected route is sent to
 * sign-in, and none of the protected page is sent. With no Clerk keys the app fails
 * closed, so every visitor is signed out here. This is routing, not authorization:
 * Convex checks every query and mutation itself.
 */

const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

test.describe("protected routes redirect a signed-out visitor to sign-in", () => {
  for (const route of PROTECTED_ROUTES) {
    test(`${route} ends on the sign-in page`, async ({ page }) => {
      await page.goto(route);
      await expect(page).toHaveURL(/\/sign-in$/);
      await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
      // None of the signed-in frame or page is shown.
      await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "My listings" })).toHaveCount(0);
    });

    test(`${route} answers with a redirect to /sign-in and no page body`, async ({ request }) => {
      const response = await request.get(route, { maxRedirects: 0 });
      expect(REDIRECT_STATUSES).toContain(response.status());
      const location = response.headers()["location"];
      expect(location).toBeDefined();
      expect(new URL(location, "http://127.0.0.1").pathname).toBe("/sign-in");
      expect(await response.text()).not.toContain("Browse tools");
    });
  }

  test("a nested protected path is protected too", async ({ page }) => {
    await page.goto("/tools/some-tool/request");
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });

  test("a different letter case or an encoded letter does not get round the redirect", async ({ request }) => {
    for (const route of ["/Admin", "/ADMIN", "/Dashboard", "/My-Requests", "/%61dmin"]) {
      const response = await request.get(route, { maxRedirects: 0 });
      expect(REDIRECT_STATUSES, route).toContain(response.status());
      expect(new URL(response.headers()["location"] ?? "", "http://127.0.0.1").pathname, route).toBe("/sign-in");
    }
  });

  test("a query string does not get round the redirect", async ({ request }) => {
    const response = await request.get("/admin?next=/dashboard", { maxRedirects: 0 });
    expect(REDIRECT_STATUSES).toContain(response.status());
    expect(new URL(response.headers()["location"] ?? "", "http://127.0.0.1").pathname).toBe("/sign-in");
  });
});

test.describe("public routes are not redirected", () => {
  for (const route of ["/", "/sign-in"]) {
    test(`${route} answers 200 with a page`, async ({ request }) => {
      const response = await request.get(route, { maxRedirects: 0 });
      expect(response.status()).toBe(200);
      expect(await response.text()).toContain("<h1");
    });
  }

  test("a route that is not protected and does not exist is a 404, not a sign-in redirect", async ({ request }) => {
    const response = await request.get("/this-page-does-not-exist", { maxRedirects: 0 });
    expect(response.status()).toBe(404);
  });
});
