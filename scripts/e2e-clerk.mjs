#!/usr/bin/env node
/*
 * npm run test:e2e:clerk: the browser journeys that need a real Clerk instance, two
 * ordinary test users (a borrower and an owner of listings) and one test admin.
 *
 * It checks that every setting it needs is present in the environment of this
 * command (it never reads an .env file). If one is missing it prints which names are
 * missing (names only, never values) and exits with 1. It does not skip and it does
 * not pass without running: with no settings the exit code is 1.
 *
 * With every setting present it runs the "clerk" project of playwright.config.ts
 * (tests/e2e/clerk, LENDLOOP_E2E_MODE=clerk) and exits with Playwright's exit code.
 *
 * Settings:
 *   NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY   a Clerk development instance
 *   NEXT_PUBLIC_CONVEX_URL                                a Convex deployment for the test
 *   LENDLOOP_E2E_USER_EMAIL, LENDLOOP_E2E_USER_PASSWORD   an ordinary test user of that instance
 *                                                         (the borrower in the two-user journeys)
 *   LENDLOOP_E2E_OWNER_EMAIL, LENDLOOP_E2E_OWNER_PASSWORD a second ordinary test user, who owns
 *                                                         the listings in the two-user journeys
 *   LENDLOOP_E2E_ADMIN_EMAIL, LENDLOOP_E2E_ADMIN_PASSWORD a test user whose Clerk user ID is in
 *                                                         LENDLOOP_ADMIN_CLERK_IDS of that deployment
 * There is no test bypass: the journeys sign in through the real sign-in form. When
 * Clerk asks to verify a new device, the journeys type Clerk's documented fixed code
 * for test email addresses.
 *
 * The journeys run only against a Clerk development instance. A live Clerk key (the
 * publishable or secret key of a Clerk production instance, whose type is followed by
 * "_live_") is refused: the script prints the setting name only, never its value, and
 * exits with 1. This check comes first, before the check for missing settings.
 *
 * A failed browser test can leave files behind that hold an ARIA snapshot of the page,
 * and a snapshot of the sign-in form can include what was typed into it. Three
 * measures keep credentials out of them:
 *   - Playwright is started with PLAYWRIGHT_NO_COPY_PROMPT=1, which turns off
 *     Playwright's fallback page snapshot for a failed test.
 *   - signInAs (tests/e2e/clerk/support.ts) uses no locator assertion while
 *     credentials are on the sign-in form, so no matcher snapshot can capture them;
 *     if signing in fails, it leaves the form for about:blank before failing.
 *   - This script removes Playwright's test-results directory after every run,
 *     passed or failed.
 * Trace, video and screenshot are off in playwright.config.ts for the same reason.
 */
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export const REQUIRED_SETTINGS = [
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "CLERK_SECRET_KEY",
  "NEXT_PUBLIC_CONVEX_URL",
  "LENDLOOP_E2E_USER_EMAIL",
  "LENDLOOP_E2E_USER_PASSWORD",
  "LENDLOOP_E2E_OWNER_EMAIL",
  "LENDLOOP_E2E_OWNER_PASSWORD",
  "LENDLOOP_E2E_ADMIN_EMAIL",
  "LENDLOOP_E2E_ADMIN_PASSWORD",
];

/**
 * The names of the settings that are missing or blank. Names only: no value is ever returned.
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function missingSettings(env) {
  return REQUIRED_SETTINGS.filter((name) => typeof env[name] !== "string" || env[name].trim() === "");
}

// Each Clerk key setting and the start of its key type; a key of a Clerk production
// instance starts with "<type>_live_".
const CLERK_KEY_TYPES = [
  ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk"],
  ["CLERK_SECRET_KEY", "sk"],
];

/**
 * The names of the Clerk key settings that hold a live (production) key. Names only:
 * no value is ever returned.
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function liveKeySettings(env) {
  return CLERK_KEY_TYPES.filter(([name, type]) => {
    const value = env[name];
    return typeof value === "string" && value.trim().startsWith(`${type}_live_`);
  }).map(([name]) => name);
}

/**
 * The environment Playwright is started with: the environment of this command, the
 * clerk mode, and PLAYWRIGHT_NO_COPY_PROMPT=1, which turns off Playwright's fallback
 * page snapshot for a failed test.
 * @param {Record<string, string | undefined>} env
 * @returns {Record<string, string | undefined>}
 */
export function playwrightEnvironment(env) {
  return { ...env, LENDLOOP_E2E_MODE: "clerk", PLAYWRIGHT_NO_COPY_PROMPT: "1" };
}

function main() {
  const live = liveKeySettings(process.env);
  if (live.length > 0) {
    process.stderr.write(
      "test:e2e:clerk not run: the real Clerk journeys run only against a Clerk development instance, and a live Clerk key is set.\n" +
        `Settings holding a live key (names only):\n${live.map((name) => `  ${name}`).join("\n")}\n` +
        "Use the keys of a Clerk development instance.\n",
    );
    return 1;
  }

  const missing = missingSettings(process.env);
  if (missing.length > 0) {
    process.stderr.write(
      "test:e2e:clerk not run: the real Clerk journeys need a Clerk test instance, a Convex deployment and three test users (two ordinary users and an admin).\n" +
        `Missing settings (names only):\n${missing.map((name) => `  ${name}`).join("\n")}\n` +
        "Set them in the environment of this command (see .env.example and docs/features/TASK-QUALITY.md). " +
        "This check never skips and never passes without running the journeys.\n",
    );
    return 1;
  }

  let cli;
  try {
    cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
  } catch {
    process.stderr.write("test:e2e:clerk failed: @playwright/test is not installed (run npm ci).\n");
    return 1;
  }
  try {
    const result = spawnSync(process.execPath, [cli, "test", "--project=clerk"], {
      stdio: "inherit",
      env: playwrightEnvironment(process.env),
    });
    if (result.error !== undefined || result.status === null) {
      process.stderr.write("test:e2e:clerk failed: Playwright could not be started.\n");
      return 1;
    }
    return result.status;
  } finally {
    // Whatever Playwright wrote for this run (outputDir "test-results" in
    // playwright.config.ts) is removed, whether the run passed or failed.
    rmSync(resolve(fileURLToPath(import.meta.url), "../../test-results"), { recursive: true, force: true });
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = main();
