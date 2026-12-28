import { expect, test } from "@playwright/test";

/*
 * REQ-044: the public page as a visitor sees it with no Clerk keys and no Convex
 * deployment. The list needs a deployment, so the page shows its "unavailable"
 * state; the loading, list, empty and error states are covered by the view unit
 * tests (tests/unit/public-tools-view.test.ts) because the page cannot be put into
 * them from the browser without changing production code.
 */

test.describe("public page without a deployment", () => {
  test("shows the product name, the tagline and the section heading", async ({ page }) => {
    const response = await page.goto("/");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "LendLoop" })).toBeVisible();
    await expect(page.getByText("Borrow what you need. Lend what you don't.")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Currently available tools" })).toBeVisible();
  });

  test("says in words that the list cannot be shown, and does not pretend it is loading", async ({ page }) => {
    await page.goto("/");
    const section = page.getByRole("region", { name: "Currently available tools" });
    await expect(section.getByRole("status")).toHaveText(/can.t be shown right now/);
    await expect(section).not.toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("list")).toHaveCount(0);
    await expect(page.getByText("Loading available tools")).toHaveCount(0);
  });

  test("explains what available means and that it reserves nothing", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText(/free to borrow today/)).toBeVisible();
    await expect(page.getByText(/does not reserve a tool for a future date/)).toBeVisible();
  });

  test("offers a sign-in link that leads to the sign-in page", async ({ page }) => {
    await page.goto("/");
    const link = page.getByRole("link", { name: "Sign in to lend or borrow" });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/sign-in");
    await link.click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });

  test("shows no tool details, account data or admin entry to a visitor", async ({ page }) => {
    await page.goto("/");
    const text = (await page.locator("body").innerText()).toLowerCase();
    for (const word of ["condition", "description", "my listings", "incoming requests", "admin"]) {
      expect(text, word).not.toContain(word);
    }
    await expect(page.getByRole("navigation")).toHaveCount(0);
  });
});

test.describe("sign-in page without Clerk keys", () => {
  test("fails closed with a notice and a way back, and names no setting", async ({ page }) => {
    const response = await page.goto("/sign-in");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
    // Scoped to <main>: the framework adds its own, empty, route announcer outside it.
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toHaveText("Sign-in is not available right now. Please try again later.");
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(/CLERK|KEY|SECRET/);
    await page.getByRole("link", { name: "Back to home" }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("a path below /sign-in shows the same page, not an error", async ({ page }) => {
    const response = await page.goto("/sign-in/start");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  });
});
