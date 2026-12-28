import { describe, expect, it } from "vitest";

import { parseFailureReport } from "../../../convex/domain/automationContract";
import {
  API,
  ERRORS_FILE,
  NOTIFY_FILE,
  OVERDUE_FILE,
  codeOf,
  defaultEnv,
  firstJson,
  loadWorkflow,
  parsedBody,
  randomSecret,
  runCode,
  verifyCall,
  type HttpReply,
  type Json,
} from "./support";

/*
 * The error handler: what the sanitizer keeps and refuses, the suffix n8n adds to
 * an error thrown in a Code node, and the reporting node that never throws.
 * REQ-032-AC1, REQ-032-AC2, REQ-032-AC3, REQ-032-AC4, REQ-032-AC5, REQ-033-AC3, REQ-033-AC4.
 */

const errors = loadWorkflow(ERRORS_FILE);
const SANITIZE = codeOf(errors, "Sanitize failure");
const REPORT = codeOf(errors, "Report failure");
const STOP = codeOf(errors, "Stop if not reported");
const CLOSE = codeOf(loadWorkflow(NOTIFY_FILE), "Fail if not written back");
const FINISH = codeOf(loadWorkflow(OVERDUE_FILE), "Finish run");

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

type Sanitized = { eventId: string; idempotencyKey: string; failureClass: string; errorCode: string; workflowId?: string; executionId?: string; correlationId: string };

describe.each([
  ["plain Node", false],
  ["the task runner overrides", true],
])("the error handler in %s", (_name, taskRunner) => {
  async function sanitize(message: unknown, extra: { executionId?: unknown; workflowId?: unknown; execution?: unknown; workflow?: unknown } = {}): Promise<Sanitized> {
    const execution = extra.execution ?? { id: extra.executionId ?? "1234", error: { message } };
    const workflow = extra.workflow ?? { id: extra.workflowId ?? "LendLoopNotify01" };
    const result = await runCode(SANITIZE, { items: [{ json: { execution, workflow } as Json }], taskRunner });
    expect(result.error).toBeNull();
    return plain(firstJson(result)) as unknown as Sanitized;
  }

  const expectUnknown = (out: Sanitized, executionId = "1234") => {
    expect(out.errorCode).toBe("WORKFLOW_ERROR");
    expect(out.failureClass).toBe("unknown");
    expect(out.eventId).toBe(`fail_${executionId}`);
  };

  describe("the suffix n8n appends to an error thrown in a Code node", () => {
    it.each([
      ["[line 1]", "WRITEBACK_REJECTED evt_a [line 1]"],
      ["[line 12345]", "WRITEBACK_REJECTED evt_a [line 12345]"],
      ["[line 0]", "WRITEBACK_REJECTED evt_a [line 0]"],
      ["[line 007] (leading zeros)", "WRITEBACK_REJECTED evt_a [line 007]"],
      ["trailing white space after the suffix", "WRITEBACK_REJECTED evt_a [line 3]  \n"],
      ["leading white space before the code", "  WRITEBACK_REJECTED evt_a [line 3]"],
    ])("reads a known code with an id and %s", async (_label, message) => {
      const out = await sanitize(message);
      expect(out).toMatchObject({ errorCode: "WRITEBACK_REJECTED", failureClass: "permanent", eventId: "evt_a" });
    });

    it("reads a known code with the suffix and no id, and falls back to the execution for the event id", async () => {
      const out = await sanitize("WRITEBACK_REJECTED [line 3]");
      expect(out).toMatchObject({ errorCode: "WRITEBACK_REJECTED", eventId: "fail_1234" });
    });

    it("reads the same message without a suffix the same way", async () => {
      expect(await sanitize("WRITEBACK_REJECTED evt_a")).toMatchObject({ errorCode: "WRITEBACK_REJECTED", eventId: "evt_a" });
      expect(await sanitize("WRITEBACK_REJECTED")).toMatchObject({ errorCode: "WRITEBACK_REJECTED", eventId: "fail_1234" });
    });

    it.each([
      ["no digits", "WRITEBACK_REJECTED evt_a [line ]"],
      ["letters instead of digits", "WRITEBACK_REJECTED evt_a [line x]"],
      ["digits and letters", "WRITEBACK_REJECTED evt_a [line 3x]"],
      ["a minus sign", "WRITEBACK_REJECTED evt_a [line -3]"],
      ["a fraction", "WRITEBACK_REJECTED evt_a [line 3.5]"],
      ["a missing closing bracket", "WRITEBACK_REJECTED evt_a [line 3"],
      ["a missing opening bracket", "WRITEBACK_REJECTED evt_a line 3]"],
      ["round brackets", "WRITEBACK_REJECTED evt_a (line 3)"],
      ["extra text after the suffix", "WRITEBACK_REJECTED evt_a [line 3] extra"],
      ["extra text inside the suffix", "WRITEBACK_REJECTED evt_a [line 3 extra]"],
      ["a second suffix", "WRITEBACK_REJECTED evt_a [line 3][line 4]"],
      ["a second suffix with a space", "WRITEBACK_REJECTED evt_a [line 3] [line 4]"],
      ["a capital L", "WRITEBACK_REJECTED evt_a [Line 3]"],
      ["two spaces before the number", "WRITEBACK_REJECTED evt_a [line  3]"],
      ["no space before the bracket", "WRITEBACK_REJECTED evt_a[line 3]"],
      ["no space before the bracket and no id", "WRITEBACK_REJECTED[line 3]"],
      ["a column as well", "WRITEBACK_REJECTED evt_a [line 3:5]"],
      ["the word line only", "WRITEBACK_REJECTED evt_a [line]"],
      ["a newline before the suffix", "WRITEBACK_REJECTED evt_a\n[line 3]"],
      ["text on a second line", "WRITEBACK_REJECTED evt_a [line 3]\nsecond line"],
    ])("refuses %s", async (_label, message) => {
      expectUnknown(await sanitize(message));
    });

    it("refuses an unknown code even with the suffix, and does not take its id", async () => {
      const out = await sanitize("SOMETHING_ELSE evt_a [line 3]");
      expectUnknown(out);
      expect(JSON.stringify(out)).not.toContain("evt_a");
    });

    it("refuses an unknown code without the suffix", async () => {
      expectUnknown(await sanitize("SOMETHING_ELSE evt_a"));
    });

    it("refuses a known code in lower case or with a prefix or a suffix on the code", async () => {
      expectUnknown(await sanitize("writeback_rejected evt_a"));
      expectUnknown(await sanitize("XWRITEBACK_REJECTED evt_a"));
      expectUnknown(await sanitize("WRITEBACK_REJECTED_X evt_a"));
      expectUnknown(await sanitize("WRITEBACK-REJECTED evt_a"));
    });

    it.each(["constructor", "CONSTRUCTOR", "__proto__", "TOSTRING", "HASOWNPROPERTY"])("does not treat the name %s as a code", async (name) => {
      expectUnknown(await sanitize(`${name} evt_a`));
    });
  });

  describe("event ids in the message", () => {
    it.each([
      ["a dot", "evt.a"],
      ["a colon", "evt:a"],
      ["a slash", "evt/a"],
      ["a non-ASCII letter", "évt"],
      ["121 characters", "a".repeat(121)],
      ["two ids", "evt_a evt_b"],
      ["a url", "https://x.example/evt"],
      ["an equals sign", "k=v"],
    ])("refuses an id with %s", async (_label, id) => {
      expectUnknown(await sanitize(`WRITEBACK_REJECTED ${id}`));
    });

    it("refuses a message that carries other text on a second line", async () => {
      const out = await sanitize("WRITEBACK_REJECTED evt_a\nINJECTED-TEXT with more words");
      expectUnknown(out);
      expect(JSON.stringify(out)).not.toContain("INJECTED-TEXT");
    });

    it("keeps an id of exactly 120 characters", async () => {
      const id = "a".repeat(120);
      expect(await sanitize(`WRITEBACK_REJECTED ${id}`)).toMatchObject({ errorCode: "WRITEBACK_REJECTED", eventId: id });
    });

    it("keeps ids made of letters, digits, underscore and hyphen", async () => {
      expect(await sanitize("OVERDUE_QUERY_REJECTED ovq-run1-p2")).toMatchObject({ errorCode: "OVERDUE_QUERY_REJECTED", eventId: "ovq-run1-p2" });
    });
  });

  describe("failure classes", () => {
    it.each([
      ["WRITEBACK_RETRIES_EXHAUSTED", "transient"],
      ["OVERDUE_QUERY_RETRIES_EXHAUSTED", "transient"],
      ["WRITEBACK_REJECTED", "permanent"],
      ["WRITEBACK_CONFLICT", "permanent"],
      ["MOCK_DELIVERY_FAILED", "permanent"],
      ["OVERDUE_QUERY_REJECTED", "permanent"],
      ["OVERDUE_RESPONSE_INVALID", "permanent"],
      ["OVERDUE_CURSOR_REPEATED", "permanent"],
      ["OVERDUE_PAGE_LIMIT", "permanent"],
      ["OVERDUE_STATE_INVALID", "permanent"],
      ["AUTOMATION_NOT_CONFIGURED", "permanent"],
      ["REMINDER_RUN_INCOMPLETE", "unknown"],
      ["WORKFLOW_ERROR", "unknown"],
    ])("%s is %s", async (code, failureClass) => {
      expect(await sanitize(`${code} evt_a [line 4]`)).toMatchObject({ errorCode: code, failureClass });
    });
  });

  describe("messages that are not text", () => {
    it.each([
      ["a number", 5],
      ["null", null],
      ["an object", { text: "WRITEBACK_REJECTED" }],
      ["an array", ["WRITEBACK_REJECTED"]],
      ["nothing", undefined],
      ["an empty text", ""],
      ["white space only", "  \n "],
    ])("treats %s as an unknown failure", async (_label, message) => {
      expectUnknown(await sanitize(message));
    });

    it("handles an execution without an error, and a missing execution", async () => {
      expectUnknown(await sanitize(undefined, { execution: { id: "1234" } }));
      const out = await sanitize(undefined, { execution: "text", workflow: 5 });
      expect(out).toMatchObject({ errorCode: "WORKFLOW_ERROR", eventId: "fail_unknown", idempotencyKey: "fail:unknown:unknown", correlationId: "wf-unknown-ex-unknown" });
      expect(out.workflowId).toBeUndefined();
      expect(out.executionId).toBeUndefined();
    });

    it("handles an input with no item at all", async () => {
      const result = await runCode(SANITIZE, { items: [], taskRunner });
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toMatchObject({ errorCode: "WORKFLOW_ERROR", eventId: "fail_unknown" });
    });
  });

  describe("ids of the execution and the workflow", () => {
    it.each([
      ["a space", "12 34"],
      ["a slash", "a/b"],
      ["a dot", "1.5"],
      ["a colon", "a:b"],
      ["129 characters", "a".repeat(129)],
      ["empty text", ""],
    ])("leaves out an execution id with %s", async (_label, executionId) => {
      const out = await sanitize("WRITEBACK_REJECTED", { executionId });
      expect(out.executionId).toBeUndefined();
      expect(out.eventId).toBe("fail_unknown");
      expect(out.idempotencyKey).toBe("fail:unknown:LendLoopNotify01");
    });

    it("keeps a numeric execution id, including zero", async () => {
      expect((await sanitize("x", { executionId: 0 })).executionId).toBe("0");
      expect((await sanitize("x", { executionId: 98765 })).executionId).toBe("98765");
    });

    it("leaves out a workflow id with bad characters", async () => {
      const out = await sanitize("x", { workflowId: "wf id" });
      expect(out.workflowId).toBeUndefined();
      expect(out.idempotencyKey).toBe("fail:1234:unknown");
    });

    it("keeps the longest ids inside the limits of the report", async () => {
      const out = await sanitize("x", { executionId: "e".repeat(128), workflowId: "w".repeat(128) });
      expect(out.executionId).toHaveLength(128);
      expect(out.eventId).toBe(`fail_${"e".repeat(100)}`);
      expect(out.correlationId.length).toBeLessThanOrEqual(128);
      expect(out.eventId).toMatch(/^[!-~]{1,128}$/);
    });

    it("builds the same idempotency key for the same failed execution, and another for another one", async () => {
      const first = await sanitize("WRITEBACK_REJECTED evt_a");
      const same = await sanitize("WRITEBACK_REJECTED evt_a [line 2]");
      const otherExecution = await sanitize("WRITEBACK_REJECTED evt_a", { executionId: "1235" });
      const otherWorkflow = await sanitize("WRITEBACK_REJECTED evt_a", { workflowId: "LendLoopOverdue1" });
      expect(same.idempotencyKey).toBe(first.idempotencyKey);
      expect(otherExecution.idempotencyKey).not.toBe(first.idempotencyKey);
      expect(otherWorkflow.idempotencyKey).not.toBe(first.idempotencyKey);
    });
  });

  describe("what is never copied", () => {
    it("copies only the allowed fields, whatever else the failure carries", async () => {
      const marker = "SECRET-MARKER";
      const result = await runCode(SANITIZE, {
        items: [
          {
            json: {
              mode: "trigger",
              execution: {
                id: "1234",
                url: `https://n8n.example/execution/1234?k=${marker}`,
                retryOf: "12",
                lastNodeExecuted: "Mock delivery and write-back",
                error: { message: "WRITEBACK_REJECTED evt_a", stack: `Error: ${marker}\n at x`, name: "Error", description: marker, context: { body: marker } },
              },
              workflow: { id: "LendLoopNotify01", name: `LendLoop ${marker}` },
              headers: { "x-extra": marker },
              body: { toolName: marker },
            },
          },
        ],
        taskRunner,
      });
      const out = plain(firstJson(result));
      expect(JSON.stringify(out)).not.toContain(marker);
      expect(Object.keys(out).sort()).toEqual(["correlationId", "errorCode", "eventId", "executionId", "failureClass", "idempotencyKey", "workflowId"]);
    });

    it("never copies the text of an unknown message", async () => {
      const out = await sanitize("Cannot read properties of undefined (reading 'secret') at https://x.example/?token=abc");
      expectUnknown(out);
      expect(JSON.stringify(out)).not.toContain("token");
      expect(JSON.stringify(out)).not.toContain("secret");
    });
  });

  describe("from the end of the other workflows to the report", () => {
    const N8N_SUFFIX = " [line 9]";

    async function messageOf(run: Promise<{ error: Error | null }>): Promise<string> {
      const result = await run;
      expect(result.error).not.toBeNull();
      return `${result.error?.message ?? ""}${N8N_SUFFIX}`;
    }

    it("reads the error of the notification closing node, with the suffix n8n adds", async () => {
      const message = await messageOf(runCode(CLOSE, { items: [{ json: { failure: { code: "WRITEBACK_RETRIES_EXHAUSTED", eventId: "evt_borrow_request_created_k17abc" } } }], taskRunner }));
      expect(await sanitize(message)).toMatchObject({ errorCode: "WRITEBACK_RETRIES_EXHAUSTED", failureClass: "transient", eventId: "evt_borrow_request_created_k17abc" });
    });

    it("reads the error of the overdue finishing node, with the suffix n8n adds", async () => {
      const message = await messageOf(runCode(FINISH, { items: [{ json: { runId: "run1", totals: { failed: 1 } } }], taskRunner }));
      expect(message).toBe("REMINDER_RUN_INCOMPLETE ovr-run1 [line 9]");
      expect(await sanitize(message)).toMatchObject({ errorCode: "REMINDER_RUN_INCOMPLETE", failureClass: "unknown", eventId: "ovr-run1" });
    });

    it("reads the error of the stopping node as an unknown failure of this workflow", async () => {
      const message = await messageOf(runCode(STOP, { items: [{ json: { reported: false } }], taskRunner }));
      expect(message).toBe("REPORT_FAILED [line 9]");
      expectUnknown(await sanitize(message));
    });
  });

  describe("the report", () => {
    async function report(message: unknown, secret: string, http?: (index: number) => HttpReply) {
      const sanitized = await sanitize(message);
      return runCode(REPORT, {
        items: [{ json: sanitized as unknown as Json }],
        env: defaultEnv(secret),
        http: http ? (_call, index) => http(index) : () => ({ statusCode: 200, body: { ok: true, outcome: "recorded" } }),
        taskRunner,
      });
    }

    it.each([
      "WRITEBACK_CONFLICT evt_borrow_request_created_k17abc [line 7]",
      "WRITEBACK_REJECTED",
      "SOMETHING_ELSE evt_a",
      "",
      "OVERDUE_QUERY_REJECTED ovq-run1-p2 [line 30]",
    ])("sends a signed report that the contract accepts for the message %j", async (message) => {
      const secret = randomSecret();
      const result = await report(message, secret);
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toEqual({ reported: true, status: 200, code: null });
      expect(result.calls).toHaveLength(1);
      expect((await verifyCall(result.calls[0], secret, API.failures)).ok).toBe(true);
      const body = parsedBody(result.calls[0]);
      expect(parseFailureReport(body)).toMatchObject({ ok: true });
      expect(Object.keys(body).every((key) => ["schemaVersion", "eventId", "idempotencyKey", "failureClass", "errorCode", "workflowId", "executionId", "correlationId"].includes(key))).toBe(true);
    });

    it.each([500, 503, 429])("tries once only after status %i and does not throw", async (status) => {
      const result = await report("WRITEBACK_REJECTED", randomSecret(), () => ({ statusCode: status }));
      expect(result.error).toBeNull();
      expect(result.calls).toHaveLength(1);
      expect(result.sleeps).toHaveLength(0);
      expect(plain(firstJson(result))).toMatchObject({ reported: false, status });
    });

    it("tries once only after a network error and does not throw", async () => {
      const result = await report("WRITEBACK_REJECTED", randomSecret(), () => new Error("socket hang up"));
      expect(result.error).toBeNull();
      expect(result.calls).toHaveLength(1);
      expect(plain(firstJson(result))).toMatchObject({ reported: false, status: 0 });
    });

    it("does not throw on a refusal and returns its stable code only", async () => {
      const result = await report("WRITEBACK_REJECTED", randomSecret(), () => ({ statusCode: 409, body: { ok: false, code: "IDEMPOTENCY_CONFLICT", detail: "SECRET-MARKER" } }));
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toEqual({ reported: false, status: 409, code: "IDEMPOTENCY_CONFLICT" });
    });

    it("does not throw on an answer that is not JSON", async () => {
      const result = await report("WRITEBACK_REJECTED", randomSecret(), () => ({ statusCode: 200, body: "<html>" }));
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toEqual({ reported: true, status: 200, code: null });
    });

    it.each([
      ["no secret", {}],
      ["no address", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40) }],
      ["an address that is not allowed", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40), LENDLOOP_CONVEX_SITE_URL: "http://convex.example" }],
    ] as Array<[string, Record<string, string>]>)("does not throw and sends nothing with %s", async (_label, env) => {
      const sanitized = await sanitize("WRITEBACK_REJECTED");
      const result = await runCode(REPORT, { items: [{ json: sanitized as unknown as Json }], env, taskRunner });
      expect(result.error).toBeNull();
      expect(result.calls).toHaveLength(0);
      expect(plain(firstJson(result))).toEqual({ reported: false, code: "AUTOMATION_NOT_CONFIGURED" });
    });

    it("does not throw when the environment cannot be read", async () => {
      const result = await runCode(REPORT, { items: [{ json: { eventId: "fail_1" } }], env: "blocked", taskRunner });
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toEqual({ reported: false, code: "AUTOMATION_NOT_CONFIGURED" });
    });

    it("does not throw, and sends nothing, when the item it gets is empty", async () => {
      const result = await runCode(REPORT, { items: [{ json: {} }], env: defaultEnv(randomSecret()), taskRunner });
      expect(result.error).toBeNull();
      expect(result.calls).toHaveLength(0);
      expect(plain(firstJson(result))).toEqual({ reported: false, status: 0, code: "SIGNING_FAILED" });
    });

    it("does not throw when it gets no item", async () => {
      const result = await runCode(REPORT, { items: [], env: defaultEnv(randomSecret()), taskRunner });
      expect(result.error).toBeNull();
      expect(result.calls).toHaveLength(0);
    });
  });

  describe("the node that stops a run that was not reported", () => {
    it("ends quietly only when the report went through", async () => {
      const result = await runCode(STOP, { items: [{ json: { reported: true, status: 200, code: null } }], taskRunner });
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toEqual({ reported: true });
    });

    it.each([
      ["false", { reported: false, code: "X" }],
      ["the text true", { reported: "true" }],
      ["the number 1", { reported: 1 }],
      ["missing", {}],
    ])("fails the run when reported is %s", async (_label, json) => {
      const result = await runCode(STOP, { items: [{ json }], taskRunner });
      expect(result.error?.message).toBe("REPORT_FAILED");
    });

    it("fails the run when it gets no item", async () => {
      const result = await runCode(STOP, { items: [], taskRunner });
      expect(result.error?.message).toBe("REPORT_FAILED");
    });
  });
});
