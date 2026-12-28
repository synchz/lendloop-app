import { describe, expect, it } from "vitest";

import { parseFailureReport } from "../../../convex/domain/automationContract";
import {
  API,
  CONVEX_URL,
  ERRORS_FILE,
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
 * The error workflow's Code nodes: what it keeps of a failure, the signed report,
 * and that a failed report stops without starting anything. REQ-032-AC1..AC5,
 * REQ-030-AC6.
 */

const workflow = loadWorkflow(ERRORS_FILE);
const SANITIZE = codeOf(workflow, "Sanitize failure");
const REPORT = codeOf(workflow, "Report failure");
const STOP = codeOf(workflow, "Stop if not reported");

// An Error Trigger item as n8n delivers it, with everything a failure can carry.
// The planted values are fake markers: the tests look for them in what is kept.
function trigger(message: string, extra: Json = {}): { json: Json } {
  return {
    json: {
      execution: {
        id: "1234",
        url: "https://n8n.internal.example/workflow/LendLoopNotify01/executions/1234",
        retryOf: "1200",
        error: {
          message,
          stack: "Error: planted-stack-trace\n    at Object.<anonymous> (/home/node/planted.js:1:1)",
          name: "NodeOperationError",
          description: "planted-description",
          node: { name: "Mock delivery and write-back", parameters: { jsCode: "planted-source" } },
          headers: { "x-planted-header": "planted-header-value", "x-lendloop-signature": `v1=${"ab".repeat(32)}` },
        },
        lastNodeExecuted: "Mock delivery and write-back",
        mode: "webhook",
        ...extra,
      },
      workflow: { id: "LendLoopNotify01", name: "LendLoop request notification" },
      payload: { toolName: "planted-tool", recipient: "planted.person@example.test" },
    },
  };
}

const PLANTED = [
  "planted-stack-trace",
  "planted-description",
  "planted-source",
  "planted-header",
  "planted-tool",
  "planted.person",
  "ab".repeat(32),
  "n8n.internal.example",
  "/home/node",
  "NodeOperationError",
  "webhook",
  "1200",
];

async function sanitize(message: string, extra: Json = {}) {
  return firstJson(await runCode(SANITIZE, { items: [trigger(message, extra)] }));
}

describe("sanitizing a failure", () => {
  it("keeps only workflow id, execution id, event id when known, class, a stable code and a correlation id", async () => {
    const out = await sanitize("WRITEBACK_RETRIES_EXHAUSTED evt_borrow_request_created_k17abc");
    expect(out).toEqual({
      eventId: "evt_borrow_request_created_k17abc",
      idempotencyKey: "fail:1234:LendLoopNotify01",
      failureClass: "transient",
      errorCode: "WRITEBACK_RETRIES_EXHAUSTED",
      workflowId: "LendLoopNotify01",
      executionId: "1234",
      correlationId: "wf-LendLoopNotify01-ex-1234",
    });
  });

  it("drops headers, signatures, payloads, messages, stack traces, addresses and urls", async () => {
    for (const message of [
      "WRITEBACK_CONFLICT evt_borrow_request_created_k17abc",
      "something exploded: planted-description",
      "",
    ]) {
      const text = JSON.stringify(await sanitize(message));
      for (const planted of PLANTED) expect(text).not.toContain(planted);
      expect(text).not.toContain("stack");
    }
  });

  it("outputs nothing but the allowed keys", async () => {
    const allowed = ["correlationId", "errorCode", "eventId", "executionId", "failureClass", "idempotencyKey", "workflowId"];
    for (const message of ["WRITEBACK_REJECTED evt_a1", "garbage", "OVERDUE_PAGE_LIMIT"]) {
      const out = await sanitize(message);
      expect(Object.keys(out).every((key) => allowed.includes(key))).toBe(true);
    }
  });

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
  ])("classifies %s as %s", async (code, failureClass) => {
    const out = await sanitize(code);
    expect(out).toMatchObject({ errorCode: code, failureClass });
  });

  it("uses an event id only when the message carries one", async () => {
    expect((await sanitize("WRITEBACK_CONFLICT evt_x_1")).eventId).toBe("evt_x_1");
    expect((await sanitize("WRITEBACK_CONFLICT")).eventId).toBe("fail_1234");
  });

  it.each([
    "Cannot read properties of undefined (reading 'x')",
    "WRITEBACK_CONFLICT evt_x secret=abc",
    "WRITEBACK_CONFLICT evt.x:1",
    "UNKNOWN_CODE evt_x_1",
    "writeback_conflict evt_x_1",
    "__proto__",
    "constructor",
    "WRITEBACK_CONFLICT evt_x_1 and more text",
    `WRITEBACK_CONFLICT ${"e".repeat(121)}`,
  ])("reports a message that is not one of ours as WORKFLOW_ERROR, class unknown: %s", async (message) => {
    const out = await sanitize(message);
    expect(out).toMatchObject({ errorCode: "WORKFLOW_ERROR", failureClass: "unknown", eventId: "fail_1234" });
  });

  /*
   * n8n 2.50.20 appends " [line N]" to the message of an error thrown in a Code node, so the Error Trigger
   * delivered "WRITEBACK_REJECTED evt_borrow_request_created_livef5108a976a0d [line 11]" (found in the live check).
   * That exact suffix is accepted and dropped; anything else around the code and the id still falls back.
   */
  describe("the line suffix that n8n 2.50.20 appends to the message of an error thrown in a Code node", () => {
    const LIVE_EVENT_ID = "evt_borrow_request_created_livef5108a976a0d";

    it("reads the code and keeps the event id, and does not copy the suffix", async () => {
      const out = await sanitize(`WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11]`);
      expect(out).toEqual({
        eventId: LIVE_EVENT_ID,
        idempotencyKey: "fail:1234:LendLoopNotify01",
        failureClass: "permanent",
        errorCode: "WRITEBACK_REJECTED",
        workflowId: "LendLoopNotify01",
        executionId: "1234",
        correlationId: "wf-LendLoopNotify01-ex-1234",
      });
      const text = JSON.stringify(out);
      expect(text).not.toContain("line");
      expect(text).not.toContain("[");
    });

    it("reads a code that has the suffix and no id, with the id of the failure's own shape", async () => {
      expect(await sanitize("WRITEBACK_REJECTED [line 11]")).toMatchObject({
        errorCode: "WRITEBACK_REJECTED",
        failureClass: "permanent",
        eventId: "fail_1234",
      });
    });

    it.each([
      ["WRITEBACK_RETRIES_EXHAUSTED", "transient"],
      ["WRITEBACK_CONFLICT", "permanent"],
      ["MOCK_DELIVERY_FAILED", "permanent"],
      ["AUTOMATION_NOT_CONFIGURED", "permanent"],
      ["OVERDUE_QUERY_RETRIES_EXHAUSTED", "transient"],
      ["REMINDER_RUN_INCOMPLETE", "unknown"],
    ])("reads %s with an id and the suffix, class %s", async (code, failureClass) => {
      expect(await sanitize(`${code} evt_x_1 [line 4]`)).toMatchObject({ errorCode: code, failureClass, eventId: "evt_x_1" });
    });

    it.each(["[line 0]", "[line 7]", "[line 123456]"])("accepts any run of digits: %s", async (suffix) => {
      expect(await sanitize(`WRITEBACK_CONFLICT evt_x_1 ${suffix}`)).toMatchObject({
        errorCode: "WRITEBACK_CONFLICT",
        eventId: "evt_x_1",
      });
    });

    it("reads it the same under the task runner's replaced functions", async () => {
      const out = firstJson(
        await runCode(SANITIZE, { items: [trigger(`WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11]`)], taskRunner: true }),
      );
      expect(out).toMatchObject({ errorCode: "WRITEBACK_REJECTED", failureClass: "permanent", eventId: LIVE_EVENT_ID });
    });

    it("produces a report Convex's failure parser accepts", async () => {
      const out = await sanitize(`WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11]`);
      expect(parseFailureReport({ schemaVersion: 1, ...out }).ok).toBe(true);
    });

    // Any other text next to the suffix is still not one of ours.
    it.each([
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11] and more text`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11] secret=abc`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11] [line 12]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11][line 12]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11]\nplanted-description`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11]]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} extra [line 11]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 11`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line ]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 1a]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line -1]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line 1.5]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [line  11]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [LINE 11]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} [lines 11]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID}  [line 11]`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID}[line 11]`,
      `WRITEBACK_REJECTED[line 11]`,
      `WRITEBACK_REJECTED [line 11] ${LIVE_EVENT_ID}`,
      `[line 11] WRITEBACK_REJECTED ${LIVE_EVENT_ID}`,
      `WRITEBACK_REJECTED line 11`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} line 11`,
      `WRITEBACK_REJECTED ${LIVE_EVENT_ID} (line 11)`,
      `UNKNOWN_CODE ${LIVE_EVENT_ID} [line 11]`,
      `Cannot read properties of undefined (reading 'x') [line 11]`,
      "[line 11]",
    ])("still reports WORKFLOW_ERROR, class unknown, for %j", async (message) => {
      const out = await sanitize(message);
      expect(out).toMatchObject({ errorCode: "WORKFLOW_ERROR", failureClass: "unknown", eventId: "fail_1234" });
      const text = JSON.stringify(out);
      expect(text).not.toContain(LIVE_EVENT_ID);
      expect(text).not.toContain("planted-description");
    });
  });

  it("falls back to safe values when the trigger data is missing or odd", async () => {
    const empty = firstJson(await runCode(SANITIZE, { items: [{ json: {} }] }));
    expect(empty).toMatchObject({ errorCode: "WORKFLOW_ERROR", failureClass: "unknown", eventId: "fail_unknown" });
    const odd = firstJson(await runCode(SANITIZE, { items: [{ json: { execution: "x", workflow: 5 } }] }));
    expect(odd).toMatchObject({ errorCode: "WORKFLOW_ERROR" });
    const hostile = firstJson(
      await runCode(SANITIZE, {
        items: [{ json: { execution: { id: "a b/../c", error: { message: 5 } }, workflow: { id: "x".repeat(200) } } }],
      }),
    );
    expect(hostile.executionId).toBeUndefined();
    expect(hostile.workflowId).toBeUndefined();
    expect(hostile.eventId).toBe("fail_unknown");
  });

  it("produces something Convex's failure parser accepts", async () => {
    for (const message of ["WRITEBACK_RETRIES_EXHAUSTED evt_borrow_request_created_k17abc", "garbage", "OVERDUE_PAGE_LIMIT"]) {
      const out = await sanitize(message);
      const body = { schemaVersion: 1, ...out };
      expect(parseFailureReport(body).ok).toBe(true);
    }
  });

  it("keeps the key inside the contract's length for long ids", async () => {
    const out = await sanitize("WRITEBACK_CONFLICT evt_a", { id: "9".repeat(128) });
    expect(String(out.idempotencyKey).length).toBeLessThanOrEqual(200);
    expect(String(out.eventId).length).toBeLessThanOrEqual(128);
    expect(parseFailureReport({ schemaVersion: 1, ...out }).ok).toBe(true);
  });
});

describe("reporting a failure", () => {
  async function report(secret: string, http?: HttpReply, env: Record<string, string> | "blocked" = defaultEnv(secret)) {
    const item = { json: await sanitize("WRITEBACK_RETRIES_EXHAUSTED evt_borrow_request_created_k17abc") };
    return runCode(REPORT, { items: [item], env, http: http ? () => http : undefined });
  }

  it("sends one signed POST to the failures path, which Convex's own verifier accepts", async () => {
    const secret = randomSecret();
    const result = await report(secret, { statusCode: 200, body: { ok: true, outcome: "recorded" } });
    expect(result.error).toBeNull();
    expect(firstJson(result)).toEqual({ reported: true, status: 200, code: null });
    expect(result.calls).toHaveLength(1);
    const call = result.calls[0];
    expect(call.url).toBe(`${CONVEX_URL}${API.failures}`);
    expect((await verifyCall(call, secret, API.failures)).ok).toBe(true);
    const body = parsedBody(call);
    expect(parseFailureReport(body)).toMatchObject({ ok: true });
    expect(Object.keys(body).sort()).toEqual([
      "correlationId",
      "errorCode",
      "eventId",
      "executionId",
      "failureClass",
      "idempotencyKey",
      "schemaVersion",
      "workflowId",
    ]);
    expect(call.headers["X-LendLoop-Event-Id"]).toBe("evt_borrow_request_created_k17abc");
    for (const planted of PLANTED) expect(call.body).not.toContain(planted);
  });

  it("makes one attempt only, whatever the answer, and never throws", async () => {
    const secret = randomSecret();
    const replies: HttpReply[] = [
      { statusCode: 503 },
      { statusCode: 429 },
      { statusCode: 400, body: { ok: false, code: "INVALID_PAYLOAD" } },
      new Error("ECONNRESET"),
    ];
    for (const reply of replies) {
      const result = await report(secret, reply);
      expect(result.error).toBeNull();
      expect(result.calls).toHaveLength(1);
      expect(result.sleeps).toEqual([]);
      expect(firstJson(result).reported).toBe(false);
    }
  });

  it("reports the stable code of a refusal, not its body", async () => {
    const secret = randomSecret();
    const result = await report(secret, { statusCode: 409, body: { ok: false, code: "IDEMPOTENCY_KEY_REUSED", detail: "planted-detail" } });
    expect(firstJson(result)).toEqual({ reported: false, status: 409, code: "IDEMPOTENCY_KEY_REUSED" });
  });

  it("does not throw when the secret, the address or the environment is unavailable", async () => {
    const secret = randomSecret();
    const cases: Array<Record<string, string> | "blocked"> = [
      {},
      { LENDLOOP_WEBHOOK_SECRET: secret },
      { LENDLOOP_CONVEX_SITE_URL: CONVEX_URL },
      "blocked",
    ];
    for (const env of cases) {
      const result = await report(secret, undefined, env);
      expect(result.error).toBeNull();
      expect(result.calls).toHaveLength(0);
      expect(firstJson(result)).toEqual({ reported: false, code: "AUTOMATION_NOT_CONFIGURED" });
    }
  });

  it("does not throw when the input is not what the sanitize step produces", async () => {
    const secret = randomSecret();
    const result = await runCode(REPORT, { items: [{ json: { eventId: "bad id" } }], env: defaultEnv(secret) });
    expect(result.error).toBeNull();
    expect(firstJson(result).reported).toBe(false);
  });
});

describe("stopping", () => {
  it("passes a reported failure on and stops the run quietly", async () => {
    const result = await runCode(STOP, { items: [{ json: { reported: true, status: 200, code: null } }] });
    expect(result.error).toBeNull();
    expect(firstJson(result)).toEqual({ reported: true });
  });

  it("ends the run as failed, with a stable code, when the report did not get through", async () => {
    for (const json of [{ reported: false, status: 503, code: null }, { reported: false, code: "AUTOMATION_NOT_CONFIGURED" }, {}]) {
      const result = await runCode(STOP, { items: [{ json }] });
      expect(result.error?.message).toBe("REPORT_FAILED");
      expect(result.calls).toHaveLength(0);
    }
  });

  it("is the last node: nothing follows it, and it has no error workflow of its own", () => {
    expect(workflow.connections["Stop if not reported"]).toBeUndefined();
    expect(workflow.settings.errorWorkflow).toBeUndefined();
  });
});
