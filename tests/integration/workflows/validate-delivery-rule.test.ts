import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { NOTIFY_FILE, ROOT, WORKFLOW_DIR, type N8nNode, type Workflow } from "./support";

/*
 * The validator rule for the notification export: the delivery node must finish
 * normally and be followed, directly, by a Code node that throws. n8n 2.50.20 drops
 * the static data changes of a Code node that throws. Broken copies must fail, with
 * the file and the node named and no code text printed. REQ-041-AC1, REQ-041-AC2, REQ-030-AC5.
 */

const SCRIPT = join(ROOT, "scripts", "validate-workflows.mjs");
const DELIVERY = "Mock delivery and write-back";
const CLOSING = "Fail if not written back";
const MARKER = "UNIQUE-SOURCE-MARKER-7431";

type Files = Record<string, Workflow>;

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("LENDLOOP_")) delete env[key];
  }
  return env;
}

function validateCopy(change: (notify: Workflow, files: Files) => void) {
  const dir = mkdtempSync(join(tmpdir(), "lendloop-delivery-rule-"));
  try {
    cpSync(WORKFLOW_DIR, dir, { recursive: true });
    const files: Files = {};
    for (const name of readdirSync(dir)) files[name] = JSON.parse(readFileSync(join(dir, name), "utf8")) as Workflow;
    change(files[NOTIFY_FILE], files);
    for (const [name, workflow] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(workflow, null, 2));
    const result = spawnSync(process.execPath, [SCRIPT, "--dir", dir], { cwd: ROOT, encoding: "utf8", env: childEnv(), timeout: 60_000 });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function node(workflow: Workflow, name: string): N8nNode {
  const found = workflow.nodes.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no node named ${name}`);
  return found;
}

function source(workflow: Workflow, name: string): string {
  return node(workflow, name).parameters.jsCode as string;
}

function setSource(workflow: Workflow, name: string, code: string) {
  node(workflow, name).parameters.jsCode = code;
}

function expectFailure(result: { status: number | null; output: string }, fragment: string) {
  expect(result.status).not.toBeNull();
  expect(result.status).not.toBe(0);
  expect(result.output.toLowerCase()).toContain(fragment.toLowerCase());
  expect(result.output).not.toContain("validate:workflows ok");
  expect(result.output).toContain(NOTIFY_FILE);
}

describe("validate:workflows and the rule that the delivery node must not throw", () => {
  it("passes on the real exports, and the real delivery node holds no throw", () => {
    const real = JSON.parse(readFileSync(join(WORKFLOW_DIR, NOTIFY_FILE), "utf8")) as Workflow;
    expect(source(real, DELIVERY)).not.toMatch(/\bthrow\b/);
    expect(source(real, CLOSING)).toMatch(/\bthrow\b/);
    expect(real.connections[DELIVERY].main.flat().map((target) => target.node)).toEqual([CLOSING]);
  });

  it.each([
    ["a throw statement at the end", "\nthrow new Error('X');"],
    ["a throw in a function that is never called", "\nfunction unused() { throw new Error('X'); }"],
    ["a throw of a plain value", "\nif (false) throw 'x';"],
    ["a throw written with no space", "\nif (false) {throw(1);}"],
  ])("fails when the delivery node has %s", (_label, added) => {
    const result = validateCopy((notify) => setSource(notify, DELIVERY, source(notify, DELIVERY) + added));
    expectFailure(result, "loses the static data");
    expect(result.output).toContain(DELIVERY);
  });

  it("does not print the source of the delivery node", () => {
    const result = validateCopy((notify) => setSource(notify, DELIVERY, `${source(notify, DELIVERY)}\n// ${MARKER}\nthrow new Error('${MARKER}');`));
    expect(result.status).not.toBe(0);
    expect(result.output).not.toContain(MARKER);
  });

  it("fails when the delivery node was renamed", () => {
    const result = validateCopy((notify) => {
      node(notify, DELIVERY).name = "Deliver";
      notify.connections.Deliver = notify.connections[DELIVERY];
      delete notify.connections[DELIVERY];
      notify.connections["Respond accepted"].main[0][0].node = "Deliver";
    });
    expectFailure(result, "delivery node");
  });

  it("fails when the delivery node is not a Code node", () => {
    const result = validateCopy((notify) => {
      node(notify, DELIVERY).type = "n8n-nodes-base.noOp";
    });
    expectFailure(result, "delivery node");
  });

  it("fails when the delivery node has no source", () => {
    const result = validateCopy((notify) => {
      delete node(notify, DELIVERY).parameters.jsCode;
    });
    expectFailure(result, "delivery node");
  });

  it("fails when the delivery node leads nowhere", () => {
    const result = validateCopy((notify) => {
      notify.connections[DELIVERY] = { main: [[]] };
    });
    expectFailure(result, "must be followed");
  });

  it("fails when the delivery node leads only to a node that does not throw", () => {
    const result = validateCopy((notify) => {
      notify.connections[DELIVERY] = { main: [[{ node: "Respond refused", type: "main", index: 0 }]] };
    });
    expectFailure(result, "must be followed");
  });

  it("fails when another Code node that does not throw sits between the delivery node and the closing node", () => {
    const result = validateCopy((notify) => {
      notify.nodes.push({
        id: "x-between",
        name: "Pass along",
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        position: [1100, -100],
        parameters: { mode: "runOnceForAllItems", language: "javaScript", jsCode: "return $input.all();" },
      });
      notify.connections[DELIVERY] = { main: [[{ node: "Pass along", type: "main", index: 0 }]] };
      notify.connections["Pass along"] = { main: [[{ node: CLOSING, type: "main", index: 0 }]] };
    });
    expectFailure(result, "must be followed");
  });

  it.each([
    ["a Set node that still carries the throwing source", "n8n-nodes-base.set"],
    ["a NoOp node that still carries the throwing source", "n8n-nodes-base.noOp"],
  ])("fails when the node after the delivery node is %s", (_label, type) => {
    const result = validateCopy((notify) => {
      node(notify, CLOSING).type = type;
    });
    expectFailure(result, "must be followed");
  });

  it.each([
    ["only returns its input", "return $input.all();"],
    ["is empty", ""],
    ["names the word only in a different spelling", "return $input.all(); // thrown"],
  ])("fails when the closing node %s", (_label, code) => {
    const result = validateCopy((notify) => setSource(notify, CLOSING, code));
    expectFailure(result, "must be followed");
  });

  it("fails when the closing node has no source", () => {
    const result = validateCopy((notify) => {
      delete node(notify, CLOSING).parameters.jsCode;
    });
    expectFailure(result, "must be followed");
  });

  it("reports both problems when the delivery node throws and nothing follows it", () => {
    const result = validateCopy((notify) => {
      setSource(notify, DELIVERY, `${source(notify, DELIVERY)}\nthrow new Error('X');`);
      delete notify.connections[DELIVERY];
    });
    expectFailure(result, "loses the static data");
    expect(result.output.toLowerCase()).toContain("must be followed");
  });

  it("does not apply the rule to the other exports", () => {
    const result = validateCopy((_notify, files) => {
      const overdue = Object.values(files).find((workflow) => workflow.nodes.some((candidate) => candidate.name === "Process page"));
      if (!overdue) throw new Error("no overdue export");
      expect(source(overdue, "Process page")).toMatch(/\bthrow\b/);
    });
    expect(result.status).toBe(0);
    expect(result.output).toContain("validate:workflows ok");
  });
});
