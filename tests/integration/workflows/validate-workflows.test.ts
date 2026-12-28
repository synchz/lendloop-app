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

// The name of the environment variable that holds the signing secret. It is a name, not a value; it is built from parts.
const SECRET_NAME = ["LENDLOOP", "WEBHOOK", "SECRET"].join("_");
// Synthetic, 40 characters, made up here; it is not a real key. Built from parts.
const HIGH_ENTROPY = ["Zq8Lw3Rt", "Vn5Kx2Jd", "Hc7Bm4Fy", "Gp9Ts6Aa", "Ue1Oi0Sw"].join("");

function nodeWithReadEnv(workflow: Workflow) {
  const node = workflow.nodes.find(
    (candidate) => typeof candidate.parameters.jsCode === "string" && candidate.parameters.jsCode.includes("function readEnv("),
  );
  if (!node) throw new Error("no Code node defines readEnv");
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
    [
      "an export holds a meta block",
      (files) => {
        (files[OVERDUE_FILE] as unknown as Record<string, unknown>).meta = { templateCredsSetupCompleted: true };
      },
      "meta block",
    ],
    [
      "an export holds an instance id in its meta block",
      (files) => {
        (files[NOTIFY_FILE] as unknown as Record<string, unknown>).meta = { instanceId: "synthetic-instance" };
      },
      "instance id",
    ],
    [
      "a node parameter holds an instance id",
      (files) => addParameter(files[ERRORS_FILE], "instanceId", "synthetic-instance"),
      "instance id",
    ],
    [
      "Code node source holds a long high-entropy string literal",
      (files) => {
        codeNode(files[ERRORS_FILE]).parameters.jsCode += `\nconst kept = '${HIGH_ENTROPY}';`;
      },
      "high-entropy",
    ],
    [
      "Code node source holds a long high-entropy literal in double quotes",
      (files) => {
        codeNode(files[OVERDUE_FILE]).parameters.jsCode += `\nconst kept = "${HIGH_ENTROPY}";`;
      },
      "high-entropy",
    ],
    [
      "Code node source reads the secret through process.env",
      (files) => {
        codeNode(files[NOTIFY_FILE]).parameters.jsCode += `\nconst value = process.env.${SECRET_NAME};`;
      },
      "outside readEnv",
    ],
    [
      "Code node source reads the secret through $env outside readEnv",
      (files) => {
        codeNode(files[ERRORS_FILE]).parameters.jsCode += `\nconst value = $env['${SECRET_NAME}'];`;
      },
      "outside readEnv",
    ],
    [
      "Code node source reads another variable through $env outside readEnv",
      (files) => {
        codeNode(files[OVERDUE_FILE]).parameters.jsCode += "\nconst value = $env.SOME_OTHER_SETTING;";
      },
      "outside readEnv",
    ],
    [
      "a Code node that has readEnv reads the secret through $env instead of readEnv",
      (files) => {
        const node = nodeWithReadEnv(files[NOTIFY_FILE]);
        const before = node.parameters.jsCode;
        node.parameters.jsCode = before.split(`readEnv('${SECRET_NAME}')`).join(`$env['${SECRET_NAME}']`);
        expect(node.parameters.jsCode).not.toBe(before);
      },
      "outside readEnv",
    ],
    [
      "Code node source names the secret in a string that is not a readEnv call",
      (files) => {
        codeNode(files[ERRORS_FILE]).parameters.jsCode += `\nconst name = '${SECRET_NAME}';`;
      },
      "names the signing secret",
    ],
    [
      "Code node source passes the secret's name to something other than readEnv",
      (files) => {
        const node = nodeWithReadEnv(files[OVERDUE_FILE]);
        node.parameters.jsCode += `\nconst value = readSecretFrom('${SECRET_NAME}');`;
      },
      "names the signing secret",
    ],
    [
      "an expression of a node outside the Code nodes names the secret",
      (files) => addParameter(files[NOTIFY_FILE], "note", `={{ $env.${SECRET_NAME} }}`),
      "names the signing secret",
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

  it("does not print the instance id it rejects", () => {
    const result = validateCopy((files) => {
      (files[NOTIFY_FILE] as unknown as Record<string, unknown>).meta = { instanceId: "synthetic-instance-value" };
    });
    expect(result.status).not.toBe(0);
    expect(result.output).not.toContain("synthetic-instance-value");
  });

  it("accepts an export with no meta block, as the real exports have none", () => {
    for (const file of [NOTIFY_FILE, OVERDUE_FILE, ERRORS_FILE]) {
      const raw = readFileSync(join(WORKFLOW_DIR, file), "utf8");
      expect(Object.keys(JSON.parse(raw) as Record<string, unknown>)).not.toContain("meta");
      expect(raw).not.toMatch(/instanceId/i);
    }
  });

  it("accepts a local URL with no credentials in a parameter", () => {
    const result = validateCopy((files) => addParameter(files[OVERDUE_FILE], "note", "http://localhost:3211/path"));
    expect(result.status).toBe(0);
  });

  it("does not print the long literal or the secret's value it rejects", () => {
    const literal = validateCopy((files) => {
      codeNode(files[ERRORS_FILE]).parameters.jsCode += `\nconst kept = '${HIGH_ENTROPY}';`;
    });
    expect(literal.status).not.toBe(0);
    expect(literal.output).not.toContain(HIGH_ENTROPY);

    const access = validateCopy((files) => {
      codeNode(files[ERRORS_FILE]).parameters.jsCode += `\nconst value = process.env.${SECRET_NAME};`;
    });
    expect(access.status).not.toBe(0);
    expect(access.output).not.toContain(`process.env.${SECRET_NAME}`);
  });
});

describe("validate:workflows accepts, for the Code node rules,", () => {
  const exports = [NOTIFY_FILE, OVERDUE_FILE, ERRORS_FILE];

  it("the committed exports, which read the secret only through readEnv", () => {
    let readCalls = 0;
    for (const file of exports) {
      const workflow = JSON.parse(readFileSync(join(WORKFLOW_DIR, file), "utf8")) as Workflow;
      for (const node of workflow.nodes) {
        const code = node.parameters.jsCode;
        if (typeof code !== "string") continue;
        readCalls += code.split(`readEnv('${SECRET_NAME}')`).length - 1;
        // Every mention of the name is a readEnv call, and $env appears only inside the function readEnv.
        expect(code.split(`readEnv('${SECRET_NAME}')`).join("").includes(SECRET_NAME), `${file} ${node.name}`).toBe(false);
        expect(code, `${file} ${node.name}`).not.toMatch(/process\s*(\.\s*env|\[)/);
      }
    }
    expect(readCalls).toBeGreaterThan(0);
    const result = run(WORKFLOW_DIR);
    expect(result.output).toContain("validate:workflows ok");
    expect(result.status).toBe(0);
  });

  it("a long literal that is an API path, has no digit or has low entropy", () => {
    const result = validateCopy((files) => {
      codeNode(files[ERRORS_FILE]).parameters.jsCode +=
        "\nconst qaPath = '/api/automation/v1/reminders/writeback-2027-extra';" +
        "\nconst qaLetters = 'QwErTyUiOpAsDfGhJkLzXcVbNmZxCvBnQwErTyUi';" +
        `\nconst qaRepeated = '${"g1".repeat(20)}';` +
        "\nconst qaSentence = 'a long sentence with spaces, 12 digits and more than thirty-two characters';";
    });
    expect(result.output).toContain("validate:workflows ok");
    expect(result.status).toBe(0);
  });

  it("another setting read through readEnv, and the secret read through readEnv", () => {
    const result = validateCopy((files) => {
      const node = nodeWithReadEnv(files[NOTIFY_FILE]);
      node.parameters.jsCode += `\nconst qaSite = readEnv('LENDLOOP_CONVEX_SITE_URL');\nconst qaAgain = readEnv("${SECRET_NAME}");`;
    });
    expect(result.output).toContain("validate:workflows ok");
    expect(result.status).toBe(0);
  });

  it("words that only look like an environment read", () => {
    const result = validateCopy((files) => {
      codeNode(files[ERRORS_FILE]).parameters.jsCode += "\nconst qaProcessed = { env: 1 };\nconst qaNote = qaProcessed.env;";
    });
    expect(result.output).toContain("validate:workflows ok");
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
