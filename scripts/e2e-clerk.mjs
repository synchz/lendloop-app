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
 */
import { spawnSync } from "node:child_process";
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

/** The names of the settings that are missing or blank. Names only: no value is ever returned. */
export function missingSettings(env) {
  return REQUIRED_SETTINGS.filter((name) => typeof env[name] !== "string" || env[name].trim() === "");
}

function main() {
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
  const result = spawnSync(process.execPath, [cli, "test", "--project=clerk"], {
    stdio: "inherit",
    env: { ...process.env, LENDLOOP_E2E_MODE: "clerk" },
  });
  if (result.error !== undefined || result.status === null) {
    process.stderr.write("test:e2e:clerk failed: Playwright could not be started.\n");
    return 1;
  }
  return result.status;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = main();
