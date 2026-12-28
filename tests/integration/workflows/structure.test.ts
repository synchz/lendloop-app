import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ERRORS_FILE,
  NOTIFY_FILE,
  OVERDUE_FILE,
  WORKFLOW_DIR,
  extractShared,
  loadWorkflow,
  nodeByName,
  type N8nNode,
  type Workflow,
} from "./support";

/*
 * The three required exports are parsed from the repository and checked for the
 * facts the contract fixes: the webhook path, the 09:00 UTC schedule, the error
 * workflow links, the settings, and that nothing in them is a secret.
 * REQ-041-AC1, REQ-041-AC2, REQ-031-AC1, REQ-032-AC1, REQ-025-AC5.
 */

const notify = loadWorkflow(NOTIFY_FILE);
const overdue = loadWorkflow(OVERDUE_FILE);
const errors = loadWorkflow(ERRORS_FILE);
const all: Array<[string, Workflow]> = [
  [NOTIFY_FILE, notify],
  [OVERDUE_FILE, overdue],
  [ERRORS_FILE, errors],
];

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...args: string[]) => unknown;

function nodesOfType(workflow: Workflow, type: string): N8nNode[] {
  return workflow.nodes.filter((node) => node.type === type);
}

function codeNodes(workflow: Workflow): N8nNode[] {
  return nodesOfType(workflow, "n8n-nodes-base.code");
}

describe("the export files", () => {
  it("are exactly the three required workflows", () => {
    expect(readdirSync(WORKFLOW_DIR).filter((name) => name.endsWith(".json")).sort()).toEqual(
      [ERRORS_FILE, OVERDUE_FILE, NOTIFY_FILE].sort(),
    );
  });

  it.each(all)("%s is a workflow with a fixed string id, a name, nodes, connections and settings", (_file, workflow) => {
    expect(typeof workflow.id).toBe("string");
    expect(workflow.id).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(workflow.name.length).toBeGreaterThan(0);
    expect(workflow.nodes.length).toBeGreaterThan(0);
    expect(typeof workflow.connections).toBe("object");
    expect(typeof workflow.settings).toBe("object");
  });

  it("have distinct ids and names", () => {
    expect(new Set(all.map(([, workflow]) => workflow.id)).size).toBe(3);
    expect(new Set(all.map(([, workflow]) => workflow.name)).size).toBe(3);
  });

  it.each(all)("%s has unique node names and ids, and every connection points at a node", (_file, workflow) => {
    const names = workflow.nodes.map((node) => node.name);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(workflow.nodes.map((node) => node.id)).size).toBe(workflow.nodes.length);
    for (const [source, outputs] of Object.entries(workflow.connections)) {
      expect(names).toContain(source);
      for (const branch of outputs.main) for (const target of branch) expect(names).toContain(target.node);
    }
  });

  it.each(all)("%s: every node is reachable from its trigger", (_file, workflow) => {
    const trigger = workflow.nodes.filter((node) => /(webhook|scheduleTrigger|errorTrigger)$/.test(node.type));
    expect(trigger).toHaveLength(1);
    const seen = new Set<string>([trigger[0].name]);
    const queue = [trigger[0].name];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      for (const branch of workflow.connections[current]?.main ?? []) {
        for (const target of branch) {
          if (!seen.has(target.node)) {
            seen.add(target.node);
            queue.push(target.node);
          }
        }
      }
    }
    expect([...seen].sort()).toEqual(workflow.nodes.map((node) => node.name).sort());
  });

  it.each(all)("%s is exported inactive, with no static data, pinned data or credentials", (_file, workflow) => {
    expect(workflow.active).toBe(false);
    expect(workflow.staticData).toBeUndefined();
    expect(Object.keys(workflow.pinData ?? {})).toHaveLength(0);
    for (const node of workflow.nodes) expect(node.credentials).toBeUndefined();
  });

  it.each(all)("%s saves no execution data and no manual runs, and has a timeout", (_file, workflow) => {
    expect(workflow.settings.saveDataSuccessExecution).toBe("none");
    expect(workflow.settings.saveManualExecutions).toBe(false);
    expect(workflow.settings.saveExecutionProgress).toBe(false);
    expect(typeof workflow.settings.executionTimeout).toBe("number");
    expect(workflow.settings.timezone).toBe("UTC");
  });
});

describe("request notification export", () => {
  it("has one Webhook node: POST, path lendloop/v1/events, answered by a Respond node, raw body kept", () => {
    const webhooks = nodesOfType(notify, "n8n-nodes-base.webhook");
    expect(webhooks).toHaveLength(1);
    const parameters = webhooks[0].parameters;
    expect(parameters.httpMethod).toBe("POST");
    expect(parameters.path).toBe("lendloop/v1/events");
    expect(parameters.responseMode).toBe("responseNode");
    expect((parameters.options as { rawBody?: boolean }).rawBody).toBe(true);
    expect(nodesOfType(notify, "n8n-nodes-base.respondToWebhook").length).toBeGreaterThanOrEqual(2);
  });

  it("checks the request before anything else: the webhook feeds the verification node first", () => {
    expect(notify.connections["Webhook"].main[0].map((target) => target.node)).toEqual(["Verify request"]);
    expect(notify.connections["Verify request"].main[0].map((target) => target.node)).toEqual(["Accepted?"]);
    // Delivery is reached only through the accepted branch and the success response.
    const accepted = notify.connections["Accepted?"].main;
    expect(accepted[0].map((target) => target.node)).toEqual(["Respond accepted"]);
    expect(accepted[1].map((target) => target.node)).toEqual(["Respond refused"]);
    expect(notify.connections["Respond accepted"].main[0].map((target) => target.node)).toEqual([
      "Mock delivery and write-back",
    ]);
    expect(notify.connections["Respond refused"]).toBeUndefined();
  });

  it("ends a failed run in a node after the delivery node, so the delivery node keeps its static data", () => {
    // n8n 2.50.20 drops the static data changes of a Code node that throws. The delivery node finishes normally
    // and returns a failure marker; "Fail if not written back" throws, so the run still ends as failed and the
    // error workflow still reports it.
    const delivery = nodeByName(notify, "Mock delivery and write-back");
    const closing = nodeByName(notify, "Fail if not written back");
    expect(delivery.type).toBe("n8n-nodes-base.code");
    expect(closing.type).toBe("n8n-nodes-base.code");
    expect(notify.connections["Mock delivery and write-back"].main).toHaveLength(1);
    expect(notify.connections["Mock delivery and write-back"].main[0].map((target) => target.node)).toEqual([
      "Fail if not written back",
    ]);
    // It is the last node, and it is the only node of this workflow that throws.
    expect(notify.connections["Fail if not written back"]).toBeUndefined();
    expect(delivery.parameters.jsCode as string).not.toMatch(/\bthrow\b/);
    expect(closing.parameters.jsCode as string).toMatch(/throw new Error\(/);
    for (const node of codeNodes(notify).filter((candidate) => candidate.name !== closing.name)) {
      expect(node.parameters.jsCode as string).not.toMatch(/\bthrow\b/);
    }
  });

  it("answers a refusal with the stable code and the status the verification chose", () => {
    const refused = nodeByName(notify, "Respond refused").parameters;
    expect(refused.responseBody).toContain("$json.code");
    expect((refused.options as { responseCode?: string }).responseCode).toBe("={{ $json.status }}");
  });
});

describe("daily overdue export", () => {
  it("has one Schedule Trigger at 09:00 every day, and the workflow runs in UTC", () => {
    const triggers = nodesOfType(overdue, "n8n-nodes-base.scheduleTrigger");
    expect(triggers).toHaveLength(1);
    expect(triggers[0].parameters).toEqual({
      rule: { interval: [{ field: "cronExpression", expression: "0 9 * * *" }] },
    });
    expect(overdue.settings.timezone).toBe("UTC");
    expect(nodesOfType(overdue, "n8n-nodes-base.webhook")).toHaveLength(0);
  });

  it("pages until the cursor is null: the page node loops back while more pages exist", () => {
    expect(overdue.connections["More pages?"].main[0].map((target) => target.node)).toEqual(["Process page"]);
    expect(overdue.connections["More pages?"].main[1].map((target) => target.node)).toEqual(["Finish run"]);
    const condition = JSON.stringify(nodeByName(overdue, "More pages?").parameters);
    expect(condition).toContain("$json.more");
  });

  it("has a run time limit that is shorter than the 30 minute reservation", () => {
    expect(overdue.settings.executionTimeout).toBeLessThan(30 * 60);
  });
});

describe("error handler export", () => {
  it("has one Error Trigger and reports through sanitize, report and stop nodes", () => {
    expect(nodesOfType(errors, "n8n-nodes-base.errorTrigger")).toHaveLength(1);
    const names = errors.nodes.map((node) => node.name);
    expect(names).toEqual(["Error Trigger", "Sanitize failure", "Report failure", "Stop if not reported"]);
  });

  it("links both workflows to the handler and the handler to nothing", () => {
    expect(notify.settings.errorWorkflow).toBe(errors.id);
    expect(overdue.settings.errorWorkflow).toBe(errors.id);
    expect(errors.settings.errorWorkflow).toBeUndefined();
    expect(JSON.stringify(errors)).not.toContain(notify.id);
    expect(JSON.stringify(errors)).not.toContain(overdue.id);
  });

  it("cannot start another workflow or itself", () => {
    const types = errors.nodes.map((node) => node.type);
    expect(types).not.toContain("n8n-nodes-base.executeWorkflow");
    expect(types).not.toContain("n8n-nodes-base.webhook");
    expect(types).not.toContain("n8n-nodes-base.scheduleTrigger");
    // Its own id appears nowhere in what it does (nodes, settings, connections).
    const body = JSON.stringify({ nodes: errors.nodes, settings: errors.settings, connections: errors.connections });
    expect(body).not.toContain(errors.id);
  });

  it("keeps error runs so a failed report stays visible", () => {
    expect(errors.settings.saveDataErrorExecution).toBe("all");
  });
});

describe("Code nodes", () => {
  const nodes = all.flatMap(([file, workflow]) =>
    codeNodes(workflow).map((node): [string, N8nNode] => [`${file}: ${node.name}`, node]),
  );

  it("exist in every workflow", () => {
    expect(nodes).toHaveLength(9);
  });

  it.each(nodes)("%s compiles, never logs and never evaluates text", (_label, node) => {
    const code = node.parameters.jsCode as string;
    expect(node.parameters.language).toBe("javaScript");
    expect(() => new AsyncFunction(code)).not.toThrow();
    expect(code).not.toContain("console.");
    expect(code).not.toContain("eval(");
  });

  it("carry one identical shared helper block wherever it is used", () => {
    const blocks = nodes
      .map(([, node]) => node.parameters.jsCode as string)
      .filter((code) => code.includes("LENDLOOP-SHARED"))
      .map((code) => extractShared(code));
    expect(blocks.length).toBe(4);
    expect(new Set(blocks).size).toBe(1);
  });

  it("read the secret and the address only through $env, by name", () => {
    const joined = nodes.map(([, node]) => node.parameters.jsCode as string).join("\n");
    expect(joined).toContain("readEnv('LENDLOOP_WEBHOOK_SECRET')");
    expect(joined).toContain("readEnv('LENDLOOP_CONVEX_SITE_URL')");
    expect(joined).not.toMatch(/process\.env/);
    // The only module they ask for is crypto.
    const requires = [...joined.matchAll(/require\('([^']+)'\)/g)].map((match) => match[1]);
    expect(new Set(requires)).toEqual(new Set(["crypto"]));
  });
});

describe("no secret material in the exports", () => {
  it.each(all)("%s holds no signature, token, key, address or populated Authorization header", (file) => {
    const text = readFileSync(join(WORKFLOW_DIR, file), "utf8");
    expect(text).not.toMatch(/v1=[0-9a-f]{64}/);
    expect(text).not.toMatch(/[0-9a-fA-F]{40,}/);
    expect(text).not.toMatch(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/);
    expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./);
    expect(text).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(text).not.toMatch(/https?:\/\/[^\s"'/]*:[^\s"'/@]*@/);
    expect(text).not.toMatch(/LENDLOOP_WEBHOOK_SECRET\s*[:=]\s*['"][^'"]/);
    expect(text.toLowerCase()).not.toContain('"authorization"');
  });
});
