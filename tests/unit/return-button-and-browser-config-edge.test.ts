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

function render(toolName: string, busy = false): string {
  return renderToStaticMarkup(createElement(ReturnLoanButton, { toolName, busy, onReturn: () => undefined }));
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
    expect(config).toMatch(/env: clerkMode \? \{ NEXT_TELEMETRY_DISABLED: "1" \} : keylessEnvironment,/);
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
