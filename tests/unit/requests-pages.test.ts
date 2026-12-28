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

import DashboardPage from "../../app/(app)/dashboard/page";
import IncomingRequestsPage, { dynamic as incomingDynamic } from "../../app/(app)/incoming-requests/page";
import MyRequestsPage, { dynamic as myRequestsDynamic } from "../../app/(app)/my-requests/page";
import RequestToolPage, { dynamic as requestDynamic } from "../../app/(app)/tools/[toolId]/request/page";
import { AppShell } from "../../components/layout/app-shell";
import { isProtectedPath } from "../../lib/auth-config";

/*
 * Routes for the borrow lifecycle (REQ-013, REQ-018, REQ-019, REQ-022-AC1/AC3).
 * Live signed-in browser journeys are deferred; these tests cover routing,
 * keyless rendering, navigation and that the client calls only functions the
 * server exports and sends only the fields the server accepts.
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

async function renderRequestPage(toolId: string): Promise<string> {
  const element = await RequestToolPage({ params: Promise.resolve({ toolId }) });
  return renderToStaticMarkup(element);
}

describe("pages render without Clerk or Convex keys", () => {
  it("shows a notice on /my-requests instead of crashing", () => {
    clearKeys();
    const html = renderToStaticMarkup(createElement(MyRequestsPage));
    expect(html).toMatch(/<h1[^>]*>My requests<\/h1>/);
    expect(html).toContain("can&#x27;t be shown right now");
  });

  it("shows a notice on /incoming-requests instead of crashing", () => {
    clearKeys();
    const html = renderToStaticMarkup(createElement(IncomingRequestsPage));
    expect(html).toMatch(/<h1[^>]*>Incoming requests<\/h1>/);
    expect(html).toContain("can&#x27;t be shown right now");
  });

  it("shows a notice on the request form instead of crashing", async () => {
    clearKeys();
    const html = await renderRequestPage("tools_synthetic_1");
    expect(html).toMatch(/<h1[^>]*>Request to borrow<\/h1>/);
    expect(html).toContain("can&#x27;t be shown right now");
    expect(html).not.toMatch(/<form/);
  });

  it("treats an invalid Convex URL as unavailable", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "not a url");
    expect(renderToStaticMarkup(createElement(MyRequestsPage))).toContain("can&#x27;t be shown right now");
    expect(renderToStaticMarkup(createElement(IncomingRequestsPage))).toContain("can&#x27;t be shown right now");
    expect(await renderRequestPage("x")).toContain("can&#x27;t be shown right now");
  });

  it("is rendered per request, never prerendered", () => {
    expect(myRequestsDynamic).toBe("force-dynamic");
    expect(incomingDynamic).toBe("force-dynamic");
    expect(requestDynamic).toBe("force-dynamic");
  });

  it("does not echo a hostile tool id from the address into the page", async () => {
    clearKeys();
    const html = await renderRequestPage("<script>alert(1)</script>");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("alert(1)");
  });
});

describe("REQ-022-AC1/AC3: the routes are protected", () => {
  it.each([
    "/my-requests",
    "/my-requests/",
    "/incoming-requests",
    "/incoming-requests/x",
    "/My-Requests",
    "/%6Dy-requests",
    "/incoming%2Drequests",
    "/tools/tools_synthetic_1/request",
  ])("treats %s as protected", (path) => {
    expect(isProtectedPath(path)).toBe(true);
  });

  it.each(["/my-requests-public", "/incoming-requestsx", "/requests"])("leaves %s unprotected", (path) => {
    expect(isProtectedPath(path)).toBe(false);
  });

  it("lives under the protected app route group", () => {
    for (const file of [
      "app/(app)/my-requests/page.tsx",
      "app/(app)/incoming-requests/page.tsx",
      "app/(app)/tools/[toolId]/request/page.tsx",
    ]) {
      expect(readFileSync(resolve(root, file), "utf8").length).toBeGreaterThan(0);
    }
  });
});

describe("navigation", () => {
  it("links to both request views from the signed-in shell, keeping the earlier links", () => {
    const html = renderToStaticMarkup(createElement(AppShell, null, "content"));
    expect(html).toContain('href="/my-requests"');
    expect(html).toContain('href="/incoming-requests"');
    for (const href of ["/dashboard", "/tools", "/my-listings"]) expect(html).toContain(`href="${href}"`);
    expect(html).toMatch(/<nav[^>]*aria-label="Primary"/);
  });

  it("links to both request views from the dashboard", () => {
    const html = renderToStaticMarkup(createElement(DashboardPage));
    expect(html).toContain('href="/my-requests"');
    expect(html).toContain('href="/incoming-requests"');
  });
});

describe("client function references match the server exports", () => {
  const expected = new Map([
    ["requests:create", anyApi.requests.create],
    ["requests:approve", anyApi.requests.approve],
    ["requests:decline", anyApi.requests.decline],
    ["requests:listMine", anyApi.requests.listMine],
    ["requests:listIncoming", anyApi.requests.listIncoming],
    ["loans:markReturned", anyApi.loans.markReturned],
    ["tools:listActive", anyApi.tools.listActive],
    ["tools:listMine", anyApi.tools.listMine],
  ]);

  const clientFiles = [
    "features/requests/references.ts",
    "features/requests/my-requests.tsx",
    "features/requests/incoming-requests.tsx",
    "features/loans/references.ts",
    "features/tools/request/request-form.tsx",
  ];

  function referencedNames(): string[] {
    const names: string[] = [];
    for (const file of clientFiles) {
      const source = readFileSync(resolve(root, file), "utf8");
      for (const match of source.matchAll(/makeFunctionReference<[\s\S]*?>\(\s*"([^"]+)"/g)) names.push(match[1]);
    }
    return names;
  }

  it("the API paths resolve to the names the client uses", () => {
    for (const [name, reference] of expected) expect(getFunctionName(reference)).toBe(name);
  });

  it("every client reference names a real function, and every borrow function is used", () => {
    const names = referencedNames();
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect([...expected.keys()], name).toContain(name);
    expect(new Set(names)).toEqual(new Set(expected.keys()));
  });

  it("the client never sends an owner, borrower, status, role or time field", () => {
    for (const file of [
      ...clientFiles,
      "features/requests/my-requests-view.tsx",
      "features/requests/incoming-requests-view.tsx",
      "features/loans/return-loan-button.tsx",
      "features/tools/request/request-form-view.tsx",
      "features/tools/request/request-form.tsx",
    ]) {
      const source = readFileSync(resolve(root, file), "utf8");
      expect(source, file).not.toMatch(
        /\bownerId\b|\bborrowerId\b|\bowner:|\brole:|\breturnedAt\b|\bdecidedAt\b|\bcreatedAt\b|\bstatus:\s*"|Date\.now|new Date/,
      );
    }
  });

  it("only the form's own two dates and the tool id are sent when creating a request", () => {
    const source = readFileSync(resolve(root, "features/tools/request/request-form.tsx"), "utf8");
    expect(source).toMatch(/toolId[\s\S]{0,80}startDate[\s\S]{0,80}endDate/);
  });
});
