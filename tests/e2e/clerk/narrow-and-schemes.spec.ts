import { expect, test, type Locator, type Page } from "@playwright/test";

import { PRODUCT_NAME } from "../../../lib/brand";
import {
  addListing,
  expectNoAxeViolations,
  primaryNav,
  removeListing,
  requireUsers,
  signedInContext,
  signInAs,
  uniqueToolName,
  waitForLoaded,
} from "./support";

/*
 * The signed-in frame at narrow widths and in both colour schemes, with a real Clerk
 * instance and the synthetic test users (see support.ts):
 *
 * - at 360 px and 320 px (and at 1280 px) the primary navigation stays visible and
 *   usable, the brand link keeps its name, and no page scrolls sideways;
 * - axe (WCAG 2.0 and 2.1 A and AA) finds nothing on the signed-in pages at 360 px,
 *   in the light and the dark scheme;
 * - /tools with another user's listing that can be requested passes axe in both
 *   schemes, wide and at 360 px, the "Request to borrow" link keeps its button
 *   colours and shows a focus ring, and a control reached with Shift+Tab is never
 *   hidden under the sticky header. The link's text contrast is also worked out
 *   here, because axe files text in the same colour as its background as
 *   "incomplete", not as a violation.
 */

const NAV_LINKS = ["Dashboard", "Browse tools", "My listings", "My requests", "Incoming requests"];
const SIGNED_IN_PAGES = [
  ["/dashboard", "Dashboard"],
  ["/tools", "Browse tools"],
  ["/my-listings", "My listings"],
  ["/my-requests", "My requests"],
  ["/incoming-requests", "Incoming requests"],
] as const;
const SCHEMES = ["light", "dark"] as const;

test.use({ colorScheme: "light" });

async function open(page: Page, path: string, heading: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  await waitForLoaded(page);
}

async function scrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}

/** WCAG contrast of two computed `rgb()` colours, worked out in the page. */
async function contrastOf(locator: Locator, which: "text" | "focus"): Promise<number> {
  return locator.evaluate((element, which) => {
    const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const channel = (c: number) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (value: string) => {
      const [r, g, b] = rgb(value).map(channel);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(element);
    // Text sits on the link's own fill; the focus ring sits on the card around it.
    const card = element.closest("li") ?? document.body;
    const [fg, bg] =
      which === "text"
        ? [style.color, style.backgroundColor]
        : [style.outlineColor, getComputedStyle(card).backgroundColor];
    const [high, low] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
    return (high + 0.05) / (low + 0.05);
  }, which);
}

test.describe("the signed-in frame on a narrow screen", () => {
  test("an ordinary user keeps the primary navigation and the brand name at 360, 320 and 1280 px", async ({ page }) => {
    requireUsers("user");
    await page.setViewportSize({ width: 360, height: 740 });
    await signInAs(page, "user");
    for (const width of [360, 320, 1280]) {
      await page.setViewportSize({ width, height: 740 });
      await open(page, "/dashboard", "Dashboard");
      for (const name of NAV_LINKS) {
        const link = primaryNav(page).getByRole("link", { name, exact: true });
        await expect(link, `${name} at ${width} px`).toBeVisible();
        await expect(link, `${name} at ${width} px`).toBeInViewport();
      }
      await expect(primaryNav(page).getByRole("link", { name: "Admin" })).toHaveCount(0);
      await expect(page.getByRole("banner").getByRole("link", { name: PRODUCT_NAME, exact: true })).toBeVisible();
      for (const [path, heading] of SIGNED_IN_PAGES) {
        await open(page, path, heading);
        expect(await scrollsSideways(page), `${path} at ${width} px`).toBe(false);
      }
    }
    // The navigation is usable, not only visible.
    await page.setViewportSize({ width: 360, height: 740 });
    await open(page, "/dashboard", "Dashboard");
    await primaryNav(page).getByRole("link", { name: "My requests", exact: true }).click();
    await expect(page).toHaveURL(/\/my-requests$/);
    await expect(page.getByRole("heading", { level: 1, name: "My requests" })).toBeVisible();
  });

  test("the admin sees and uses the Admin link at 360 px", async ({ page }) => {
    requireUsers("admin");
    await page.setViewportSize({ width: 360, height: 740 });
    await signInAs(page, "admin");
    // The admin's profile row is set up by the first signed-in page that talks to Convex.
    await open(page, "/tools", "Browse tools");
    for (const name of [...NAV_LINKS, "Admin"]) {
      await expect(primaryNav(page).getByRole("link", { name, exact: true }), name).toBeVisible();
    }
    await primaryNav(page).getByRole("link", { name: "Admin", exact: true }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { level: 1, name: "Admin" })).toBeVisible();
    expect(await scrollsSideways(page), "/admin at 360 px").toBe(false);
  });

  test("the signed-in pages have no WCAG A or AA violations at 360 px, in both schemes", async ({ page }) => {
    requireUsers("user");
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await signInAs(page, "user");
    for (const colorScheme of SCHEMES) {
      await page.emulateMedia({ colorScheme });
      for (const [path, heading] of SIGNED_IN_PAGES) {
        await open(page, path, heading);
        await expectNoAxeViolations(page, `${path} at 360 px, ${colorScheme} scheme`);
      }
    }
  });
});

test.describe("Browse tools with a listing the user can request", () => {
  test("passes axe in both schemes, keeps the link's colours and focus ring, and keeps focus clear of the header", async ({
    browser,
  }) => {
    requireUsers("owner", "user");
    test.setTimeout(240_000);
    const tool = uniqueToolName("Hedge trimmer");
    const owner = await signedInContext(browser, "owner");
    const user = await signedInContext(browser, "user");
    try {
      await addListing(owner.page, { name: tool, category: "Garden", condition: "Good" });
      const page = user.page;
      const link = page.getByRole("link", { name: `Request to borrow ${tool}`, exact: true });

      for (const colorScheme of SCHEMES) {
        await page.emulateMedia({ colorScheme });
        for (const width of [1280, 360]) {
          await page.setViewportSize({ width, height: 800 });
          await open(page, "/tools", "Browse tools");
          await expect(link).toBeVisible();
          const label = `/tools with a requestable listing, ${width} px, ${colorScheme} scheme`;
          await expectNoAxeViolations(page, label);
          expect(await contrastOf(link, "text"), `${label}: link text`).toBeGreaterThanOrEqual(4.5);
          await link.hover();
          await expect
            .poll(() => contrastOf(link, "text"), { message: `${label}: link text on hover` })
            .toBeGreaterThanOrEqual(4.5);
          await page.mouse.move(0, 0);
          await page.keyboard.press("Shift+Tab");
          await link.focus();
          expect(await contrastOf(link, "focus"), `${label}: focus ring`).toBeGreaterThanOrEqual(3);
        }
      }

      // A short, wide window: the header is sticky and the page is taller than the
      // window. Moving focus up with Shift+Tab from the last control of the page
      // scrolls the page back up, and must never leave the focused control under the
      // header.
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 1280, height: 300 });
      await open(page, "/tools", "Browse tools");
      const main = page.getByRole("main");
      await main.locator("a[href], button:not([disabled]), select").last().focus();
      expect(await page.evaluate(() => window.scrollY), "the page scrolled to the last control").toBeGreaterThan(0);
      let checked = 0;
      for (let press = 0; press < 40; press += 1) {
        await page.keyboard.press("Shift+Tab");
        const gap = await page.evaluate(() => {
          const active = document.activeElement;
          if (active === null || active.closest("main") === null) return null;
          const header = document.querySelector("header")?.getBoundingClientRect();
          return active.getBoundingClientRect().top - (header === undefined ? 0 : Math.max(0, header.bottom));
        });
        if (gap === null) break;
        checked += 1;
        expect(gap, `focused control ${checked} starts below the header`).toBeGreaterThanOrEqual(0);
      }
      expect(checked, "Shift+Tab visited controls in the main content").toBeGreaterThan(0);
    } finally {
      await removeListing(owner.page, tool).catch(() => undefined);
      await owner.context.close();
      await user.context.close();
    }
  });
});

test.describe("the signed-in frame in the dark scheme", () => {
  test("an ordinary user's pages have no WCAG A or AA violations at desktop width", async ({ page }) => {
    requireUsers("user");
    test.setTimeout(180_000);
    await signInAs(page, "user");
    await page.emulateMedia({ colorScheme: "dark" });
    for (const [path, heading] of [...SIGNED_IN_PAGES, ["/admin", "Admin"]] as const) {
      await open(page, path, heading);
      await expectNoAxeViolations(page, `${path}, dark scheme`);
    }
  });

  test("the admin page with its lists has no WCAG A or AA violations", async ({ page }) => {
    requireUsers("admin");
    await signInAs(page, "admin");
    await page.emulateMedia({ colorScheme: "dark" });
    await open(page, "/tools", "Browse tools");
    await open(page, "/admin", "Admin");
    await expect(page.getByRole("heading", { level: 2, name: "Trusted lenders" })).toBeVisible();
    await expectNoAxeViolations(page, "/admin with lists, dark scheme");
  });
});
