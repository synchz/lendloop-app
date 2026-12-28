import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ReturnLoanButton } from "../../features/loans/return-loan-button";

/*
 * REQ-044: the name of the return button (WCAG 2.5.3, label in name) and how the
 * browser tests are wired (projects, one worker, Clerk mode only through its script).
 * Synthetic tool names only.
 */

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

function render(toolName: string, busy = false, dates: { startDate?: string; endDate?: string } = {}): string {
  return renderToStaticMarkup(
    createElement(ReturnLoanButton, { toolName, busy, onReturn: () => undefined, ...dates }),
  );
}

function ariaLabel(html: string): string {
  const match = /aria-label="([^"]*)"/.exec(html);
  if (match === null) throw new Error("no aria-label");
  return match[1];
}

describe("the return button name", () => {
  it("starts with the visible label and then names the tool", () => {
    const html = render("Cordless drill");
    expect(html).toMatch(/>Mark returned<\/button>$/);
    expect(ariaLabel(html)).toBe("Mark returned: Cordless drill");
    expect(ariaLabel(html).startsWith("Mark returned")).toBe(true);
  });

  it("differs per tool, so two buttons on one page are told apart", () => {
    expect(ariaLabel(render("Hand saw"))).not.toBe(ariaLabel(render("Step ladder")));
  });

  it("escapes markup and quotes in a tool name and keeps the label first", () => {
    const html = render('"><img src=x onerror=alert(1)> & Co');
    expect(html).not.toContain("<img");
    expect(html).not.toContain('"><');
    expect(ariaLabel(html).startsWith("Mark returned: ")).toBe(true);
  });

  it("is a button of type button, enabled when idle and disabled while busy", () => {
    expect(render("Cordless drill")).toMatch(/^<button type="button"/);
    expect(render("Cordless drill")).not.toMatch(/disabled/);
    expect(render("Cordless drill", true)).toMatch(/disabled/);
    expect(ariaLabel(render("Cordless drill", true))).toBe("Mark returned: Cordless drill");
  });

  it("is the only text the button shows: no icon text, no count", () => {
    const text = render("Cordless drill").replace(/<[^>]*>/g, "");
    expect(text).toBe("Mark returned");
  });

  it("names the date range after the tool when both dates are given, and keeps the label first", () => {
    const html = render("Cordless drill", false, { startDate: "2027-01-10", endDate: "2027-01-12" });
    expect(ariaLabel(html)).toBe("Mark returned: Cordless drill, 2027-01-10 to 2027-01-12");
    expect(html.replace(/<[^>]*>/g, "")).toBe("Mark returned");
  });

  it("tells two loans of one tool apart by their dates", () => {
    const first = ariaLabel(render("Hand saw", false, { startDate: "2027-01-10", endDate: "2027-01-12" }));
    const second = ariaLabel(render("Hand saw", false, { startDate: "2027-01-20", endDate: "2027-01-22" }));
    expect(first).not.toBe(second);
  });

  it("leaves the range out when only one date is given, and never prints undefined", () => {
    for (const dates of [{ startDate: "2027-01-10" }, { endDate: "2027-01-12" }, { startDate: "", endDate: "2027-01-12" }]) {
      const name = ariaLabel(render("Cordless drill", false, dates));
      expect(name, JSON.stringify(dates)).toBe("Mark returned: Cordless drill");
      expect(name).not.toContain("undefined");
    }
  });
});

describe("browser test configuration", () => {
  const config = read("playwright.config.ts");

  it("runs one test at a time, with no retries, and refuses a stray only", () => {
    expect(config).toMatch(/workers: 1,/);
    expect(config).toMatch(/fullyParallel: false,/);
    expect(config).toMatch(/retries: 0,/);
    expect(config).toMatch(/forbidOnly: true,/);
  });

  it("has the keyless projects e2e and accessibility, and the clerk project only in clerk mode", () => {
    const branch = config.slice(config.indexOf("const projects"), config.indexOf("// The keyless app"));
    const clerkPart = branch.slice(0, branch.indexOf(": ["));
    const keylessPart = branch.slice(branch.indexOf(": ["));
    expect(clerkPart).toContain("clerkMode");
    expect(clerkPart).toContain('name: "clerk"');
    expect(keylessPart).toContain('name: "e2e"');
    expect(keylessPart).toContain('name: "accessibility"');
    expect(keylessPart).not.toContain('name: "clerk"');
    expect(clerkPart).not.toContain('name: "e2e"');
    expect(clerkPart).not.toContain('name: "accessibility"');
  });

  it("gives each project its own folder, so one run never reaches into another", () => {
    expect(config).toContain('testDir: "./tests/e2e/clerk"');
    expect(config).toContain('testDir: "./tests/e2e",');
    expect(config).toContain('testDir: "./tests/accessibility"');
  });

  it("switches to clerk mode only on the exact value clerk", () => {
    expect(config).toMatch(/const clerkMode = process\.env\.LENDLOOP_E2E_MODE === "clerk";/);
  });

  it("hands the real settings to the server only in clerk mode", () => {
    expect(config).toMatch(/env: clerkMode \? clerkServerEnvironment\(process\.env\) : keylessEnvironment,/);
  });

  it("records no trace, video or screenshot", () => {
    expect(config).toMatch(/trace: "off",/);
    expect(config).toMatch(/video: "off",/);
    expect(config).toMatch(/screenshot: "off",/);
    expect(config).not.toMatch(/(trace|video|screenshot): "(on|retain|only)/);
  });

  it("sets the clerk mode in one place only: the Clerk script", () => {
    const places: string[] = [];
    const visit = (dir: string) => {
      if (!existsSync(join(root, dir))) return;
      for (const entry of readdirSync(join(root, dir), { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.(m?[jt]sx?|json|md|example)$/.test(entry.name)) continue;
        const path = relative(root, join(entry.parentPath, entry.name)).split("\\").join("/");
        if (path.includes("node_modules/") || path.startsWith(".next/")) continue;
        if (read(path).includes("LENDLOOP_E2E_MODE")) places.push(path);
      }
    };
    for (const dir of ["scripts", "app", "components", "features", "convex", "lib", "tests/e2e", "tests/accessibility"]) visit(dir);
    expect(places.sort()).toEqual(["scripts/e2e-clerk.mjs"]);

    const script = read("scripts/e2e-clerk.mjs");
    expect(script).toMatch(/LENDLOOP_E2E_MODE: "clerk"/);
    expect(read("package.json")).not.toContain("LENDLOOP_E2E_MODE");
    expect(read(".env.example")).not.toContain("LENDLOOP_E2E_MODE");
  });

  it("starts the real Clerk run only from the script, and no other npm script names that project", () => {
    const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
    for (const [name, command] of Object.entries(scripts)) {
      if (name === "test:e2e:clerk") continue;
      expect(command, name).not.toMatch(/--project=clerk|e2e-clerk|tests\/e2e\/clerk/);
    }
    expect(scripts["test:e2e"]).toBe("playwright test --project=e2e");
    expect(scripts["test:a11y"]).toBe("playwright test --project=accessibility");
  });
});

describe("the clerk-mode server environment", () => {
  it("is built from an allowlist, not from the whole environment", () => {
    const config = read("playwright.config.ts");
    expect(config).toContain('const SERVER_SETTINGS: readonly string[] = ["CLERK_SECRET_KEY", "NODE_ENV", "PATH"];');
    expect(config).toContain('const SERVER_PREFIXES: readonly string[] = ["NEXT_PUBLIC_CLERK_", "NEXT_PUBLIC_CONVEX_"];');
  });

  // Synthetic values only. Built from name/value tuples so no setting name sits
  // next to a string literal as an object key.
  const source = Object.fromEntries([
    ["PATH", "/synthetic/bin"],
    ["NODE_ENV", "production"],
    ["HOME", "/synthetic/home"],
    ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "synthetic-publishable"],
    ["NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/sign-in"],
    ["NEXT_PUBLIC_CONVEX_URL", "synthetic-convex-url"],
    ["CLERK_SECRET_KEY", "synthetic-server-key"],
    ["LENDLOOP_E2E_USER_EMAIL", "synthetic-user"],
    ["LENDLOOP_E2E_USER_PASSWORD", "synthetic-user-password"],
    ["LENDLOOP_E2E_OWNER_EMAIL", "synthetic-owner"],
    ["LENDLOOP_E2E_OWNER_PASSWORD", "synthetic-owner-password"],
    ["LENDLOOP_E2E_ADMIN_EMAIL", "synthetic-admin"],
    ["LENDLOOP_E2E_ADMIN_PASSWORD", "synthetic-admin-password"],
    ["LENDLOOP_WEBHOOK_SECRET", "synthetic-signing-secret"],
  ]) as NodeJS.ProcessEnv;

  async function environment() {
    const { clerkServerEnvironment } = await import("../../playwright.config");
    return clerkServerEnvironment(source);
  }

  it("keeps the app settings the server needs", async () => {
    const env = await environment();
    expect(env).toMatchObject(
      Object.fromEntries([
        ["PATH", "/synthetic/bin"],
        ["NODE_ENV", "production"],
        ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "synthetic-publishable"],
        ["NEXT_PUBLIC_CLERK_SIGN_IN_URL", "/sign-in"],
        ["NEXT_PUBLIC_CONVEX_URL", "synthetic-convex-url"],
        ["CLERK_SECRET_KEY", "synthetic-server-key"],
        ["NEXT_TELEMETRY_DISABLED", "1"],
      ]),
    );
  });

  it("removes every test user credential and every other name, so the merge with process.env drops them", async () => {
    const env = await environment();
    for (const name of Object.keys(source).filter((key) => key.startsWith("LENDLOOP_") || key === "HOME")) {
      expect(Object.hasOwn(env, name), name).toBe(true);
      expect(env[name], name).toBeUndefined();
    }
    const values = Object.values(env).filter((value) => value !== undefined);
    for (const secret of ["synthetic-user-password", "synthetic-owner-password", "synthetic-admin-password", "synthetic-signing-secret"]) {
      expect(values, secret).not.toContain(secret);
    }
  });
});
