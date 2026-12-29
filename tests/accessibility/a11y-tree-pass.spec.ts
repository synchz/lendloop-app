import { expect, test } from "@playwright/test";

import { PROTECTED_ROUTES } from "../e2e/support";

import { saveEvidence, treePass, watchCspViolations } from "./support";

/*
 * Scripted accessibility tree pass on every page reachable without signing in: the
 * public page, the sign-in page and the redirect of each protected route (which ends
 * on the sign-in page). See tree-pass.ts for the checks. With
 * LENDLOOP_A11Y_EVIDENCE_DIR set, each page's tree and results are written there.
 */

const PAGES: { path: string; label: string; file: string }[] = [
  { path: "/", label: "Public page (/)", file: "signed-out-public.txt" },
  { path: "/sign-in", label: "Sign-in page (/sign-in)", file: "signed-out-sign-in.txt" },
  ...PROTECTED_ROUTES.map((path) => ({
    path,
    label: `Protected route ${path}, signed out (redirected)`,
    file: `signed-out-redirect-${path.slice(1)}.txt`,
  })),
];

for (const { path, label, file } of PAGES) {
  test(`tree pass: ${label}`, async ({ page }) => {
    await watchCspViolations(page);
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    if (path !== "/" && path !== "/sign-in") await expect(page).toHaveURL(/\/sign-in$/);
    // The public list has settled (loaded, empty, unavailable or error) before the tree is taken.
    await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
    const result = await treePass(page, label, { signedIn: false });
    saveEvidence(result, file);
    for (const check of result.checks) expect(check.ok, `${check.name}: ${check.detail}`).toBe(true);
  });
}
