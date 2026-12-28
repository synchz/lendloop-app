import AxeBuilder from "@axe-core/playwright";
import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

/*
 * Shared helpers for the real Clerk journeys (npm run test:e2e:clerk). They sign in
 * through the real sign-in form; there is no test bypass in the app. The credentials
 * come from the environment of the command (names in .env.example) and are only ever
 * typed into the sign-in form: no helper prints, logs or returns a value.
 */

/**
 * The three synthetic test users of the Clerk development instance. Each entry is a
 * tuple of setting names, `[emailVar, passwordVar]`; the values are read from the
 * environment by `setting`.
 */
export const USERS = {
  /** An ordinary user. In the two-user journeys, the borrower. */
  user: ["LENDLOOP_E2E_USER_EMAIL", "LENDLOOP_E2E_USER_PASSWORD"],
  /** A second ordinary user, who owns the listings in the two-user journeys. */
  owner: ["LENDLOOP_E2E_OWNER_EMAIL", "LENDLOOP_E2E_OWNER_PASSWORD"],
  /** A user whose Clerk user ID is in LENDLOOP_ADMIN_CLERK_IDS of the Convex deployment. */
  admin: ["LENDLOOP_E2E_ADMIN_EMAIL", "LENDLOOP_E2E_ADMIN_PASSWORD"],
} as const satisfies Record<string, readonly [emailVar: string, passwordVar: string]>;

export type TestUser = keyof typeof USERS;

/**
 * The value of a setting. A missing or blank setting fails the test with its name
 * (never its value), so a journey without its users fails instead of skipping.
 */
export function setting(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(`${name} is not set; set it in the environment of npm run test:e2e:clerk`);
  }
  return value;
}

/** Fails with the name of the first missing setting of these users, before any page is opened. */
export function requireUsers(...users: TestUser[]): void {
  for (const user of users) {
    const [emailVar, passwordVar] = USERS[user];
    setting(emailVar);
    setting(passwordVar);
  }
}

/*
 * Clerk's documented fixed verification code for test email addresses (those with
 * "+clerk_test" in a development instance). Clerk asks for it on its "new device"
 * check after the password step. It is the code of Clerk's test mode, not a secret,
 * and works only for test addresses of a development instance.
 */
const CLERK_TEST_VERIFICATION_CODE = "424242";

/**
 * Fills the real Clerk sign-in form: identifier, continue, password, continue. When
 * Clerk then asks to verify the device ("Check your email"), it types the test code.
 * Ends on /dashboard.
 *
 * While credentials are on the sign-in form, no locator assertion (`expect`) is used:
 * a failing locator assertion records an ARIA snapshot of the whole page, which can
 * include the values typed into the form. Those steps only wait (`waitFor`,
 * `waitForURL`). If they fail, the page is replaced by about:blank and the error
 * names the user key only, never a setting value.
 */
export async function signInAs(page: Page, user: TestUser): Promise<void> {
  const [emailVar, passwordVar] = USERS[user];
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();

  const dashboard = page.getByRole("heading", { level: 1, name: "Dashboard" });
  const codeField = page.getByRole("textbox", { name: "Enter verification code" });
  try {
    await page.getByLabel(/email address|username/i).first().fill(setting(emailVar));
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByLabel("Password", { exact: true }).fill(setting(passwordVar));
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    await dashboard.or(codeField).first().waitFor({ state: "visible", timeout: 30_000 });

    if (await codeField.isVisible()) {
      await codeField.click();
      await codeField.pressSequentially(CLERK_TEST_VERIFICATION_CODE, { delay: 50 });
      // Clerk sends the code once the last digit is typed. If the instance shows a
      // Continue button instead, use it.
      const reached = await page
        .waitForURL("**/dashboard", { timeout: 10_000 })
        .then(() => true)
        .catch(() => false);
      if (!reached) {
        const next = page.getByRole("button", { name: "Continue", exact: true });
        if (await next.isVisible()) await next.click();
      }
    }
    await page.waitForURL("**/dashboard", { timeout: 30_000 });
  } catch {
    // Leave the sign-in form before failing, so nothing recorded for the failure can
    // show what was typed into it.
    await page.goto("about:blank").catch(() => {});
    throw new Error(`signInAs(${user}) did not reach /dashboard`);
  }
  await expect(dashboard).toBeVisible();
}

/** A fresh browser context, signed in as `user`, so two people never share a session. */
export async function signedInContext(
  browser: Browser,
  user: TestUser,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ colorScheme: "light" });
  const page = await context.newPage();
  await signInAs(page, user);
  return { context, page };
}

/**
 * Signs out through the account menu of the header (Clerk's user button) and waits
 * until the sign-out has finished: the account menu is gone, Clerk has left the
 * protected page, and the browser holds no Clerk session cookie any more (only cookie
 * names are read). The account menu disappears before the cookie is cleared, so
 * waiting for the menu alone lets the next request still carry the old session.
 */
export async function signOut(page: Page): Promise<void> {
  const startedOn = new URL(page.url()).pathname;
  await page.getByRole("button", { name: "Open user menu" }).click();
  const signOutControl = page
    .getByRole("menuitem", { name: "Sign out" })
    .or(page.getByRole("button", { name: "Sign out" }))
    .first();
  await signOutControl.click();
  await expect(page.getByRole("button", { name: "Open user menu" })).toHaveCount(0, { timeout: 30_000 });
  await page.waitForURL((url) => url.pathname !== startedOn, { timeout: 30_000 });
  await expect
    .poll(async () => (await page.context().cookies()).filter((cookie) => /^__session/.test(cookie.name)).length, {
      message: "the Clerk session cookie is cleared after sign-out",
      timeout: 30_000,
    })
    .toBe(0);
}

export const primaryNav = (page: Page) => page.getByRole("navigation", { name: "Primary" });

/** The page's own polite status line with this text (the first status region of the view). */
export function statusWith(page: Page, text: string | RegExp): Locator {
  return page.getByRole("main").getByRole("status").filter({ hasText: text });
}

/** A UTC calendar date `days` after today, as YYYY-MM-DD. */
export function utcDate(days: number): string {
  const now = new Date();
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
  return date.toISOString().slice(0, 10);
}

/** A tool name that is unique to this run, so reruns never meet an earlier run's rows. */
export function uniqueToolName(label: string): string {
  return `E2E ${label} ${Date.now().toString(36)}`;
}

/** Waits until a signed-in view has left its loading state. */
export async function waitForLoaded(page: Page): Promise<void> {
  const main = page.getByRole("main");
  await expect(main.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
  await expect(main.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
}

/*
 * Records whether each text appeared anywhere in the page at any moment, from the
 * first parsed node on. A loading state can be gone before a locator would see it,
 * so the page notes it itself. Call before page.goto.
 */
export async function recordTexts(page: Page, texts: string[]): Promise<void> {
  await page.addInitScript((wanted: string[]) => {
    const seen = new Set<string>();
    (window as unknown as { __seenTexts: Set<string> }).__seenTexts = seen;
    const check = () => {
      const text = document.documentElement?.textContent ?? "";
      for (const item of wanted) if (text.includes(item)) seen.add(item);
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true, characterData: true });
    check();
  }, texts);
}

export async function seenTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => [...((window as unknown as { __seenTexts?: Set<string> }).__seenTexts ?? [])]);
}

/** True when the focused element shows a focus indicator: an outline of 2 px or more, or a focus ring shadow. */
export async function hasVisibleFocus(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    const outline = style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2;
    const ring = style.boxShadow !== "" && style.boxShadow !== "none";
    return outline || ring;
  });
}

async function isFocused(target: Locator): Promise<boolean> {
  return target.evaluate((element) => element === document.activeElement).catch(() => false);
}

/**
 * Moves focus forward with Tab until `target` has it (the element that has focus now
 * counts), at most `limit` presses, and checks that it shows a focus indicator. Fails
 * if the target is never reached.
 */
export async function tabTo(page: Page, target: Locator, label: string, limit = 60): Promise<void> {
  for (let press = 0; press <= limit; press += 1) {
    if (await isFocused(target)) {
      expect(await hasVisibleFocus(target), `${label} shows a focus indicator`).toBe(true);
      return;
    }
    if (press < limit) await page.keyboard.press("Tab");
  }
  throw new Error(`${label} was not reached with the Tab key in ${limit} presses`);
}

/** A control the keyboard pass must reach; `limit` is the most Tab presses allowed to get there. */
export type KeyboardControl = { locator: Locator; label: string; limit?: number };

/**
 * The keyboard pass for one signed-in page. `open` loads the page and waits until it
 * has loaded; it is called twice, so each pass starts from the top of a fresh page.
 *
 * 1. The first Tab reaches the skip link, which comes into view with a focus
 *    indicator; Tab then reaches the primary navigation and the account menu.
 * 2. On a fresh load, Enter on the skip link moves to the main content, the next
 *    Tab lands inside <main> (when it holds anything to focus), and each of
 *    `controls` is reached, in the order given, with a focus indicator.
 */
export async function expectKeyboardPass(
  page: Page,
  open: () => Promise<void>,
  controls: KeyboardControl[],
): Promise<void> {
  const skip = page.getByRole("link", { name: "Skip to main content" });

  await open();
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  expect(await hasVisibleFocus(skip), "skip link shows a focus indicator").toBe(true);
  for (const name of ["Dashboard", "Browse tools", "My listings", "My requests", "Incoming requests"]) {
    await tabTo(page, primaryNav(page).getByRole("link", { name, exact: true }), `navigation link ${name}`);
  }
  await tabTo(page, page.getByRole("button", { name: "Open user menu" }), "account menu");

  await open();
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main-content$/);
  const mainHasFocusable = await page
    .locator("main")
    .evaluate((main) => main.querySelector("a[href], button:not([disabled]), input, select, textarea") !== null);
  if (mainHasFocusable) {
    await page.keyboard.press("Tab");
    const focusedInMain = await page.locator("main").evaluate((main) => main.contains(document.activeElement));
    expect(focusedInMain, "after the skip link, Tab moves into the main content").toBe(true);
  }
  for (const { locator, label, limit } of controls) await tabTo(page, locator, label, limit);
}

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/** axe-core with the WCAG 2.0 and 2.1 A and AA rules; names broken rules and counts, never page text. */
export async function expectNoAxeViolations(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const violations = results.violations.map(
    (violation) => `${violation.id} (${violation.impact ?? "unknown"}): ${violation.nodes.length} element(s)`,
  );
  // A scan that checked nothing proves nothing.
  expect(results.passes.length + results.violations.length, `${label}: axe checked no rules`).toBeGreaterThan(10);
  expect(violations, label).toEqual([]);
}

/** Adds a listing through the "Add a tool" form of /my-listings and waits for it in the list. */
export async function addListing(
  page: Page,
  listing: { name: string; category: string; condition: string; description?: string },
): Promise<void> {
  await page.goto("/my-listings");
  await waitForLoaded(page);
  const form = page.getByRole("form", { name: "Add a tool" });
  await form.getByRole("textbox", { name: "Name" }).fill(listing.name);
  await form.getByRole("combobox", { name: "Category" }).selectOption({ label: listing.category });
  await form.getByRole("combobox", { name: "Condition" }).selectOption({ label: listing.condition });
  if (listing.description !== undefined) {
    await form.getByRole("textbox", { name: "Short description (optional)" }).fill(listing.description);
  }
  await form.getByRole("button", { name: "Add tool" }).click();
  await expect(statusWith(page, `Added "${listing.name}".`)).toBeVisible();
  await expect(listingRow(page, listing.name)).toBeVisible();
}

/** The row of one listing in "Your listings" on /my-listings. */
export function listingRow(page: Page, name: string): Locator {
  return page
    .getByRole("list", { name: "Your listings" })
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) });
}

/** Removes one of the caller's own listings from /my-listings, with the confirmation step. */
export async function removeListing(page: Page, name: string): Promise<void> {
  await page.goto("/my-listings");
  await waitForLoaded(page);
  await page.getByRole("button", { name: `Remove ${name}`, exact: true }).click();
  const confirm = page.getByRole("group", { name: `Confirm removal of ${name}` });
  await confirm.getByRole("button", { name: "Confirm remove" }).click();
  await expect(statusWith(page, "Listing removed. Past requests are kept.")).toBeVisible();
  await expect(listingRow(page, name)).toHaveCount(0);
}

/** Opens the request form for a tool from Browse tools and sends a request for the range. */
export async function requestToBorrow(page: Page, toolName: string, startDate: string, endDate: string): Promise<void> {
  await page.goto("/tools");
  await waitForLoaded(page);
  await page.getByRole("link", { name: `Request to borrow ${toolName}`, exact: true }).click();
  await expect(page).toHaveURL(/\/tools\/[^/]+\/request$/);
  await expect(page.getByRole("heading", { level: 1, name: "Request to borrow" })).toBeVisible();
  await waitForLoaded(page);
  const form = page.getByRole("form", { name: "Request to borrow" });
  await form.getByLabel("Start date").fill(startDate);
  await form.getByLabel("End date").fill(endDate);
  await form.getByRole("button", { name: "Send request" }).click();
  await expect(statusWith(page, "Request sent.")).toBeVisible();
}

/** One request row, found by tool and dates, in a list named `listName`. */
export function requestRow(page: Page, listName: string, toolName: string, startDate: string, endDate: string): Locator {
  return page
    .getByRole("list", { name: listName, exact: true })
    .getByRole("listitem")
    .filter({ has: page.getByText(toolName, { exact: true }) })
    .filter({ hasText: `Dates: ${startDate} to ${endDate}` });
}
