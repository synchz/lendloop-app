import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ERRORS_FILE, NOTIFY_FILE, OVERDUE_FILE, ROOT, WORKFLOW_DIR, randomSecret, type Workflow } from "./support";

/*
 * scripts/validate-workflows.mjs run as a program against the real exports and
 * against broken copies. Every defect the packet names must end in a non-zero
 * exit and a message. REQ-041-AC1, REQ-041-AC2, REQ-025-AC5.
 */

const SCRIPT = join(ROOT, "scripts", "validate-workflows.mjs");
const DELETE = "\u0000delete";

type Files = Record<string, Workflow>;
type Change = (files: Files, raw: Record<string, string>) => void;

// The child process inherits the parent environment except every LendLoop setting,
// so only what a test passes explicitly reaches the validator.
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("LENDLOOP_")) delete env[key];
  }
  return { ...env, ...extra };
}

function run(dir: string, args: string[] = [], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [SCRIPT, "--dir", dir, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: childEnv(env),
    timeout: 60_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

// Copies the real exports to a temporary directory, lets the test change them, runs the validator.
function validateCopy(change: Change) {
  const dir = mkdtempSync(join(tmpdir(), "lendloop-workflows-"));
  try {
    cpSync(WORKFLOW_DIR, dir, { recursive: true });
    const files: Files = {};
    for (const name of readdirSync(dir)) files[name] = JSON.parse(readFileSync(join(dir, name), "utf8")) as Workflow;
    const raw: Record<string, string> = {};
    change(files, raw);
    for (const [name, workflow] of Object.entries(files)) {
      if (!(name in raw)) writeFileSync(join(dir, name), JSON.stringify(workflow, null, 2));
    }
    for (const [name, text] of Object.entries(raw)) {
      if (text === DELETE) rmSync(join(dir, name));
      else writeFileSync(join(dir, name), text);
    }
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function addParameter(workflow: Workflow, name: string, value: unknown) {
  workflow.nodes[workflow.nodes.length - 1].parameters[name] = value;
}

function codeNode(workflow: Workflow) {
  const node = workflow.nodes.find((candidate) => candidate.type.endsWith(".code"));
  if (!node) throw new Error("no Code node");
  return node as unknown as { parameters: { jsCode: string } };
}

const DELIVERY = "Mock delivery and write-back";
const CLOSING = "Fail if not written back";

function codeNamed(workflow: Workflow, name: string) {
  const node = workflow.nodes.find((candidate) => candidate.name === name);
  if (!node) throw new Error(`no node named ${name}`);
  return node as unknown as { parameters: { jsCode: string } };
}

function scheduleNode(workflow: Workflow) {
  const node = workflow.nodes.find((candidate) => candidate.type.endsWith("scheduleTrigger"));
  if (!node) throw new Error("no schedule node");
  return node as unknown as { parameters: { rule: { interval: Array<{ field: string; expression: string }> } } };
}

describe("validate:workflows on the real exports", () => {
  it("passes and says so", () => {
    const result = run(WORKFLOW_DIR);
    expect(result.output).toContain("validate:workflows ok");
    expect(result.status).toBe(0);
  });

  it("passes with the default directory when run from the repository root", () => {
    const result = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: "utf8", env: childEnv() });
    expect(result.status).toBe(0);
  });
});

describe("validate:workflows fails, with a message, when", () => {
  const cases: Array<[string, Change, string]> = [
    ["an export is missing", (_files, raw) => (raw[OVERDUE_FILE] = DELETE), "is missing"],
    [
      "all exports are missing",
      (_files, raw) => {
        raw[OVERDUE_FILE] = DELETE;
        raw[NOTIFY_FILE] = DELETE;
        raw[ERRORS_FILE] = DELETE;
      },
      "is missing",
    ],
    ["an export is not valid JSON", (_files, raw) => (raw[NOTIFY_FILE] = '{"id": '), "is not valid JSON"],
    ["an export is empty", (_files, raw) => (raw[ERRORS_FILE] = ""), "is not valid JSON"],
    ["an export is a list, not a workflow", (_files, raw) => (raw[ERRORS_FILE] = "[]"), "not a workflow"],
    ["a value looks like a signature", (files) => addParameter(files[NOTIFY_FILE], "note", `v1=${randomSecret()}`), "signature value"],
    [
      "a value is a long hex string",
      (files) => addParameter(files[OVERDUE_FILE], "note", randomSecret() + randomSecret()),
      "looks like a secret",
    ],
    [
      "a value is a bearer token",
      (files) => addParameter(files[OVERDUE_FILE], "note", `Bearer ${randomSecret().slice(0, 24)}`),
      "looks like a secret",
    ],
    ["an address of a person appears", (files) => addParameter(files[ERRORS_FILE], "note", "someone@mail.example"), "address"],
    [
      "a non-local URL carries credentials",
      (files) => addParameter(files[NOTIFY_FILE], "url", "https://user:pass@convex.example/path"),
      "credentials",
    ],
    [
      "a credential entry is stored on a node",
      (files) => {
        files[NOTIFY_FILE].nodes[0].credentials = { httpHeaderAuth: { id: "1", name: "x", data: "x" } };
      },
      "credentials",
    ],
    [
      "a header entry holds a populated Authorization value",
      (files) => addParameter(files[NOTIFY_FILE], "headerParameters", { parameters: [{ name: "Authorization", value: "x" }] }),
      "Authorization header",
    ],
    [
      "a header entry holds a signature",
      (files) =>
        addParameter(files[NOTIFY_FILE], "headerParameters", { parameters: [{ name: "X-LendLoop-Signature", value: "literal" }] }),
      "signature value",
    ],
    ["pinned data is present", (files) => (files[OVERDUE_FILE].pinData = { Node: [{ json: { a: 1 } }] }), "pinned data"],
    ["static data is present", (files) => (files[NOTIFY_FILE].staticData = { global: { events: {} } }), "static data"],
    ["the webhook path differs", (files) => (files[NOTIFY_FILE].nodes[0].parameters.path = "lendloop/v2/events"), "webhook path"],
    [
      "the webhook path has a leading slash",
      (files) => (files[NOTIFY_FILE].nodes[0].parameters.path = "/lendloop/v1/events"),
      "webhook path",
    ],
    ["the webhook method is not POST", (files) => (files[NOTIFY_FILE].nodes[0].parameters.httpMethod = "GET"), "webhook"],
    ["the webhook does not keep the raw body", (files) => (files[NOTIFY_FILE].nodes[0].parameters.options = {}), "raw body"],
    ["the schedule is not 09:00", (files) => (scheduleNode(files[OVERDUE_FILE]).parameters.rule.interval[0].expression = "0 8 * * *"), "schedule"],
    [
      "the schedule runs twice a day",
      (files) => scheduleNode(files[OVERDUE_FILE]).parameters.rule.interval.push({ field: "cronExpression", expression: "0 21 * * *" }),
      "schedule",
    ],
    ["the schedule timezone is not UTC", (files) => (files[OVERDUE_FILE].settings.timezone = "Europe/Berlin"), "timezone"],
    ["the schedule timezone is missing", (files) => delete files[OVERDUE_FILE].settings.timezone, "timezone"],
    ["the notification workflow has no error workflow link", (files) => delete files[NOTIFY_FILE].settings.errorWorkflow, "error workflow"],
    ["the overdue workflow has no error workflow link", (files) => delete files[OVERDUE_FILE].settings.errorWorkflow, "error workflow"],
    ["a link points at another workflow", (files) => (files[OVERDUE_FILE].settings.errorWorkflow = files[NOTIFY_FILE].id), "error workflow"],
    ["a link points at nothing", (files) => (files[NOTIFY_FILE].settings.errorWorkflow = "NoSuchWorkflow01"), "error workflow"],
    [
      "the error workflow has an error workflow of its own",
      (files) => (files[ERRORS_FILE].settings.errorWorkflow = files[ERRORS_FILE].id),
      "error workflow",
    ],
    [
      "the error workflow links to another workflow",
      (files) => (files[ERRORS_FILE].settings.errorWorkflow = files[NOTIFY_FILE].id),
      "error workflow",
    ],
    [
      "the error workflow has no error trigger",
      (files) => (files[ERRORS_FILE].nodes = files[ERRORS_FILE].nodes.filter((node) => !node.type.endsWith("errorTrigger"))),
      "error trigger",
    ],
    [
      "the error workflow can start a workflow",
      (files) =>
        files[ERRORS_FILE].nodes.push({
          id: "x",
          name: "Start",
          type: "n8n-nodes-base.executeWorkflow",
          typeVersion: 1,
          position: [0, 0],
          parameters: {},
        }),
      "start a workflow",
    ],
    ["a Code node does not compile", (files) => (codeNode(files[ERRORS_FILE]).parameters.jsCode = "const = ;"), "does not compile"],
    ["a Code node logs", (files) => (codeNode(files[ERRORS_FILE]).parameters.jsCode += "\nconsole.log(1);"), "logs"],
    [
      "the notification export holds two webhooks",
      (files) => files[NOTIFY_FILE].nodes.push({ ...files[NOTIFY_FILE].nodes[0], id: "dup", name: "Second webhook" }),
      "webhook",
    ],
    ["a connection points at a missing node", (files) => (files[NOTIFY_FILE].connections["Webhook"].main[0][0].node = "Ghost"), "connection"],
    [
      "the delivery node throws, which would lose its static data in n8n",
      (files) => {
        codeNamed(files[NOTIFY_FILE], DELIVERY).parameters.jsCode += "\nthrow new Error('X');";
      },
      "loses the static data",
    ],
    [
      "the delivery node is missing",
      (files) => {
        const workflow = files[NOTIFY_FILE];
        workflow.nodes = workflow.nodes.filter((node) => node.name !== DELIVERY);
        delete workflow.connections["Respond accepted"];
        delete workflow.connections[DELIVERY];
      },
      "delivery node",
    ],
    [
      "the node that ends a failed run is missing",
      (files) => {
        const workflow = files[NOTIFY_FILE];
        workflow.nodes = workflow.nodes.filter((node) => node.name !== CLOSING);
        delete workflow.connections[DELIVERY];
      },
      "must be followed",
    ],
    [
      "the delivery node is not connected to the node that ends a failed run",
      (files) => {
        delete files[NOTIFY_FILE].connections[DELIVERY];
      },
      "must be followed",
    ],
    [
      "the node after the delivery node does not end a failed run",
      (files) => {
        codeNamed(files[NOTIFY_FILE], CLOSING).parameters.jsCode = "return $input.all();";
      },
      "must be followed",
    ],
  ];

  it.each(cases)("%s", (_name, change, fragment) => {
    const result = validateCopy(change);
    expect(result.status).not.toBe(0);
    expect(result.status).not.toBeNull();
    expect(result.output.toLowerCase()).toContain(fragment.toLowerCase());
    expect(result.output).not.toContain("validate:workflows ok");
  });

  it("does not print the offending secret value", () => {
    const secret = randomSecret() + randomSecret();
    const result = validateCopy((files) => addParameter(files[OVERDUE_FILE], "note", secret));
    expect(result.status).not.toBe(0);
    expect(result.output).not.toContain(secret);
  });

  it("accepts a local URL with no credentials in a parameter", () => {
    const result = validateCopy((files) => addParameter(files[OVERDUE_FILE], "note", "http://localhost:3211/path"));
    expect(result.status).toBe(0);
  });
});

describe("test:integration:live", () => {
  it("fails clearly, and does not skip, when its prerequisites are missing", () => {
    const noSecret = run(WORKFLOW_DIR, ["--live"], { LENDLOOP_CONVEX_SITE_URL: "https://convex.example" });
    expect(noSecret.status).not.toBe(0);
    expect(noSecret.output).toContain("prerequisite");
    expect(noSecret.output).toContain("LENDLOOP_WEBHOOK_SECRET");
    expect(noSecret.output.toLowerCase()).not.toContain("skipped");
    expect(noSecret.output).not.toContain("passed");

    const noUrl = run(WORKFLOW_DIR, ["--live"], { LENDLOOP_WEBHOOK_SECRET: randomSecret() });
    expect(noUrl.status).not.toBe(0);
    expect(noUrl.output).toContain("LENDLOOP_CONVEX_SITE_URL");
  });

  it("fails when no n8n is running at the address, and never prints the secret", () => {
    const secret = randomSecret();
    const result = run(WORKFLOW_DIR, ["--live"], {
      LENDLOOP_WEBHOOK_SECRET: secret,
      LENDLOOP_CONVEX_SITE_URL: "https://convex.example",
      LENDLOOP_LIVE_N8N_URL: "http://127.0.0.1:1",
    });
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("prerequisite");
    expect(result.output).toContain("n8n is not reachable");
    expect(result.output).not.toContain(secret);
  });

  it("refuses an n8n address that is not on this machine, before sending anything", () => {
    const secret = randomSecret();
    const result = run(WORKFLOW_DIR, ["--live"], {
      LENDLOOP_WEBHOOK_SECRET: secret,
      LENDLOOP_CONVEX_SITE_URL: "https://convex.example",
      LENDLOOP_LIVE_N8N_URL: "https://n8n.example",
    });
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("loopback");
    expect(result.output).not.toContain(secret);
  });

  it("refuses a short secret", () => {
    const result = run(WORKFLOW_DIR, ["--live"], {
      LENDLOOP_WEBHOOK_SECRET: "short",
      LENDLOOP_CONVEX_SITE_URL: "https://convex.example",
    });
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("32 bytes");
  });
});
