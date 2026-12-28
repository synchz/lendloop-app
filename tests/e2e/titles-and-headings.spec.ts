import { expect, test } from "@playwright/test";

import { PROTECTED_ROUTES } from "./support";

/*
 * REQ-044: every page a visitor can reach has a distinct title, one level-one
 * heading, a language and one main landmark (WCAG 2.4.2, 2.4.6, 3.1.1, 1.3.1).
 */

const PAGES: ReadonlyArray<{ route: string; title: string; heading: string }> = [
  { route: "/", title: "LendLoop", heading: "LendLoop" },
  { route: "/sign-in", title: "Sign in · LendLoop", heading: "Sign in" },
];

test.describe("titles and headings of the pages a visitor can reach", () => {
  for (const { route, title, heading } of PAGES) {
    test(`${route} is titled "${title}" with one h1 "${heading}"`, async ({ page }) => {
      await page.goto(route);
      await expect(page).toHaveTitle(title);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.getByRole("main")).toHaveCount(1);
    });
  }

  test("the two pages have different titles", async ({ page }) => {
    const titles: string[] = [];
    for (const { route } of PAGES) {
      await page.goto(route);
      titles.push(await page.title());
    }
    expect(new Set(titles).size).toBe(titles.length);
  });

  test("a protected route ends on the sign-in page and takes its title", async ({ page }) => {
    for (const route of PROTECTED_ROUTES) {
      await page.goto(route);
      await expect(page, route).toHaveTitle("Sign in · LendLoop");
    }
  });

  test("headings do not skip a level on the public page", async ({ page }) => {
    await page.goto("/");
    const levels = await page.evaluate(() =>
      Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6")).map((heading) => Number(heading.tagName.slice(1))),
    );
    expect(levels[0]).toBe(1);
    for (let index = 1; index < levels.length; index += 1) {
      expect(levels[index] - levels[index - 1]).toBeLessThanOrEqual(1);
    }
  });

  test("the page can be zoomed: it does not block scaling", async ({ page }) => {
    await page.goto("/");
    const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
    expect(viewport ?? "").not.toMatch(/user-scalable\s*=\s*(no|0)/i);
    expect(viewport ?? "").not.toMatch(/maximum-scale\s*=\s*1(\.0)?\b/i);
  });
});
