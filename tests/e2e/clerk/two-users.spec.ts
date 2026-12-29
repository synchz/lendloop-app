import { expect, test } from "@playwright/test";

import {
  addListing,
  listingRow,
  removeListing,
  requestRow,
  requestToBorrow,
  requireUsers,
  signedInContext,
  statusWith,
  uniqueToolName,
  utcDate,
  waitForLoaded,
} from "./support";

/*
 * REQ-014, REQ-015, REQ-016, REQ-017: two ordinary users in separate browser contexts.
 * The owner lists a tool; the borrower asks for it through the request form; the owner
 * approves the first request and declines a second; the borrower marks the loan
 * returned; both scoped views show the right statuses, and neither shows the other
 * person's side. The tool name carries a timestamp and the dates are a few days ahead
 * in UTC, so reruns do not collide. Both users must be set: a missing owner or user
 * setting fails the test with the setting's name.
 */

test.describe("two users: request, approve, decline and return", () => {
  test.beforeEach(() => requireUsers("owner", "user"));

  test("the borrower requests, the owner decides, the loan is returned and both views agree", async ({ browser }) => {
    test.setTimeout(300_000);
    const tool = uniqueToolName("Cordless drill");
    const first = { start: utcDate(3), end: utcDate(5) };
    const second = { start: utcDate(10), end: utcDate(12) };
    const approveName = (range: { start: string; end: string }) =>
      `Approve request for ${tool} from ${range.start} to ${range.end}`;
    const declineName = (range: { start: string; end: string }) =>
      `Decline request for ${tool} from ${range.start} to ${range.end}`;
    const returnName = `Mark returned: ${tool}, ${first.start} to ${first.end}`;

    const owner = await signedInContext(browser, "owner");
    const borrower = await signedInContext(browser, "user");
    try {
      await test.step("the owner lists a tool", async () => {
        await addListing(owner.page, { name: tool, category: "Tools", condition: "Good" });
      });

      await test.step("the borrower asks to borrow it through the request form", async () => {
        await requestToBorrow(borrower.page, tool, first.start, first.end);
      });

      await test.step("the listing is locked while the request is open", async () => {
        await owner.page.goto("/my-listings");
        await waitForLoaded(owner.page);
        const row = listingRow(owner.page, tool);
        await expect(row).toContainText(
          "This listing has pending or approved requests, so it can't be edited or removed yet.",
        );
        await expect(row.getByRole("button", { name: `Edit ${tool}`, exact: true })).toBeDisabled();
        await expect(row.getByRole("button", { name: `Remove ${tool}`, exact: true })).toBeDisabled();
      });

      await test.step("the owner sees it in Incoming requests and approves it", async () => {
        const page = owner.page;
        await page.goto("/incoming-requests");
        await waitForLoaded(page);
        const row = requestRow(page, "Incoming requests", tool, first.start, first.end);
        await expect(row).toContainText("Status: Pending decision");
        await expect(row).toContainText(/Requested by Neighbour /);
        await page.getByRole("button", { name: approveName(first), exact: true }).click();
        await expect(statusWith(page, "Request approved.")).toBeVisible();
        await expect(row).toContainText("Status: Approved");
        await expect(page.getByRole("button", { name: approveName(first), exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: returnName, exact: true })).toBeVisible();
      });

      await test.step("the borrower asks again for later dates, and the owner declines", async () => {
        await requestToBorrow(borrower.page, tool, second.start, second.end);
        const page = owner.page;
        await page.goto("/incoming-requests");
        await waitForLoaded(page);
        await page.getByRole("button", { name: declineName(second), exact: true }).click();
        // Declining is final, so it asks first; focus moves to the confirmation.
        const confirmDecline = page.getByRole("group", {
          name: `Confirm decline of request for ${tool} from ${second.start} to ${second.end}`,
        });
        await expect(confirmDecline).toBeFocused();
        await confirmDecline.getByRole("button", { name: "Confirm decline" }).click();
        await expect(statusWith(page, "Request declined.")).toBeVisible();
        const declinedRow = requestRow(page, "Incoming requests", tool, second.start, second.end);
        await expect(declinedRow).toContainText("Status: Declined");
        // The Decline button is gone with the change, so focus moves to the updated card.
        await expect(declinedRow).toBeFocused();
        await expect(page.getByRole("button", { name: declineName(second), exact: true })).toHaveCount(0);
      });

      await test.step("the borrower sees both outcomes and marks the loan returned", async () => {
        const page = borrower.page;
        await page.goto("/my-requests");
        await waitForLoaded(page);
        const approved = requestRow(page, "My requests", tool, first.start, first.end);
        const declined = requestRow(page, "My requests", tool, second.start, second.end);
        await expect(approved).toContainText("Status: Approved");
        await expect(declined).toContainText("Status: Declined");
        await expect(declined.getByRole("button")).toHaveCount(0);
        // Cancel first: the loan stays approved and focus goes back to Mark returned.
        await page.getByRole("button", { name: returnName, exact: true }).click();
        const confirmReturn = page.getByRole("group", { name: `Confirm return of ${tool}, ${first.start} to ${first.end}` });
        await expect(confirmReturn).toBeFocused();
        await confirmReturn.getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByRole("button", { name: returnName, exact: true })).toBeFocused();
        await expect(approved).toContainText("Status: Approved");
        await page.getByRole("button", { name: returnName, exact: true }).click();
        await confirmReturn.getByRole("button", { name: "Confirm return" }).click();
        await expect(statusWith(page, "Marked as returned.")).toBeVisible();
        await expect(approved).toContainText("Status: Returned");
        await expect(approved).toBeFocused();
        await expect(page.getByRole("button", { name: returnName, exact: true })).toHaveCount(0);
      });

      await test.step("the owner's Incoming requests shows the same statuses and offers nothing more", async () => {
        const page = owner.page;
        await page.goto("/incoming-requests");
        await waitForLoaded(page);
        await expect(requestRow(page, "Incoming requests", tool, first.start, first.end)).toContainText(
          "Status: Returned",
        );
        await expect(requestRow(page, "Incoming requests", tool, second.start, second.end)).toContainText(
          "Status: Declined",
        );
        for (const name of [approveName(first), declineName(first), approveName(second), declineName(second), returnName]) {
          await expect(page.getByRole("button", { name, exact: true }), name).toHaveCount(0);
        }
      });

      await test.step("each view is scoped to its own side", async () => {
        // The owner did not ask to borrow the tool; the borrower does not own it.
        await owner.page.goto("/my-requests");
        await waitForLoaded(owner.page);
        await expect(owner.page.getByRole("main").getByText(tool, { exact: true })).toHaveCount(0);
        await borrower.page.goto("/incoming-requests");
        await waitForLoaded(borrower.page);
        await expect(borrower.page.getByRole("main").getByText(tool, { exact: true })).toHaveCount(0);
      });

      await test.step("with nothing open, the owner can remove the listing again", async () => {
        await owner.page.goto("/my-listings");
        await waitForLoaded(owner.page);
        await expect(listingRow(owner.page, tool).getByRole("button", { name: `Remove ${tool}`, exact: true })).toBeEnabled();
        await removeListing(owner.page, tool);
      });
    } finally {
      await owner.context.close();
      await borrower.context.close();
    }
  });
});
