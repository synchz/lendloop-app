import { describe, expect, it } from "vitest";

import {
  parseEventWriteback,
  parseFailureReport,
  parseOverdueQuery,
  parseReminderWriteback,
} from "../../../convex/domain/automationContract";
import {
  API,
  CONVEX_URL,
  ERRORS_FILE,
  EVENT_TYPES,
  NOTIFY_FILE,
  NOW_S,
  OVERDUE_FILE,
  TASK_RUNNER_OVERRIDES,
  codeOf,
  defaultEnv,
  eventOfType,
  extractShared,
  firstJson,
  loadWorkflow,
  parsedBody,
  randomSecret,
  runCode,
  validEvent,
  verifyCall,
  webhookItem,
  type HttpCall,
  type HttpReply,
  type Json,
  type WebhookInput,
} from "./support";

/*
 * The Code nodes, run the way the n8n task runner runs them. Before the code of
 * every node the runner replaces Object.getPrototypeOf, Reflect.getPrototypeOf,
 * Object.setPrototypeOf, Reflect.setPrototypeOf, Object.defineProperty and
 * Object.defineProperties with stubs. These tests run each node inside a separate
 * vm context whose first statements are those replacements, so a node that relies
 * on one of them fails here the way it fails inside n8n (found in the live check
 * against n8n 2.50.20: every signed request with a JSON body was refused with
 * INVALID_PAYLOAD and every outgoing signature failed with SIGNING_FAILED).
 * REQ-025-AC1..AC3, REQ-030-AC3, REQ-030-AC4, REQ-031-AC1, REQ-032-AC1, REQ-033-AC1.
 */

const notify = loadWorkflow(NOTIFY_FILE);
const overdue = loadWorkflow(OVERDUE_FILE);
const errors = loadWorkflow(ERRORS_FILE);

const VERIFY = codeOf(notify, "Verify request");
const DELIVER = codeOf(notify, "Mock delivery and write-back");
const START = codeOf(overdue, "Start run");
const PROCESS = codeOf(overdue, "Process page");
const FINISH = codeOf(overdue, "Finish run");
const SANITIZE = codeOf(errors, "Sanitize failure");
const REPORT = codeOf(errors, "Report failure");

const ALL_CODE = [notify, overdue, errors].flatMap((workflow) =>
  workflow.nodes
    .filter((node) => node.type === "n8n-nodes-base.code")
    .map((node): [string, string] => [`${workflow.name}: ${node.name}`, node.parameters.jsCode as string]),
);

// Results come out of another realm: compare plain copies.
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe("the task runner harness", () => {
  const probe =
    "return [{ json: { proto: Object.getPrototypeOf({}) === Object.prototype, reflect: Reflect.getPrototypeOf({}) === Object.prototype, set: Object.setPrototypeOf({}, null), define: Object.keys(Object.defineProperty({}, 'a', { value: 1, enumerable: true })).length } }];";

  it("applies the six replacements inside the node", async () => {
    const result = await runCode(probe, { taskRunner: true });
    expect(plain(firstJson(result))).toEqual({ proto: false, reflect: false, set: false, define: 0 });
    expect(TASK_RUNNER_OVERRIDES.split("\n")).toHaveLength(6);
  });

  it("leaves the code of the test process alone", async () => {
    await runCode(probe, { taskRunner: true });
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    expect(Reflect.getPrototypeOf({})).toBe(Object.prototype);
    expect(Object.keys(Object.defineProperty({}, "a", { value: 1, enumerable: true }))).toEqual(["a"]);
    expect(plain(firstJson(await runCode(probe)))).toEqual({ proto: true, reflect: true, set: {}, define: 1 });
  });
});

describe("the exports do not rely on the functions the task runner replaces", () => {
  it.each(ALL_CODE)("%s", (_label, code) => {
    expect(code).not.toMatch(/\b(getPrototypeOf|setPrototypeOf|defineProperty|defineProperties|captureStackTrace|prepareStackTrace)\b/);
  });
});

describe("the shared canonical form, with and without the task runner", () => {
  const block = extractShared(VERIFY);

  async function canonicalOf(expression: string, taskRunner: boolean, before = "", items: Array<{ json: Json }> = [{ json: {} }]) {
    const code = `${block}\n${before}\nreturn [{ json: { out: canonical(${expression}) } }];`;
    return firstJson(await runCode(code, { taskRunner, items })).out;
  }

  const accepted: Array<[string, string, string]> = [
    ["a plain object", "{ b: 1, a: [1, { c: 2 }] }", '{"a":[1,{"c":2}],"b":1}'],
    ["a null-prototype object", "Object.assign(Object.create(null), { b: 1, a: 2 })", '{"a":2,"b":1}'],
    ["parsed JSON with a constructor key", `JSON.parse('{"constructor":1,"a":2}')`, '{"a":2,"constructor":1}'],
    ["parsed JSON with a __proto__ key", `JSON.parse('{"__proto__":1,"a":2}')`, '{"__proto__":1,"a":2}'],
    ["objects in an array", "[{ a: 1 }, { b: null }]", '[{"a":1},{"b":null}]'],
  ];
  const refused: Array<[string, string]> = [
    ["a Map", "new Map()"],
    ["a Set", "new Set()"],
    ["a RegExp", "new RegExp('a')"],
    ["an Error", "new Error('x')"],
    ["a class instance", "new (class Box { constructor() { this.a = 1; } })()"],
    ["an object whose prototype is another object", "Object.create({ a: 1 })"],
    ["an object whose prototype has a null prototype", "Object.create(Object.create(null))"],
    ["a Map inside an object", "{ a: new Map() }"],
  ];

  describe.each([
    ["plain Node", false],
    ["the task runner", true],
  ])("in %s", (_name, taskRunner) => {
    it.each(accepted)("accepts %s", async (_label, expression, expected) => {
      expect(await canonicalOf(expression, taskRunner)).toBe(expected);
    });

    it.each(refused)("refuses %s", async (_label, expression) => {
      expect(await canonicalOf(expression, taskRunner)).toBeNull();
    });

    it("refuses a Date", async () => {
      expect(await canonicalOf("$input.first().json.when", taskRunner, "", [{ json: { when: new Date(0) } }])).toBeNull();
      expect(await canonicalOf("$input.first().json.when", taskRunner, "", [{ json: { when: { at: new Date(0) } } }])).toBeNull();
    });
  });

  describe("without the __proto__ accessor (fallback to the constructor)", () => {
    const strip = "delete Object.prototype.__proto__;";

    it.each([
      ["a plain object", "{ b: 1, a: 2 }", '{"a":2,"b":1}'],
      ["a null-prototype object", "Object.assign(Object.create(null), { b: 1, a: 2 })", '{"a":2,"b":1}'],
    ])("still accepts %s", async (_label, expression, expected) => {
      expect(await canonicalOf(expression, true, strip)).toBe(expected);
    });

    it.each([
      ["a Map", "new Map()"],
      ["a class instance", "new (class Box { constructor() { this.a = 1; } })()"],
    ])("still refuses %s", async (_label, expression) => {
      expect(await canonicalOf(expression, true, strip)).toBeNull();
    });
  });

  it("is what failed before: the old prototype check refuses every object under the task runner", async () => {
    const oldCheck = "const proto = Object.getPrototypeOf(v);\n  if (proto !== Object.prototype && proto !== null) return null;";
    const old = block.replace("if (!plainObject(v)) return null;", oldCheck);
    expect(old).not.toBe(block);
    const run = async (taskRunner: boolean) =>
      firstJson(await runCode(`${old}\nreturn [{ json: { out: canonical({ a: 1 }) } }];`, { taskRunner })).out;
    expect(await run(false)).toBe('{"a":1}');
    expect(await run(true)).toBeNull();
  });
});

describe("request notification under the task runner", () => {
  async function verify(input: WebhookInput, staticData?: Json) {
    return runCode(VERIFY, {
      items: [webhookItem(input)],
      env: defaultEnv(input.secret),
      ...(staticData ? { staticData } : {}),
      taskRunner: true,
    });
  }

  it("accepts a valid signed event", async () => {
    const secret = randomSecret();
    const result = await verify({ secret });
    expect(result.error).toBeNull();
    expect(plain(firstJson(result))).toEqual({
      accepted: true,
      status: 200,
      outcome: "accepted",
      action: "process",
      event: {
        eventId: "evt_borrow_request_created_k17abc",
        eventType: "borrow_request.created",
        recipientRole: "lender",
        idempotencyKey: "borrow_request.created:k17abc",
      },
    });
    expect(result.calls).toHaveLength(0);
  });

  it.each(EVENT_TYPES)("accepts %s", async (eventType) => {
    const secret = randomSecret();
    const json = plain(firstJson(await verify({ secret, body: eventOfType(eventType) })));
    expect(json.accepted).toBe(true);
    expect((json.event as Json).eventType).toBe(eventType);
  });

  const refusals: Array<[string, (secret: string) => WebhookInput, string, number]> = [
    ["an event id header that differs from the body", (secret) => ({ secret, headerEventId: "evt_other_event" }), "EVENT_ID_MISMATCH", 400],
    ["schema version 2", (secret) => ({ secret, body: validEvent((event) => (event.schemaVersion = 2)) }), "UNSUPPORTED_VERSION", 400],
    ["an unknown field", (secret) => ({ secret, body: validEvent((event) => (event.extra = 1)) }), "INVALID_PAYLOAD", 400],
    [
      "a body that is not in canonical form",
      (secret) => {
        const body = validEvent();
        const descending = Object.fromEntries(Object.entries(body).sort(([a], [b]) => (a < b ? 1 : -1)));
        return { secret, body, text: JSON.stringify(descending) };
      },
      "INVALID_PAYLOAD",
      400,
    ],
    ["a bad signature", (secret) => ({ secret, signature: `v1=${"0".repeat(64)}` }), "INVALID_SIGNATURE", 401],
    ["a stale timestamp", (secret) => ({ secret, timestamp: NOW_S - 301 }), "STALE_TIMESTAMP", 401],
    ["a timestamp from the future", (secret) => ({ secret, timestamp: NOW_S + 301 }), "STALE_TIMESTAMP", 401],
  ];

  it.each(refusals)("refuses %s with its stable code", async (_label, build, code, status) => {
    const secret = randomSecret();
    const result = await verify(build(secret));
    expect(result.error).toBeNull();
    expect(plain(firstJson(result))).toEqual({ accepted: false, status, code });
    expect(result.calls).toHaveLength(0);
    expect(result.staticData).toEqual({});
  });

  it("delivers, signs the write-back, and answers the same event again as a duplicate", async () => {
    const secret = randomSecret();
    const staticData: Json = {};

    const first = await verify({ secret }, staticData);
    expect(plain(firstJson(first))).toMatchObject({ accepted: true, outcome: "accepted", action: "process" });

    const delivered = await runCode(DELIVER, {
      items: [{ json: firstJson(first) }],
      env: defaultEnv(secret),
      staticData,
      taskRunner: true,
    });
    expect(delivered.error).toBeNull();
    expect(plain(firstJson(delivered))).toEqual({
      eventId: "evt_borrow_request_created_k17abc",
      outcome: "sent",
      writeback: "ok",
      attempts: 1,
    });
    expect(delivered.calls).toHaveLength(1);
    const call = delivered.calls[0];
    expect(call.url).toBe(`${CONVEX_URL}${API.eventsWriteback}`);
    expect(call.headers["X-LendLoop-Signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
    expect((await verifyCall(call, secret, API.eventsWriteback)).ok).toBe(true);
    const body = parsedBody(call);
    expect(body).toMatchObject({ eventId: "evt_borrow_request_created_k17abc", outcome: "sent" });
    expect(parseEventWriteback(body)).toMatchObject({ ok: true });

    const again = await verify({ secret }, staticData);
    expect(plain(firstJson(again))).toMatchObject({ accepted: true, status: 200, outcome: "duplicate", action: "none" });
  });
});

describe("daily overdue under the task runner", () => {
  const DATE = "2026-12-28";
  const entry = { reminderKey: `req1:${DATE}`, requestId: "req1", toolName: "Cordless drill", endDate: "2026-12-20", recipientUserId: "user1" };

  function http(call: HttpCall): HttpReply {
    if (call.url === `${CONVEX_URL}${API.overdueQuery}`) {
      return { statusCode: 200, body: { ok: true, schemaVersion: 1, reminderDateUtc: DATE, items: [entry], nextCursor: null } };
    }
    return { statusCode: 200, body: { ok: true, outcome: "recorded" } };
  }

  it("signs the page query and the reminder write-back, and finishes the run", async () => {
    const secret = randomSecret();
    const common = { env: defaultEnv(secret), staticData: {} as Json, http, taskRunner: true };

    const start = await runCode(START, { ...common, items: [{ json: {} }] });
    expect(start.error).toBeNull();

    const page = await runCode(PROCESS, { ...common, items: [{ json: firstJson(start) }] });
    expect(page.error).toBeNull();
    expect(page.calls).toHaveLength(2);

    const [query, reminder] = page.calls;
    expect(query.url).toBe(`${CONVEX_URL}${API.overdueQuery}`);
    expect(query.headers["X-LendLoop-Signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
    expect((await verifyCall(query, secret, API.overdueQuery)).ok).toBe(true);
    expect(parseOverdueQuery(parsedBody(query))).toMatchObject({ ok: true });

    expect(reminder.url).toBe(`${CONVEX_URL}${API.remindersWriteback}`);
    expect((await verifyCall(reminder, secret, API.remindersWriteback)).ok).toBe(true);
    expect(parsedBody(reminder)).toMatchObject({ idempotencyKey: `req1:${DATE}`, outcome: "sent" });
    expect(parseReminderWriteback(parsedBody(reminder))).toMatchObject({ ok: true });

    const state = plain(firstJson(page));
    expect(state).toMatchObject({ more: false, totals: { items: 1, sent: 1, failed: 0, invalid: 0 } });

    const finish = await runCode(FINISH, { ...common, items: [{ json: state }] });
    expect(finish.error).toBeNull();
    expect(plain(firstJson(finish))).toMatchObject({ completed: true, totals: { sent: 1 } });
  });
});

describe("error handler under the task runner", () => {
  it("builds the sanitized report and sends it signed", async () => {
    const secret = randomSecret();
    const sanitized = await runCode(SANITIZE, {
      items: [
        {
          json: {
            execution: { id: "1234", error: { message: "WRITEBACK_RETRIES_EXHAUSTED evt_borrow_request_created_k17abc" } },
            workflow: { id: "LendLoopNotify01" },
          },
        },
      ],
      taskRunner: true,
    });
    expect(sanitized.error).toBeNull();

    const reported = await runCode(REPORT, {
      items: [{ json: firstJson(sanitized) }],
      env: defaultEnv(secret),
      http: () => ({ statusCode: 200, body: { ok: true, outcome: "recorded" } }),
      taskRunner: true,
    });
    expect(reported.error).toBeNull();
    expect(plain(firstJson(reported))).toEqual({ reported: true, status: 200, code: null });
    expect(reported.calls).toHaveLength(1);
    const call = reported.calls[0];
    expect(call.url).toBe(`${CONVEX_URL}${API.failures}`);
    expect(call.headers["X-LendLoop-Signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
    expect((await verifyCall(call, secret, API.failures)).ok).toBe(true);
    const body = parsedBody(call);
    expect(body).toMatchObject({ eventId: "evt_borrow_request_created_k17abc", errorCode: "WRITEBACK_RETRIES_EXHAUSTED", failureClass: "transient" });
    expect(parseFailureReport(body)).toMatchObject({ ok: true });
  });
});
