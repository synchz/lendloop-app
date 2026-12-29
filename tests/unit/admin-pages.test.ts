import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { anyApi, getFunctionName } from "convex/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs", () => ({
  UserButton: () => null,
  useAuth: () => ({}),
}));

import AdminPage, { dynamic as adminDynamic } from "../../app/(app)/admin/page";
import { AppShell } from "../../components/layout/app-shell";
import { PROTECTED_PATH_PREFIXES, isProtectedPath } from "../../lib/auth-config";

/*
 * The admin route (REQ-021-AC1/AC5). Live signed-in browser journeys, with a real
 * admin and an ordinary user at the Clerk gate, are deferred. These tests cover
 * routing, keyless rendering, navigation, that the client calls only functions
 * the server exports and that it sends no role, trusted or owner field.
 */

const root = resolve(__dirname, "../..");

afterEach(() => {
  vi.unstubAllEnvs();
});

function clearKeys() {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "");
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
  vi.stubEnv("CLERK_SECRET_KEY", "");
}

describe("the page renders without Clerk or Convex keys", () => {
  it("shows a notice on /admin instead of crashing", () => {
    clearKeys();
    const html = renderToStaticMarkup(createElement(AdminPage));
    expect(html).toMatch(/<h1[^>]*>Admin<\/h1>/);
    expect(html).toContain("can&#x27;t be shown right now");
    expect(html).not.toMatch(/<button/);
  });

  it("treats an invalid Convex URL as unavailable", () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "not a url");
    expect(renderToStaticMarkup(createElement(AdminPage))).toContain("can&#x27;t be shown right now");
  });

  it("is rendered per request, never prerendered", () => {
    expect(adminDynamic).toBe("force-dynamic");
  });
});

describe("REQ-021-AC5: /admin is protected", () => {
  it("is listed as a protected path prefix", () => {
    expect(PROTECTED_PATH_PREFIXES).toContain("/admin");
  });

  it.each(["/admin", "/admin/", "/admin/anything", "/Admin", "/%61dmin", "/ADMIN/x"])(
    "treats %s as protected",
    (path) => {
      expect(isProtectedPath(path)).toBe(true);
    },
  );

  it.each(["/administrator", "/admins", "/sign-in", "/"])("leaves %s as it was", (path) => {
    expect(isProtectedPath(path)).toBe(false);
  });

  it("keeps every earlier protected path", () => {
    for (const path of ["/dashboard", "/tools", "/my-listings", "/my-requests", "/incoming-requests"]) {
      expect(PROTECTED_PATH_PREFIXES).toContain(path);
    }
  });

  it("lives under the protected app route group", () => {
    expect(readFileSync(resolve(root, "app/(app)/admin/page.tsx"), "utf8").length).toBeGreaterThan(0);
  });
});

describe("navigation", () => {
  it("keeps the existing links and adds no admin link to the markup a visitor first receives", () => {
    clearKeys();
    const html = renderToStaticMarkup(createElement(AppShell, null, "content"));
    for (const href of ["/dashboard", "/tools", "/my-listings", "/my-requests", "/incoming-requests"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toMatch(/Admin/);
  });

  it("decides whether to show the admin link only from the server's answer", () => {
    const source = readFileSync(resolve(root, "features/admin/admin-nav-link.tsx"), "utf8");
    expect(source).toMatch(/isAdminRef/);
    expect(source).toMatch(/isAdmin === true/);
    expect(source).not.toMatch(/publicMetadata|sessionClaims|user\.role|\.orgRole/);
  });
});

describe("client function references match the server exports", () => {
  const expected = new Map([
    ["admin:isAdmin", anyApi.admin.isAdmin],
    ["admin:listListings", anyApi.admin.listListings],
    ["admin:listLoans", anyApi.admin.listLoans],
    ["admin:listLenders", anyApi.admin.listLenders],
    ["admin:listDeliveryFailures", anyApi.admin.listDeliveryFailures],
    ["admin:removeListing", anyApi.admin.removeListing],
    ["admin:markTrusted", anyApi.admin.markTrusted],
    ["admin:unmarkTrusted", anyApi.admin.unmarkTrusted],
  ]);

  const clientFiles = ["features/admin/references.ts"];

  it("the API paths resolve to the names the client uses", () => {
    for (const [name, reference] of expected) expect(getFunctionName(reference)).toBe(name);
  });

  it("every client reference names a real function, and every admin function is used", () => {
    const names: string[] = [];
    for (const file of clientFiles) {
      const source = readFileSync(resolve(root, file), "utf8");
      for (const match of source.matchAll(/makeFunctionReference<[\s\S]*?>\(\s*"([^"]+)"/g)) names.push(match[1]);
    }
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect([...expected.keys()], name).toContain(name);
    expect(new Set(names)).toEqual(new Set(expected.keys()));
  });

  it("the admin client never sends a role, admin, trusted or owner field", () => {
    for (const file of [
      "features/admin/references.ts",
      "features/admin/admin-view.tsx",
      "features/admin/admin-page.tsx",
      "features/admin/admin-nav-link.tsx",
      "features/admin/delivery-failures.tsx",
    ]) {
      const source = readFileSync(resolve(root, file), "utf8");
      expect(source, file).not.toMatch(/\brole:|\bisAdmin:\s*(true|false)|\btrusted:|\btrustedLender:\s*(true|false)\b|\bownerId\b|\bstatus:\s*"|Date\.now|new Date/);
    }
  });

  it("sends only an id with each action", () => {
    const source = readFileSync(resolve(root, "features/admin/admin-page.tsx"), "utf8");
    expect(source).toMatch(/removeListing\(\{ toolId: id \}\)/);
    expect(source).toMatch(/markTrusted\(\{ userId: id \}\)/);
    expect(source).toMatch(/unmarkTrusted\(\{ userId: id \}\)/);
  });
});

describe("REQ-021-AC4: the badge is not used outside authenticated views", () => {
  it.each([
    "app/(public)/page.tsx",
    "features/tools/public/public-tools.tsx",
    "features/tools/public/public-tools-view.tsx",
    "convex/publicTools.ts",
    "features/tools/tool-list-view.tsx",
    "features/tools/tools-board.tsx",
    "features/tools/my-listings-view.tsx",
    "features/requests/request-summary.tsx",
  ])("%s does not mention a trusted lender", (file) => {
    expect(readFileSync(resolve(root, file), "utf8")).not.toMatch(/trusted/i);
  });
});
