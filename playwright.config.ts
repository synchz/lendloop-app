import { execFileSync } from "node:child_process";
import process from "node:process";

import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";

/*
 * Browser tests. Two modes, chosen by LENDLOOP_E2E_MODE:
 *
 * Default (no keys, no session, no Convex deployment):
 *   npm run test:e2e   critical journeys   (tests/e2e, not tests/e2e/clerk)
 *   npm run test:a11y  axe and a11y checks (tests/accessibility)
 *   The app is built and started the way it ships (next build, next start) on a free
 *   local port, with every Clerk and Convex setting forced empty, so the tests see the
 *   keyless app whatever the developer's local environment holds.
 *
 * "clerk" (real Clerk journeys, started only by npm run test:e2e:clerk):
 *   scripts/e2e-clerk.mjs sets LENDLOOP_E2E_MODE=clerk after it has checked that every
 *   key and both test users are present; without them it fails and never gets here.
 *   The app is built and started with the Clerk and Convex settings of the environment,
 *   so a real sign-in works, but without the test user credentials (see
 *   clerkServerEnvironment). There is no test bypass in the app: the journeys use the
 *   sign-in form. The page is opened as "localhost", the host Clerk development
 *   instances accept.
 *
 * Chrome is the one installed on the machine (channel "chrome"), run headless with one
 * worker.
 */

const PORT_VARIABLE = "LENDLOOP_E2E_PORT";
const clerkMode = process.env.LENDLOOP_E2E_MODE === "clerk";

// Asks the operating system for a free port. The config is loaded again in every
// worker, so the answer is kept in the environment: the main process asks once and
// the workers it starts read the same value.
function freePort(): string {
  const script =
    "const s=require('node:net').createServer();" +
    "s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close();});";
  const port = execFileSync(process.execPath, ["-e", script], { encoding: "utf8" }).trim();
  if (!/^\d{2,5}$/.test(port)) throw new Error("could not find a free port for the browser tests");
  return port;
}

const configured = process.env[PORT_VARIABLE];
const port = configured !== undefined && /^\d{2,5}$/.test(configured) ? configured : freePort();
process.env[PORT_VARIABLE] = port;

const host = clerkMode ? "localhost" : "127.0.0.1";
const baseURL = `http://${host}:${port}`;

const chrome = { ...devices["Desktop Chrome"], channel: "chrome" };

const projects: PlaywrightTestConfig["projects"] = clerkMode
  ? [{ name: "clerk", testDir: "./tests/e2e/clerk", use: chrome }]
  : [
      {
        name: "e2e",
        testDir: "./tests/e2e",
        // The Clerk journeys need real keys and users; they run only from test:e2e:clerk.
        testIgnore: ["**/clerk/**"],
        use: chrome,
      },
      { name: "accessibility", testDir: "./tests/accessibility", use: chrome },
    ];

// The keyless app: every setting that would switch Clerk or Convex on is forced empty.
const keylessEnvironment = {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "",
  CLERK_SECRET_KEY: "",
  CLERK_JWT_ISSUER_DOMAIN: "",
  NEXT_PUBLIC_CLERK_SIGN_IN_URL: "",
  NEXT_PUBLIC_CONVEX_URL: "",
  NEXT_TELEMETRY_DISABLED: "1",
};

// The app server in clerk mode gets only what the app needs: the public Clerk and Convex
// settings, the Clerk server key, NODE_ENV and PATH. The test user credentials
// (LENDLOOP_E2E_*) and every other name stay with the test process.
const SERVER_SETTINGS: readonly string[] = ["CLERK_SECRET_KEY", "NODE_ENV", "PATH"];
const SERVER_PREFIXES: readonly string[] = ["NEXT_PUBLIC_CLERK_", "NEXT_PUBLIC_CONVEX_"];

/*
 * Playwright starts the web server with process.env merged under this object, so a
 * name is kept out by setting it to undefined here: Node leaves an undefined value out
 * of the child's environment. Every name of `source` that is not allowed is listed as
 * undefined, and the allowed ones keep their value.
 */
export function clerkServerEnvironment(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(source)) {
    const allowed = SERVER_SETTINGS.includes(name) || SERVER_PREFIXES.some((prefix) => name.startsWith(prefix));
    env[name] = allowed ? value : undefined;
  }
  env.NEXT_TELEMETRY_DISABLED = "1";
  // Playwright's type has no undefined values; the undefined ones are the removals above.
  return env as Record<string, string>;
}

export default defineConfig({
  testDir: "./tests",
  outputDir: "test-results",
  timeout: clerkMode ? 90_000 : 30_000,
  expect: { timeout: clerkMode ? 20_000 : 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [["list"]],
  use: {
    baseURL,
    headless: true,
    // Nothing is recorded: a trace, video or screenshot of a sign-in could hold credentials.
    // A failed test can also leave an ARIA snapshot of the page, which can include typed
    // form values. In the real Clerk run, PLAYWRIGHT_NO_COPY_PROMPT=1 in scripts/e2e-clerk.mjs
    // disables Playwright's fallback page snapshot, signInAs (tests/e2e/clerk/support.ts)
    // avoids locator assertions while credentials are on the sign-in form, and
    // scripts/e2e-clerk.mjs deletes test-results after every run.
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects,
  webServer: {
    command: `npx next build && npx next start -H ${host} -p ${port}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: "ignore",
    stderr: "pipe",
    env: clerkMode ? clerkServerEnvironment(process.env) : keylessEnvironment,
  },
});
