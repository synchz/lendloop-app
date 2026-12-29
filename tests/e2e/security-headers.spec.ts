import { expect, test } from "@playwright/test";

import { watchCspViolations } from "../accessibility/support";

import { PROTECTED_ROUTES, PUBLIC_ROUTES } from "./support";

/*
 * The response headers of the built app (lib/security-headers.ts, applied in
 * next.config.ts), on the public routes and on the redirect of each protected
 * route, and no Content Security Policy violation while the public pages load.
 * This run is keyless, so the policy names no Clerk or Convex host; the signed-in
 * journeys (npm run test:e2e:clerk) load Clerk and Convex under the same policy.
 */

const FIXED = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

for (const path of [...PUBLIC_ROUTES, ...PROTECTED_ROUTES]) {
  test(`security headers on ${path}`, async ({ request }) => {
    const response = await request.get(path, { maxRedirects: 0 });
    const headers = response.headers();
    for (const [name, value] of Object.entries(FIXED)) expect(headers[name], name).toBe(value);
    const policy = headers["content-security-policy"] ?? "";
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).not.toContain("'unsafe-eval'");
  });
}

for (const path of PUBLIC_ROUTES) {
  test(`no CSP violation while ${path} loads`, async ({ page }) => {
    await watchCspViolations(page);
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)).toEqual([]);
  });
}
