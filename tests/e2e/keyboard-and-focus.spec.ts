import { expect, test } from "@playwright/test";

import { focusOutline, tabOrder } from "./support";

/*
 * REQ-044: the public page and the sign-in page work from the keyboard alone. The
 * tab order is the reading order, the skip link appears when it has focus, and
 * whatever has focus shows a visible outline (WCAG 2.4.3, 2.4.7, 2.4.1).
 */

test.describe("public page", () => {
  test("tab order is the skip link, then the sign-in link, and nothing else", async ({ page }) => {
    await page.goto("/");
    expect(await tabOrder(page)).toEqual(["Skip to main content", "Sign in to lend or borrow"]);
  });

  test("the skip link is off screen until it has focus, then it shows with an outline", async ({ page }) => {
    await page.goto("/");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(skip).not.toBeInViewport();
    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    const outline = await focusOutline(skip);
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThanOrEqual(2);
  });

  test("the skip link moves to the main content", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main-content$/);
    await expect(page.locator("main#main-content")).toHaveCount(1);
  });

  test("the sign-in link shows a visible outline when it has focus and opens with Enter", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const link = page.getByRole("link", { name: "Sign in to lend or borrow" });
    await expect(link).toBeFocused();
    const outline = await focusOutline(link);
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThanOrEqual(2);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("hovering the link does not draw a focus outline: only focus does", async ({ page }) => {
    await page.goto("/");
    const link = page.getByRole("link", { name: "Sign in to lend or borrow" });
    await expect(link).toBeVisible();
    await link.hover();
    await expect(link).not.toBeFocused();
    expect((await focusOutline(link)).style).toBe("none");
  });
});

test.describe("sign-in page", () => {
  test("tab order is the skip link, then the way back home", async ({ page }) => {
    await page.goto("/sign-in");
    expect(await tabOrder(page)).toEqual(["Skip to main content", "Back to home"]);
  });

  test("the way back home shows an outline and works with Enter", async ({ page }) => {
    await page.goto("/sign-in");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const link = page.getByRole("link", { name: "Back to home" });
    await expect(link).toBeFocused();
    const outline = await focusOutline(link);
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThanOrEqual(2);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { level: 1, name: "LendLoop" })).toBeVisible();
  });

  test("the skip link works here too", async ({ page }) => {
    await page.goto("/sign-in");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to main content" })).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main-content$/);
  });
});
