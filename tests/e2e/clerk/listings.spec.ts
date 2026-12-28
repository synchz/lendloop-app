import { expect, test } from "@playwright/test";

import {
  addListing,
  listingRow,
  recordTexts,
  removeListing,
  requireUsers,
  seenTexts,
  signInAs,
  statusWith,
  uniqueToolName,
  waitForLoaded,
} from "./support";

/*
 * REQ-011, REQ-012, REQ-013: an owner manages their own listings through the real UI,
 * and discovery filters by category. Signed in as the owner test user. Each run uses
 * tool names with a timestamp, so reruns never meet an earlier run's rows, and each
 * test removes what it added.
 */

test.describe("listings, through the real UI", () => {
  test.beforeEach(() => requireUsers("owner"));

  test("My listings shows its loading state first, then the list or the empty state", async ({ page }) => {
    await signInAs(page, "owner");
    await recordTexts(page, ["Loading your listings…"]);
    await page.goto("/my-listings");
    await expect(page.getByRole("heading", { level: 1, name: "My listings" })).toBeVisible();
    await waitForLoaded(page);
    expect(await seenTexts(page)).toContain("Loading your listings…");
    const list = page.getByRole("list", { name: "Your listings" });
    const empty = statusWith(page, "You have no listings yet. Add a tool above to share it.");
    await expect(list.or(empty).first()).toBeVisible();
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  });

  test("the owner adds a listing, sees it in My listings and Browse tools, edits it and removes it", async ({ page }) => {
    const name = uniqueToolName("Hedge trimmer");
    const edited = `${name} edited`;
    await signInAs(page, "owner");

    await test.step("add", async () => {
      await addListing(page, { name, category: "Garden", condition: "Good", description: "Synthetic test listing." });
      const row = listingRow(page, name);
      await expect(row).toContainText("Category: Garden");
      await expect(row).toContainText("Condition: Good");
      await expect(row).toContainText("Available today");
      await expect(row.getByRole("button", { name: `Edit ${name}`, exact: true })).toBeEnabled();
      await expect(row.getByRole("button", { name: `Remove ${name}`, exact: true })).toBeEnabled();
    });

    await test.step("it is listed in Browse tools, without a request link for its own owner", async () => {
      await page.goto("/tools");
      await waitForLoaded(page);
      const tools = page.getByRole("list", { name: "Tools" });
      await expect(tools.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) })).toHaveCount(1);
      await expect(page.getByRole("link", { name: `Request to borrow ${name}`, exact: true })).toHaveCount(0);
    });

    await test.step("edit", async () => {
      await page.goto("/my-listings");
      await waitForLoaded(page);
      await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
      const form = page.getByRole("form", { name: "Edit listing" });
      await expect(form.getByRole("textbox", { name: "Name" })).toHaveValue(name);
      await form.getByRole("textbox", { name: "Name" }).fill(edited);
      await form.getByRole("combobox", { name: "Condition" }).selectOption({ label: "Fair" });
      await form.getByRole("button", { name: "Save changes" }).click();
      await expect(statusWith(page, `Saved changes to "${edited}".`)).toBeVisible();
      await expect(page.getByRole("form", { name: "Edit listing" })).toHaveCount(0);
      await expect(listingRow(page, edited)).toContainText("Condition: Fair");
      await expect(listingRow(page, name)).toHaveCount(0);
    });

    await test.step("remove", async () => {
      await removeListing(page, edited);
      await page.goto("/tools");
      await waitForLoaded(page);
      await expect(page.getByText(edited, { exact: true })).toHaveCount(0);
    });
  });

  test("the category filter of Browse tools narrows the list and says how many are shown", async ({ page }) => {
    test.setTimeout(180_000);
    const garden = uniqueToolName("Rake");
    const kitchen = uniqueToolName("Stand mixer");
    await signInAs(page, "owner");
    await addListing(page, { name: garden, category: "Garden", condition: "Good" });
    await addListing(page, { name: kitchen, category: "Kitchen", condition: "New" });

    await page.goto("/tools");
    await waitForLoaded(page);
    const filter = page.getByRole("combobox", { name: "Category" });
    const tools = page.getByRole("list", { name: "Tools" });
    const items = tools.getByRole("listitem");
    await expect(filter).toHaveValue("");
    await expect(filter.getByRole("option", { name: "All categories" })).toHaveCount(1);
    await expect(page.getByText(garden, { exact: true })).toBeVisible();
    await expect(page.getByText(kitchen, { exact: true })).toBeVisible();
    const allCount = await items.count();

    for (const { label, mine, other } of [
      { label: "Garden", mine: garden, other: kitchen },
      { label: "Kitchen", mine: kitchen, other: garden },
    ]) {
      await filter.selectOption({ label });
      await expect(page.getByText(other, { exact: true })).toHaveCount(0);
      await expect(page.getByText(mine, { exact: true })).toBeVisible();
      const count = await items.count();
      expect(count, label).toBeGreaterThan(0);
      expect(count, label).toBeLessThan(allCount);
      await expect(statusWith(page, `${count} ${count === 1 ? "tool" : "tools"} shown.`)).toBeVisible();
      for (let index = 0; index < count; index += 1) {
        await expect(items.nth(index), `${label} row ${index}`).toContainText(`Category: ${label}`);
      }
    }

    await filter.selectOption({ label: "All categories" });
    await expect(page.getByText(garden, { exact: true })).toBeVisible();
    await expect(page.getByText(kitchen, { exact: true })).toBeVisible();
    await expect(items).toHaveCount(allCount);

    await removeListing(page, garden);
    await removeListing(page, kitchen);
  });
});
