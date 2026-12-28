import type { Locator, Page } from "@playwright/test";

/*
 * Shared helpers for the browser tests. They read only what a visitor can see in
 * the page: no keys, no cookies and no private data are used.
 */

/** The routes that need a session. A signed-out visitor is sent to sign-in. */
export const PROTECTED_ROUTES = [
  "/dashboard",
  "/tools",
  "/my-listings",
  "/my-requests",
  "/incoming-requests",
  "/admin",
] as const;

/** The routes anyone can open without keys. */
export const PUBLIC_ROUTES = ["/", "/sign-in"] as const;

/** True when the page is wider than the window, so a visitor would have to scroll sideways. */
export async function hasHorizontalScroll(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}

/** The outline a focused element shows, from the browser's own computed style. */
export async function focusOutline(locator: Locator): Promise<{ style: string; width: number }> {
  return locator.evaluate((element) => {
    const computed = getComputedStyle(element);
    return { style: computed.outlineStyle, width: Number.parseFloat(computed.outlineWidth) };
  });
}

/** The text of the element that has keyboard focus, or "" when focus is on the page itself. */
export async function focusedText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) return "";
    return (active.textContent ?? "").replace(/\s+/g, " ").trim();
  });
}

/**
 * Presses Tab until focus leaves the page's own elements (or comes round to one it
 * already visited) or `limit` presses have been made, and returns the text of each
 * element that held focus, in order.
 */
export async function tabOrder(page: Page, limit = 20): Promise<string[]> {
  const order: string[] = [];
  for (let press = 0; press < limit; press += 1) {
    await page.keyboard.press("Tab");
    const text = await focusedText(page);
    if (text === "" || order.includes(text)) break;
    order.push(text);
  }
  return order;
}
