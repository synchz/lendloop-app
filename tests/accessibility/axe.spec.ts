import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/*
 * REQ-044: axe-core on every route a visitor can reach with no keys and no session.
 * Only the WCAG 2.0 and 2.1 level A and AA rules are applied, so a failure is a
 * conformance failure, not a best-practice note. A protected route is scanned where it
 * ends, which is the sign-in page. The signed-in pages cannot be reached without real
 * Clerk users; they are covered by the unit tests of their views and by the manual
 * and live checks listed in docs/features/TASK-QUALITY.md.
 */

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const PROTECTED = ["/dashboard", "/tools", "/my-listings", "/my-requests", "/incoming-requests", "/admin"];

// Names the broken rules and how many elements, never the page text.
async function scan(page: Page): Promise<{ violations: string[]; rulesChecked: number }> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return {
    violations: results.violations.map(
      (violation) => `${violation.id} (${violation.impact ?? "unknown"}): ${violation.nodes.length} element(s)`,
    ),
    rulesChecked: results.passes.length + results.violations.length,
  };
}

async function expectNoViolations(page: Page, label: string) {
  const { violations, rulesChecked } = await scan(page);
  // A scan that checked nothing proves nothing.
  expect(rulesChecked, `${label}: axe checked no rules`).toBeGreaterThan(10);
  expect(violations, label).toEqual([]);
}

test.describe("axe on the routes a visitor can reach", () => {
  test("/ has no WCAG A or AA violations", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "LendLoop" })).toBeVisible();
    await expectNoViolations(page, "/");
  });

  test("/sign-in has no WCAG A or AA violations", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
    await expectNoViolations(page, "/sign-in");
  });

  for (const route of PROTECTED) {
    test(`${route} ends on the sign-in page, which has no violations`, async ({ page }) => {
      await page.goto(route);
      await expect(page).toHaveURL(/\/sign-in$/);
      await expectNoViolations(page, `${route} -> /sign-in`);
    });
  }

  test("the skip link has no violations while it has focus", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
    await expectNoViolations(page, "/ with the skip link focused");
  });

  test("the sign-in link has no violations while it has focus", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Sign in to lend or borrow" })).toBeFocused();
    await expectNoViolations(page, "/ with the sign-in link focused");
  });
});

test.describe("axe in the dark colour scheme", () => {
  test.use({ colorScheme: "dark" });

  for (const route of ["/", "/sign-in"]) {
    test(`${route} keeps its contrast`, async ({ page }) => {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoViolations(page, `${route} (dark)`);
    });
  }
});

test.describe("axe at a narrow width", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  for (const route of ["/", "/sign-in"]) {
    test(`${route} at 360 px`, async ({ page }) => {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoViolations(page, `${route} (360 px)`);
    });
  }
});

test.describe("axe with reduced motion requested", () => {
  test.use({ reducedMotion: "reduce" });

  test("/ has no violations and still shows its content", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "LendLoop" })).toBeVisible();
    await expectNoViolations(page, "/ (reduced motion)");
  });
});
