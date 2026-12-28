import { expect, test, type Page } from "@playwright/test";

/*
 * REQ-044: labels on form controls and status announcements, for what renders signed
 * out. The public page and the sign-in notice hold no form controls today, so the
 * label check guards the day one is added: every control a visitor can reach must have
 * an accessible name. Status text is checked in the live regions a screen reader
 * announces (role "status" for waiting and results, role "alert" for failures).
 * Form labels and action results of the signed-in pages are covered by their view unit
 * tests (tests/unit) and by the live checks in docs/features/TASK-QUALITY.md.
 */

const CONTROLS = "input:not([type=hidden]), select, textarea, button, [role=button], [role=textbox], [role=combobox]";

// The accessible name of every control in <main>, from the browser's own accessibility tree rules
// that matter here: a label, aria-label, aria-labelledby or the visible text of a button.
async function unnamedControls(page: Page): Promise<number> {
  return page.locator("main").evaluate((main, selector) => {
    let missing = 0;
    for (const control of Array.from(main.querySelectorAll(selector))) {
      const element = control as HTMLElement;
      const labelledBy = (element.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join("")
        .trim();
      // `labels` exists on inputs, selects and text areas; on a button or a role it is undefined.
      const labels: HTMLLabelElement[] = Array.from((element as HTMLInputElement).labels ?? []);
      const labelText = labels.map((label) => label.textContent ?? "").join("").trim();
      const name =
        (element.getAttribute("aria-label") ?? "").trim() ||
        labelledBy ||
        labelText ||
        (element.tagName === "BUTTON" ? (element.textContent ?? "").trim() : "") ||
        (element.getAttribute("title") ?? "").trim();
      if (name === "") missing += 1;
    }
    return missing;
  }, CONTROLS);
}

for (const route of ["/", "/sign-in"]) {
  test.describe(`${route}`, () => {
    test("every form control and button has an accessible name", async ({ page }) => {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await unnamedControls(page)).toBe(0);
    });

    test("every link has text a person can follow", async ({ page }) => {
      await page.goto(route);
      const links = page.getByRole("link");
      const count = await links.count();
      expect(count).toBeGreaterThan(0);
      for (let index = 0; index < count; index += 1) {
        const text = ((await links.nth(index).innerText()) || (await links.nth(index).getAttribute("aria-label")) || "").trim();
        expect(text, `link ${index} of ${route}`).not.toBe("");
        expect(text.toLowerCase(), `link ${index} of ${route}`).not.toMatch(/^(click here|here|link|read more)$/);
      }
    });
  });
}

test.describe("status announcements", () => {
  test("the public list says it is unavailable in a polite status, not an alert", async ({ page }) => {
    await page.goto("/");
    const section = page.getByRole("region", { name: "Currently available tools" });
    const status = section.getByRole("status");
    await expect(status).toHaveCount(1);
    await expect(status).not.toBeEmpty();
    await expect(section.getByRole("alert")).toHaveCount(0);
  });

  test("the sign-in notice is an alert with text, and the page has no empty live region of its own", async ({ page }) => {
    await page.goto("/sign-in");
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toHaveCount(1);
    await expect(alert).not.toBeEmpty();
    await expect(page.getByRole("main").getByRole("status")).toHaveCount(0);
  });

  test("status is carried by words, not by colour alone", async ({ page }) => {
    await page.goto("/");
    const status = page.getByRole("region", { name: "Currently available tools" }).getByRole("status");
    const colours = await status.evaluate((element) => {
      const computed = getComputedStyle(element);
      return { text: (element.textContent ?? "").trim(), color: computed.color, background: computed.backgroundColor };
    });
    // The message is in the text; it is not styled differently from the surrounding text.
    expect(colours.text.length).toBeGreaterThan(10);
    const body = await page.locator("body").evaluate((element) => getComputedStyle(element).color);
    expect(colours.color).toBe(body);
  });

  test("a failed load announces itself without exposing technical detail", async ({ page }) => {
    await page.goto("/sign-in");
    const text = (await page.getByRole("main").getByRole("alert").innerText()).toLowerCase();
    for (const word of ["error:", "exception", "stack", "undefined", "null", "clerk", "convex", "token"]) {
      expect(text, word).not.toContain(word);
    }
  });
});

test.describe("live regions are present from the first render", () => {
  test("the status region on the public page is in the server-sent HTML, so it is announced on load", async ({ request }) => {
    const response = await request.get("/");
    const html = await response.text();
    expect(html).toMatch(/role="status"/);
  });

  test("the sign-in alert is in the server-sent HTML", async ({ request }) => {
    const response = await request.get("/sign-in");
    const html = await response.text();
    expect(html).toMatch(/role="alert"/);
  });
});
