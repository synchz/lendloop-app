import { expect, test, type Page } from "@playwright/test";

import { saveEvidence, treePass, watchCspViolations } from "../../accessibility/support";

import { USERS, addListing, removeListing, requireUsers, signInAs, uniqueToolName, waitForLoaded } from "./support";

/*
 * Scripted accessibility tree pass on the signed-in pages, with the real sign-in
 * (see tests/accessibility/support.ts for the checks). The tree is taken only after sign-in, on app
 * pages, so nothing typed into the sign-in form is on the page; the test users'
 * email addresses are redacted from the saved text all the same. With
 * LENDLOOP_A11Y_EVIDENCE_DIR set, each page's tree and results are written there.
 */

function emails(): string[] {
  return Object.values(USERS).map(([emailVar]) => process.env[emailVar] ?? "");
}

async function passOn(page: Page, path: string, heading: string, label: string, file: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  await waitForLoaded(page);
  const result = await treePass(page, label, { signedIn: true, redact: emails() });
  saveEvidence(result, file);
  for (const check of result.checks) expect(check.ok, `${path}: ${check.name}: ${check.detail}`).toBe(true);
}

test.describe("the Content Security Policy during the real sign-in", () => {
  test("Clerk's sign-in form, its checks and the redirect to the dashboard report no CSP violation", async ({ page }) => {
    requireUsers("user");
    // Collected in the test process, so the list survives the navigations of the sign-in.
    // A CSP message names the blocked address and directive only, never a typed value.
    const messages: string[] = [];
    page.on("console", (message) => {
      if (/Content Security Policy/i.test(message.text())) messages.push(message.text());
    });
    await signInAs(page, "user");
    await waitForLoaded(page);
    expect(messages).toEqual([]);
  });
});

test.describe("accessibility tree pass on the signed-in pages", () => {
  test("an ordinary user's pages", async ({ page }) => {
    requireUsers("user");
    await watchCspViolations(page);
    await signInAs(page, "user");
    for (const [path, heading, file] of [
      ["/dashboard", "Dashboard", "signed-in-dashboard.txt"],
      ["/tools", "Browse tools", "signed-in-browse-tools.txt"],
      ["/my-listings", "My listings", "signed-in-my-listings.txt"],
      ["/my-requests", "My requests", "signed-in-my-requests.txt"],
      ["/incoming-requests", "Incoming requests", "signed-in-incoming-requests.txt"],
      ["/admin", "Admin", "signed-in-admin-refused.txt"],
    ] as const) {
      await passOn(page, path, heading, `${path} (ordinary user)`, file);
    }
  });

  test("the request form on another neighbour's tool", async ({ browser }) => {
    requireUsers("user", "owner");
    const tool = uniqueToolName("Tree pass");
    const ownerContext = await browser.newContext();
    const owner = await ownerContext.newPage();
    try {
      await signInAs(owner, "owner");
      await addListing(owner, { name: tool, category: "Tools", condition: "Good" });
      const borrowerContext = await browser.newContext();
      const page = await borrowerContext.newPage();
      try {
        await watchCspViolations(page);
        await signInAs(page, "user");
        await page.goto("/tools");
        await waitForLoaded(page);
        await page.getByRole("link", { name: `Request to borrow ${tool}`, exact: true }).click();
        await expect(page.getByRole("heading", { level: 1, name: "Request to borrow" })).toBeVisible();
        // Load the form as a fresh page, so the Tab order starts at the top, not at the link clicked.
        await page.reload();
        await expect(page.getByRole("heading", { level: 1, name: "Request to borrow" })).toBeVisible();
        await waitForLoaded(page);
        const result = await treePass(page, "/tools/<id>/request (ordinary user)", { signedIn: true, redact: emails() });
        saveEvidence(result, "signed-in-request-form.txt");
        for (const check of result.checks) expect(check.ok, `${check.name}: ${check.detail}`).toBe(true);
      } finally {
        await borrowerContext.close();
      }
    } finally {
      await removeListing(owner, tool).catch(() => undefined);
      await ownerContext.close();
    }
  });

  test("the admin page", async ({ page }) => {
    requireUsers("admin");
    await watchCspViolations(page);
    await signInAs(page, "admin");
    await passOn(page, "/admin", "Admin", "/admin (admin)", "signed-in-admin.txt");
  });
});
