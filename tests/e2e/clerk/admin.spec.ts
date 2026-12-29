import { expect, test, type Page } from "@playwright/test";

import {
  addListing,
  primaryNav,
  requestToBorrow,
  requireUsers,
  signedInContext,
  signInAs,
  statusWith,
  uniqueToolName,
  utcDate,
  waitForLoaded,
} from "./support";

/*
 * REQ-021: the admin page through the real UI. The test makes its own rows first (the
 * owner lists a tool, the user asks for it), so the three admin lists have something
 * to show whatever ran before. The admin then marks and clears the trusted-lender mark
 * of that owner (leaving it as it was found), and removes the listing; its loan stays
 * in All loans. An ordinary user is refused. The Delivery failures section is checked
 * for its heading and a settled state only: which failures exist depends on the
 * deployment's n8n settings, not on this test.
 */

async function openAdmin(page: Page) {
  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1, name: "Admin" })).toBeVisible();
  await waitForLoaded(page);
}

// Each admin list is a <section> named by its h2.
function section(page: Page, heading: string) {
  return page.getByRole("region", { name: heading, exact: true });
}

test.describe("admin, through the real UI", () => {
  test("the admin sees rows in the three lists, marks and clears a trusted lender, and removes a listing", async ({ browser }) => {
    requireUsers("owner", "user", "admin");
    test.setTimeout(300_000);
    const tool = uniqueToolName("Tile cutter");
    const range = { start: utcDate(4), end: utcDate(6) };

    const owner = await signedInContext(browser, "owner");
    const borrower = await signedInContext(browser, "user");
    const admin = await signedInContext(browser, "admin");
    try {
      await test.step("rows to show: a listing and a request on it", async () => {
        await addListing(owner.page, { name: tool, category: "Tools", condition: "Fair" });
        await requestToBorrow(borrower.page, tool, range.start, range.end);
      });

      let lenderRef = "";
      await test.step("the admin sees the three lists, each with rows", async () => {
        const page = admin.page;
        // The admin's profile row is set up by the first signed-in page that talks to Convex.
        await page.goto("/tools");
        await waitForLoaded(page);
        await expect(primaryNav(page).getByRole("link", { name: "Admin" })).toBeVisible();
        await openAdmin(page);
        for (const heading of ["Listings", "All loans", "Trusted lenders"]) {
          await expect(page.getByRole("heading", { level: 2, name: heading, exact: true })).toBeVisible();
          expect(await section(page, heading).getByRole("listitem").count(), heading).toBeGreaterThan(0);
        }
        const listing = section(page, "Listings").getByRole("listitem").filter({ has: page.getByText(tool, { exact: true }) });
        await expect(listing).toHaveCount(1);
        const match = /Lender: (Neighbour [0-9A-Z]{7})/.exec((await listing.textContent()) ?? "");
        expect(match, "the listing names its lender by a short reference").not.toBeNull();
        lenderRef = match?.[1] ?? "";

        const loan = section(page, "All loans").getByRole("listitem").filter({ has: page.getByText(tool, { exact: true }) });
        await expect(loan).toContainText(`Dates: ${range.start} to ${range.end}`);
        await expect(loan).toContainText("Status: Pending decision");
        await expect(loan).toContainText(`Lender: ${lenderRef}`);

        const failures = section(page, "Delivery failures");
        await expect(failures).toBeVisible();
        await expect(failures).not.toHaveAttribute("aria-busy", "true");
        await expect(failures.getByRole("alert")).toHaveCount(0);
        await expect(
          failures.getByText("No delivery failures.").or(failures.getByRole("heading", { level: 3, name: "Exhausted events" })),
        ).toBeVisible();
      });

      await test.step("the admin marks and clears the trusted-lender mark, leaving it as it was", async () => {
        const page = admin.page;
        const lender = section(page, "Trusted lenders")
          .getByRole("listitem")
          .filter({ has: page.getByText(lenderRef, { exact: true }) });
        await expect(lender).toHaveCount(1);
        const mark = page.getByRole("button", { name: `Mark trusted for ${lenderRef}`, exact: true });
        const clear = page.getByRole("button", { name: `Remove mark for trusted lender ${lenderRef}`, exact: true });
        const wasTrusted = (await clear.count()) > 0;

        const markOnce = async () => {
          await mark.click();
          await expect(statusWith(page, "Marked as a trusted lender.")).toBeVisible();
          await expect(lender).toContainText("Trusted lender");
          await expect(lender).not.toContainText("Not a trusted lender");
          await expect(clear).toBeVisible();
        };
        const clearOnce = async () => {
          await clear.click();
          await expect(statusWith(page, "Removed the trusted lender mark.")).toBeVisible();
          await expect(lender).toContainText("Not a trusted lender");
          await expect(mark).toBeVisible();
        };
        if (wasTrusted) {
          await clearOnce();
          await markOnce();
        } else {
          await markOnce();
          // While marked, the badge shows on the lender's listing too.
          await expect(
            section(page, "Listings").getByRole("listitem").filter({ has: page.getByText(tool, { exact: true }) }),
          ).toContainText("Trusted lender");
          await clearOnce();
        }
      });

      await test.step("the owner declines the request, then the admin removes the listing and its loan stays listed", async () => {
        await owner.page.goto("/incoming-requests");
        await waitForLoaded(owner.page);
        await owner.page
          .getByRole("button", { name: `Decline request for ${tool} from ${range.start} to ${range.end}`, exact: true })
          .click();
        await owner.page
          .getByRole("group", { name: `Confirm decline of request for ${tool} from ${range.start} to ${range.end}` })
          .getByRole("button", { name: "Confirm decline" })
          .click();
        await expect(statusWith(owner.page, "Request declined.")).toBeVisible();

        const page = admin.page;
        await openAdmin(page);
        await page.getByRole("button", { name: `Remove listing ${tool} by ${lenderRef}`, exact: true }).click();
        await page
          .getByRole("group", { name: `Confirm removal of ${tool}` })
          .getByRole("button", { name: "Confirm remove" })
          .click();
        await expect(statusWith(page, "Listing removed. Requests and loans are kept.")).toBeVisible();
        await expect(section(page, "Listings").getByText(tool, { exact: true })).toHaveCount(0);
        await expect(
          section(page, "All loans").getByRole("listitem").filter({ has: page.getByText(tool, { exact: true }) }),
        ).toContainText("Status: Declined");
      });
    } finally {
      await owner.context.close();
      await borrower.context.close();
      await admin.context.close();
    }
  });

  test("an ordinary user is refused: an alert, no admin lists and no admin actions", async ({ page }) => {
    requireUsers("user");
    await signInAs(page, "user");
    await expect(primaryNav(page).getByRole("link", { name: "Admin" })).toHaveCount(0);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1, name: "Admin" })).toBeVisible();
    const main = page.getByRole("main");
    await expect(main.getByRole("alert")).toHaveText("You are not allowed to use the admin tools.");
    await expect(main.getByRole("heading", { level: 2 })).toHaveCount(0);
    await expect(main.getByRole("list")).toHaveCount(0);
    await expect(main.getByRole("button")).toHaveCount(0);
  });
});
