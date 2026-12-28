import { expect, test } from "@playwright/test";

import { PUBLIC_ROUTES, hasHorizontalScroll } from "./support";

/*
 * REQ-044: no horizontal scrolling and nothing cut off at narrow widths. 360 px is a
 * common phone width; 320 px is the width WCAG 1.4.10 (reflow) names.
 */

for (const width of [360, 320]) {
  test.describe(`${width} px wide`, () => {
    test.use({ viewport: { width, height: 740 } });

    for (const route of PUBLIC_ROUTES) {
      test(`${route} has no horizontal scrolling`, async ({ page }) => {
        await page.goto(route);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        expect(await hasHorizontalScroll(page)).toBe(false);
      });
    }

    test("the public page keeps its heading, its note and its sign-in link inside the window", async ({ page }) => {
      await page.goto("/");
      for (const locator of [
        page.getByRole("heading", { level: 1, name: "LendLoop" }),
        page.getByRole("heading", { level: 2, name: "Currently available tools" }),
        page.getByRole("link", { name: "Sign in to lend or borrow" }),
      ]) {
        await expect(locator).toBeVisible();
        const box = await locator.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
    });

    test("the skip link fits in the window when it has focus", async ({ page }) => {
      await page.goto("/");
      await page.keyboard.press("Tab");
      const box = await page.getByRole("link", { name: "Skip to main content" }).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    });
  });
}

test.describe("a larger window", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("keeps the text in a readable column", async ({ page }) => {
    await page.goto("/");
    const box = await page.getByRole("main").boundingBox();
    expect(box).not.toBeNull();
    // max-width: 40rem (640 px) of content plus 1.5rem (24 px) of padding on each side,
    // at the default font size.
    expect(box!.width).toBeLessThanOrEqual(640 + 48 + 1);
  });
});
