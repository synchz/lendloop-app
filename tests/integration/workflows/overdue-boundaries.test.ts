import { describe, expect, it } from "vitest";

import { parseOverdueQuery, parseReminderWriteback } from "../../../convex/domain/automationContract";
import {
  API,
  CONVEX_URL,
  NOW_MS,
  OVERDUE_FILE,
  codeOf,
  defaultEnv,
  firstJson,
  loadWorkflow,
  parsedBody,
  randomSecret,
  runCode,
  verifyCall,
  type Clock,
  type HttpCall,
  type HttpReply,
  type Item,
  type Json,
  type RunOptions,
  type RunResult,
} from "./support";

/*
 * The daily overdue workflow: paging limits, cursor handling, the same-day rerun,
 * the final 409, the time budget and the closing node. Nothing before the static
 * data is touched may leave a trace in it. REQ-030-AC1, REQ-030-AC2, REQ-030-AC3,
 * REQ-030-AC4, REQ-030-AC5, REQ-030-AC6, REQ-031-AC3, REQ-031-AC4, REQ-031-AC5, REQ-031-AC6.
 */

const overdue = loadWorkflow(OVERDUE_FILE);
const START = codeOf(overdue, "Start run");
const PROCESS = codeOf(overdue, "Process page");
const FINISH = codeOf(overdue, "Finish run");

const DATE = "2026-12-28";
const NEXT_DATE = "2026-12-29";
const DAY_MS = 86_400_000;
const QUERY_URL = `${CONVEX_URL}${API.overdueQuery}`;
const WRITEBACK_URL = `${CONVEX_URL}${API.remindersWriteback}`;

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function reply(statusCode: number, body: unknown = { ok: true, outcome: "recorded" }): HttpReply {
  return { statusCode, body };
}

function entry(name: string | number, date = DATE): Json {
  const requestId = typeof name === "number" ? `r${name}` : name;
  return { reminderKey: `${requestId}:${date}`, requestId, toolName: "Cordless drill", endDate: "2026-12-20", recipientUserId: "user1" };
}

// A page answer. A value of undefined in `over` removes the field.
function pageBody(items: unknown[], over: Json = {}): Json {
  const body: Json = { ok: true, schemaVersion: 1, reminderDateUtc: DATE, items, nextCursor: null, ...over };
  for (const key of Object.keys(body)) if (body[key] === undefined) delete body[key];
  return body;
}

function state(over: Json = {}): Json {
  const st: Json = {
    runId: "run1",
    startedAtMs: NOW_MS,
    page: 1,
    cursor: null,
    more: false,
    totals: { items: 0, sent: 0, duplicates: 0, conflicts: 0, failed: 0, invalid: 0, deferred: 0 },
    ...over,
  };
  for (const key of Object.keys(st)) if (st[key] === undefined) delete st[key];
  return st;
}

type Handlers = {
  query?: (call: HttpCall, index: number) => HttpReply;
  writeback?: (call: HttpCall, index: number) => HttpReply;
};

// Routes by address and counts the calls of each kind.
function serve(handlers: Handlers = {}): (call: HttpCall) => HttpReply {
  let queries = 0;
  let writebacks = 0;
  return (call) => {
    if (call.url === QUERY_URL) {
      const answer = handlers.query ? handlers.query(call, queries) : reply(200, pageBody([]));
      queries += 1;
      return answer;
    }
    const answer = handlers.writeback ? handlers.writeback(call, writebacks) : reply(200);
    writebacks += 1;
    return answer;
  };
}

const queriesOf = (result: { calls: HttpCall[] }) => result.calls.filter((call) => call.url === QUERY_URL);
const writebacksOf = (result: { calls: HttpCall[] }) => result.calls.filter((call) => call.url === WRITEBACK_URL);

describe.each([
  ["plain Node", false],
  ["the task runner overrides", true],
])("the daily overdue workflow in %s", (_name, taskRunner) => {
  type Context = { secret: string; sd: Json };
  const context = (): Context => ({ secret: randomSecret(), sd: {} });

  async function processPage(c: Context, st: Json, http: (call: HttpCall) => HttpReply, extra: Partial<RunOptions> = {}) {
    return runCode(PROCESS, { items: [{ json: st }], env: defaultEnv(c.secret), staticData: c.sd, http, taskRunner, ...extra });
  }

  function expectStop(result: RunResult, message: string | RegExp) {
    expect(result.output).toBeNull();
    expect(result.error).not.toBeNull();
    if (typeof message === "string") expect(result.error?.message).toBe(message);
    else expect(result.error?.message).toMatch(message);
  }

  const totalsOf = (result: RunResult) => plain(firstJson(result).totals as Json);

  describe("a state the node does not accept", () => {
    const bad: Array<[string, (st: Json) => void]> = [
      ["a page of 0", (st) => (st.page = 0)],
      ["a negative page", (st) => (st.page = -1)],
      ["a fractional page", (st) => (st.page = 1.5)],
      ["a page given as text", (st) => (st.page = "1")],
      ["a missing page", (st) => delete st.page],
      ["a run id with an underscore", (st) => (st.runId = "a_b")],
      ["a run id with a space", (st) => (st.runId = "a b")],
      ["an empty run id", (st) => (st.runId = "")],
      ["a run id of 81 characters", (st) => (st.runId = "a".repeat(81))],
      ["a run id that is not text", (st) => (st.runId = 5)],
      ["a missing run id", (st) => delete st.runId],
      ["a cursor that is a number", (st) => (st.cursor = 5)],
      ["a cursor that is an object", (st) => (st.cursor = {})],
      ["a missing cursor", (st) => delete st.cursor],
    ];

    it.each(bad)("stops with %s before anything is sent or stored", async (_label, change) => {
      const c = context();
      const st = state();
      change(st);
      const result = await processPage(c, st, serve());
      expectStop(result, "OVERDUE_STATE_INVALID");
      expect(result.calls).toHaveLength(0);
      expect(c.sd).toEqual({});
    });

    it.each([
      ["no item", [] as Item[]],
      ["an item that is null", [{ json: null as unknown as Json }]],
      ["an item that is a list", [{ json: [] as unknown as Json }]],
    ])("stops with %s", async (_label, items) => {
      const c = context();
      const result = await runCode(PROCESS, { items, env: defaultEnv(c.secret), staticData: c.sd, http: serve(), taskRunner });
      expectStop(result, "OVERDUE_STATE_INVALID");
      expect(result.calls).toHaveLength(0);
    });

    it("accepts a run id of exactly 80 characters", async () => {
      const c = context();
      const result = await processPage(c, state({ runId: "a".repeat(80) }), serve());
      expect(result.error).toBeNull();
      expect(parsedBody(queriesOf(result)[0]).eventId).toBe(`ovq-${"a".repeat(80)}-p1`);
    });
  });

  describe("the page limit", () => {
    it("runs page 200", async () => {
      const c = context();
      const result = await processPage(c, state({ page: 200 }), serve());
      expect(result.error).toBeNull();
      expect(parsedBody(queriesOf(result)[0]).eventId).toBe("ovq-run1-p200");
      expect(plain(firstJson(result))).toMatchObject({ page: 201, more: false });
    });

    it.each([201, 202, 1000, Number.MAX_SAFE_INTEGER])("stops at page %i before anything is sent or stored", async (page) => {
      const c = context();
      const result = await processPage(c, state({ page }), serve());
      expectStop(result, "OVERDUE_PAGE_LIMIT");
      expect(result.calls).toHaveLength(0);
      expect(c.sd).toEqual({});
    });

    it("judges the state and the page limit before the configuration", async () => {
      const c = context();
      expectStop(await processPage(c, state({ page: 201 }), serve(), { env: {} }), "OVERDUE_PAGE_LIMIT");
      expectStop(await processPage(c, state({ page: 0 }), serve(), { env: {} }), "OVERDUE_STATE_INVALID");
      expectStop(await processPage(c, state(), serve(), { env: {} }), "AUTOMATION_NOT_CONFIGURED");
    });

    it("stops a run whose server never ends the paging, after exactly 200 queries", async () => {
      const c = context();
      const started = plain(firstJson(await runCode(START, { taskRunner })));
      const http = serve({
        query: (call) => reply(200, pageBody([], { nextCursor: `c${/-p(\d+)$/.exec(String(parsedBody(call).eventId))?.[1]}` })),
      });
      let st: Json = started;
      let queries = 0;
      let last: RunResult | null = null;
      for (let step = 0; step < 300; step += 1) {
        last = await processPage(c, st, http);
        queries += queriesOf(last).length;
        if (last.error) break;
        st = plain(firstJson(last));
        expect(st.more).toBe(true);
      }
      expect(queries).toBe(200);
      expect(last).not.toBeNull();
      expectStop(last as RunResult, "OVERDUE_PAGE_LIMIT");
    }, 60_000);
  });

  describe("the configuration", () => {
    it.each([
      ["no secret", {}],
      ["a secret of 31 bytes", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(31), LENDLOOP_CONVEX_SITE_URL: CONVEX_URL }],
      ["no address", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40) }],
      ["a plain http address on another host", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40), LENDLOOP_CONVEX_SITE_URL: "http://convex.example" }],
      ["an address with a path", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40), LENDLOOP_CONVEX_SITE_URL: "https://convex.example/api" }],
    ] as Array<[string, Record<string, string>]>)("stops with %s and sends nothing", async (_label, env) => {
      const c = context();
      const result = await processPage(c, state(), serve(), { env });
      expectStop(result, "AUTOMATION_NOT_CONFIGURED");
      expect(result.calls).toHaveLength(0);
      expect(c.sd).toEqual({});
    });

    it("stops when the environment cannot be read", async () => {
      const result = await processPage(context(), state(), serve(), { env: "blocked" });
      expectStop(result, "AUTOMATION_NOT_CONFIGURED");
    });
  });

  describe("the signed query", () => {
    it("sends the first page without a cursor and later pages with one, and every query verifies", async () => {
      const c = context();
      const first = await processPage(c, state(), serve());
      const firstQuery = queriesOf(first)[0];
      expect(parsedBody(firstQuery)).toEqual({ schemaVersion: 1, eventId: "ovq-run1-p1", limit: 50 });
      expect(parseOverdueQuery(parsedBody(firstQuery))).toMatchObject({ ok: true });
      expect((await verifyCall(firstQuery, c.secret, API.overdueQuery)).ok).toBe(true);

      const third = await processPage(c, state({ page: 3, cursor: "c2" }), serve());
      const thirdQuery = queriesOf(third)[0];
      expect(parsedBody(thirdQuery)).toEqual({ schemaVersion: 1, eventId: "ovq-run1-p3", limit: 50, cursor: "c2" });
      expect(parseOverdueQuery(parsedBody(thirdQuery))).toMatchObject({ ok: true });
      expect((await verifyCall(thirdQuery, c.secret, API.overdueQuery)).ok).toBe(true);
    });

    it.each([400, 401, 403, 404, 409, 422])("stops for good on status %i after one call", async (status) => {
      const c = context();
      const result = await processPage(c, state(), serve({ query: () => reply(status, { ok: false, code: "REFUSED" }) }));
      expectStop(result, "OVERDUE_QUERY_REJECTED ovq-run1-p1");
      expect(result.calls).toHaveLength(1);
      expect(result.sleeps).toHaveLength(0);
      expect(c.sd).toEqual({});
    });

    it.each([429, 500, 502, 503, 504, 0])("tries five times on status %i with growing waits, then stops", async (status) => {
      const c = context();
      const query = (): HttpReply => (status === 0 ? new Error("timeout") : reply(status, null));
      const result = await processPage(c, state(), serve({ query }));
      expectStop(result, "OVERDUE_QUERY_RETRIES_EXHAUSTED ovq-run1-p1");
      expect(result.calls).toHaveLength(5);
      expect(result.sleeps).toEqual([2000, 5000, 15000, 45000]);
      expect(new Set(result.calls.map((call) => call.body)).size).toBe(1);
      expect(new Set(result.calls.map((call) => call.headers["X-LendLoop-Event-Id"])).size).toBe(1);
      expect((await verifyCall(result.calls[0], c.secret, API.overdueQuery, NOW_MS)).ok).toBe(true);
      expect((await verifyCall(result.calls[1], c.secret, API.overdueQuery, NOW_MS + 2000)).ok).toBe(true);
      expect(c.sd).toEqual({});
    });

    it("goes on after a timeout and two refusals that can be retried", async () => {
      const c = context();
      const query = (_call: HttpCall, index: number): HttpReply => (index === 0 ? new Error("timeout") : index === 1 ? reply(503, null) : reply(200, pageBody([entry(1)])));
      const result = await processPage(c, state(), serve({ query }));
      expect(result.error).toBeNull();
      expect(result.sleeps.slice(0, 2)).toEqual([2000, 5000]);
      expect(queriesOf(result)).toHaveLength(3);
      expect(totalsOf(result)).toMatchObject({ items: 1, sent: 1 });
    });

    it("stops for good if a retry meets a final refusal", async () => {
      const c = context();
      const result = await processPage(c, state(), serve({ query: (_call, index) => (index === 0 ? reply(503, null) : reply(403)) }));
      expectStop(result, "OVERDUE_QUERY_REJECTED ovq-run1-p1");
      expect(queriesOf(result)).toHaveLength(2);
    });
  });

  describe("an answer the node does not accept", () => {
    const fiftyOne = Array.from({ length: 51 }, (_v, index) => entry(index));
    const answers: Array<[string, unknown]> = [
      ["ok false", pageBody([], { ok: false })],
      ["ok given as text", pageBody([], { ok: "true" })],
      ["schema version 2", pageBody([], { schemaVersion: 2 })],
      ["a month 13", pageBody([], { reminderDateUtc: "2026-13-01" })],
      ["a day written first", pageBody([], { reminderDateUtc: "28-12-2026" })],
      ["a date with a time", pageBody([], { reminderDateUtc: "2026-12-28T00:00:00Z" })],
      ["a date that is a number", pageBody([], { reminderDateUtc: 20261228 })],
      ["items that are null", pageBody([], { items: null })],
      ["items that are an object", pageBody([], { items: {} })],
      ["items that are text", pageBody([], { items: "x" })],
      ["51 items", pageBody(fiftyOne)],
      ["no next cursor field", pageBody([], { nextCursor: undefined })],
      ["a cursor with a space", pageBody([], { nextCursor: "has space" })],
      ["a cursor of 129 characters", pageBody([], { nextCursor: "a".repeat(129) })],
      ["a cursor that is a number", pageBody([], { nextCursor: 5 })],
      ["an empty cursor", pageBody([], { nextCursor: "" })],
      ["a body that is not JSON", "not json"],
      ["a body that is a list", []],
      ["a body that is null", null],
    ];

    it.each(answers)("stops with %s before the static data is touched", async (_label, body) => {
      const c = context();
      const result = await processPage(c, state(), serve({ query: () => reply(200, body) }));
      expectStop(result, "OVERDUE_RESPONSE_INVALID ovq-run1-p1");
      expect(result.calls).toHaveLength(1);
      expect(c.sd).toEqual({});
    });

    it("accepts 50 items and a cursor of 128 characters", async () => {
      const c = context();
      const items = Array.from({ length: 50 }, (_v, index) => entry(index));
      const result = await processPage(c, state(), serve({ query: () => reply(200, pageBody(items, { nextCursor: "n".repeat(128) })) }));
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toMatchObject({ more: true, cursor: "n".repeat(128), page: 2 });
      expect(totalsOf(result)).toMatchObject({ items: 50, sent: 50, invalid: 0 });
      expect(writebacksOf(result)).toHaveLength(50);
      expect(plain(c.sd.mockReminders)).toHaveLength(50);
    });
  });

  describe("the cursor", () => {
    it("stops when the server answers with the cursor it was given", async () => {
      const c = context();
      const result = await processPage(c, state({ page: 2, cursor: "c1" }), serve({ query: () => reply(200, pageBody([entry(1)], { nextCursor: "c1" })) }));
      expectStop(result, "OVERDUE_CURSOR_REPEATED ovq-run1-p2");
      expect(result.calls).toHaveLength(1);
      expect(c.sd).toEqual({});
    });

    it("does not call a missing cursor a repeat", async () => {
      const c = context();
      const result = await processPage(c, state(), serve());
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toMatchObject({ more: false, cursor: null, page: 2 });
    });

    it("hands the next cursor on and counts the page", async () => {
      const c = context();
      const result = await processPage(c, state({ page: 4, cursor: "c3" }), serve({ query: () => reply(200, pageBody([], { nextCursor: "c4" })) }));
      expect(plain(firstJson(result))).toMatchObject({ runId: "run1", startedAtMs: NOW_MS, page: 5, cursor: "c4", more: true, reminderDateUtc: DATE });
    });

    it("stops a server that repeats a cursor on the second page, with the first page already recorded and the second not", async () => {
      const c = context();
      const http = serve({ query: (_call, index) => reply(200, pageBody(index === 0 ? [entry(1)] : [entry(2)], { nextCursor: "same" })) });
      const first = await processPage(c, state(), http);
      expect(first.error).toBeNull();
      expect(plain(firstJson(first))).toMatchObject({ page: 2, cursor: "same", more: true });
      const second = await processPage(c, plain(firstJson(first)), http);
      expectStop(second, "OVERDUE_CURSOR_REPEATED ovq-run1-p2");
      expect(Object.keys(plain(c.sd.reminders as Json))).toEqual([`k:r1:${DATE}`]);
    });
  });

  describe("paging through a whole run", () => {
    it("follows the cursors, signs every page with its own event id and ends complete", async () => {
      const c = context();
      const started = plain(firstJson(await runCode(START, { taskRunner })));
      const pageOf = (call: HttpCall) => Number(/-p(\d+)$/.exec(String(parsedBody(call).eventId))?.[1]);
      const http = serve({ query: (call) => reply(200, pageBody([entry(pageOf(call))], { nextCursor: pageOf(call) < 3 ? `c${pageOf(call)}` : null })) });
      let st: Json = started;
      const queries: HttpCall[] = [];
      for (let step = 0; step < 10; step += 1) {
        const result = await processPage(c, st, http);
        expect(result.error).toBeNull();
        queries.push(...queriesOf(result));
        st = plain(firstJson(result));
        if (st.more !== true) break;
      }
      expect(queries.map((call) => parsedBody(call).cursor)).toEqual([undefined, "c1", "c2"]);
      expect(new Set(queries.map((call) => parsedBody(call).eventId)).size).toBe(3);
      expect(st).toMatchObject({ more: false, page: 4, totals: { items: 3, sent: 3, failed: 0 } });
      const finished = await runCode(FINISH, { items: [{ json: st }], taskRunner });
      expect(plain(firstJson(finished))).toMatchObject({ completed: true });
    });

    it("keeps what an earlier page recorded when a later page is refused", async () => {
      const c = context();
      const http = serve({ query: (_call, index) => (index === 0 ? reply(200, pageBody([entry(1)], { nextCursor: "c1" })) : reply(403)) });
      const first = await processPage(c, state(), http);
      const second = await processPage(c, plain(firstJson(first)), http);
      expectStop(second, "OVERDUE_QUERY_REJECTED ovq-run1-p2");
      expect(plain(c.sd.reminders)).toMatchObject({ [`k:r1:${DATE}`]: { writeback: "done" } });
    });
  });

  describe("a reminder write-back", () => {
    it("is signed, accepted by the contract, and recorded once", async () => {
      const c = context();
      const result = await processPage(c, state(), serve({ query: () => reply(200, pageBody([entry(1)])) }));
      expect(result.error).toBeNull();
      const [call] = writebacksOf(result);
      expect((await verifyCall(call, c.secret, API.remindersWriteback)).ok).toBe(true);
      const body = parsedBody(call);
      expect(body).toEqual({ schemaVersion: 1, eventId: `rem_r1_${DATE}`, idempotencyKey: `r1:${DATE}`, requestId: "r1", reminderDateUtc: DATE, outcome: "sent" });
      expect(parseReminderWriteback(body)).toMatchObject({ ok: true });
      expect(plain(c.sd.reminders)).toMatchObject({ [`k:r1:${DATE}`]: { writeback: "done" } });
      const mock = plain(c.sd.mockReminders) as Array<Json>;
      expect(mock).toHaveLength(1);
      expect(Object.keys(mock[0]).sort()).toEqual(["at", "reminderKey"]);
    });

    it.each([NOW_MS, Date.UTC(2026, 11, 29, 0, 0, 0), Date.UTC(2026, 11, 28, 23, 59, 59, 999)])(
      "takes the date from the server answer and not from the clock of n8n (clock %i)",
      async (now) => {
        const c = context();
        const clock: Clock = { now };
        const result = await processPage(c, state(), serve({ query: () => reply(200, pageBody([entry(1)])) }), { clock });
        const body = parsedBody(writebacksOf(result)[0]);
        expect(body).toMatchObject({ reminderDateUtc: DATE, idempotencyKey: `r1:${DATE}`, eventId: `rem_r1_${DATE}` });
      },
    );

    it("never sends more than the contract names", async () => {
      const c = context();
      const result = await processPage(c, state(), serve({ query: () => reply(200, pageBody([entry(1)])) }));
      const body = parsedBody(writebacksOf(result)[0]);
      expect(Object.keys(body).sort()).toEqual(["eventId", "idempotencyKey", "outcome", "reminderDateUtc", "requestId", "schemaVersion"]);
    });
  });

  describe("the same reminder day, run again", () => {
    const withOne = (writeback?: Handlers["writeback"]) => serve({ query: () => reply(200, pageBody([entry(1)])), ...(writeback ? { writeback } : {}) });

    it("a second run sends the query and nothing else, and adds no second mock record", async () => {
      const c = context();
      const first = await processPage(c, state(), withOne());
      expect(totalsOf(first)).toMatchObject({ sent: 1, duplicates: 0 });
      const second = await processPage(c, state({ runId: "run2" }), withOne());
      expect(second.error).toBeNull();
      expect(second.calls).toHaveLength(1);
      expect(queriesOf(second)).toHaveLength(1);
      expect(totalsOf(second)).toMatchObject({ items: 1, sent: 0, duplicates: 1, failed: 0 });
      expect(plain(c.sd.mockReminders)).toHaveLength(1);
      const finished = await runCode(FINISH, { items: [{ json: plain(firstJson(second)) }], taskRunner });
      expect(finished.error).toBeNull();
    });

    it("the same page twice in one run is still one delivery", async () => {
      const c = context();
      const http = serve({ query: () => reply(200, pageBody([entry(1), entry(1)])) });
      const result = await processPage(c, state(), http);
      expect(totalsOf(result)).toMatchObject({ items: 2, sent: 1, duplicates: 1 });
      expect(writebacksOf(result)).toHaveLength(1);
      expect(plain(c.sd.mockReminders)).toHaveLength(1);
    });

    it("a refused write-back with 409 CALLBACK_STATE_CONFLICT is final: counted as a conflict, not retried, not a failed run", async () => {
      const c = context();
      const first = await processPage(c, state(), withOne(() => reply(409, { ok: false, code: "CALLBACK_STATE_CONFLICT" })));
      expect(first.error).toBeNull();
      expect(writebacksOf(first)).toHaveLength(1);
      expect(first.sleeps).toHaveLength(0);
      expect(totalsOf(first)).toMatchObject({ conflicts: 1, failed: 0, sent: 0 });
      expect(plain(c.sd.reminders)).toMatchObject({ [`k:r1:${DATE}`]: { writeback: "done" } });
      const finished = await runCode(FINISH, { items: [{ json: plain(firstJson(first)) }], taskRunner });
      expect(finished.error).toBeNull();
      expect(plain(firstJson(finished))).toMatchObject({ completed: true });

      const again = await processPage(c, state({ runId: "run2" }), withOne());
      expect(totalsOf(again)).toMatchObject({ duplicates: 1, conflicts: 0 });
      expect(writebacksOf(again)).toHaveLength(0);
    });

    it.each([
      ["IDEMPOTENCY_KEY_REUSED", { ok: false, code: "IDEMPOTENCY_KEY_REUSED" }],
      ["another code", { ok: false, code: "REMINDER_CONFLICT" }],
      ["no code", { ok: false }],
      ["no body", null],
    ])("a refused write-back with 409 and %s is not a benign conflict: failed, not retried, the run ends as failed", async (_name, replyBody) => {
      const c = context();
      const first = await processPage(c, state(), withOne(() => reply(409, replyBody)));
      expect(first.error).toBeNull();
      expect(writebacksOf(first)).toHaveLength(1);
      expect(first.sleeps).toHaveLength(0);
      expect(totalsOf(first)).toMatchObject({ failed: 1, conflicts: 0, sent: 0 });
      expect(plain(c.sd.reminders)).toMatchObject({ [`k:r1:${DATE}`]: { writeback: "final" } });
      const finished = await runCode(FINISH, { items: [{ json: plain(firstJson(first)) }], taskRunner });
      expect(finished.error?.message).toBe("REMINDER_RUN_INCOMPLETE ovr-run1");
    });

    it.each([400, 401, 403, 404, 422])("a write-back refused with %i is final and failed: it is not retried and not sent again later, and a later run fails visibly", async (status) => {
      const c = context();
      const first = await processPage(c, state(), withOne(() => reply(status, { ok: false })));
      expect(writebacksOf(first)).toHaveLength(1);
      expect(totalsOf(first)).toMatchObject({ failed: 1, conflicts: 0, sent: 0 });
      expect(plain(c.sd.reminders)).toMatchObject({ [`k:r1:${DATE}`]: { writeback: "final" } });
      const finished = await runCode(FINISH, { items: [{ json: plain(firstJson(first)) }], taskRunner });
      expect(finished.error?.message).toBe("REMINDER_RUN_INCOMPLETE ovr-run1");

      const again = await processPage(c, state({ runId: "run2" }), withOne());
      expect(writebacksOf(again)).toHaveLength(0);
      expect(totalsOf(again)).toMatchObject({ duplicates: 0, failed: 1, sent: 0 });
      expect(plain(c.sd.mockReminders)).toHaveLength(1);
      const againFinished = await runCode(FINISH, { items: [{ json: plain(firstJson(again)) }], taskRunner });
      expect(againFinished.error?.message).toBe("REMINDER_RUN_INCOMPLETE ovr-run2");
    });

    it("a write-back that could not be delivered stays pending, and the next run resumes only the write-back", async () => {
      const c = context();
      const first = await processPage(c, state(), withOne(() => reply(503, null)));
      expect(first.error).toBeNull();
      expect(writebacksOf(first)).toHaveLength(3);
      expect(first.sleeps).toEqual([1000, 4000]);
      expect(totalsOf(first)).toMatchObject({ failed: 1, sent: 0 });
      expect(plain(c.sd.reminders)).toMatchObject({ [`k:r1:${DATE}`]: { writeback: "pending" } });

      const second = await processPage(c, state({ runId: "run2" }), withOne());
      expect(writebacksOf(second)).toHaveLength(1);
      expect(totalsOf(second)).toMatchObject({ sent: 1, duplicates: 0, failed: 0 });
      expect(plain(c.sd.reminders)).toMatchObject({ [`k:r1:${DATE}`]: { writeback: "done" } });
      expect(plain(c.sd.mockReminders)).toHaveLength(1);

      const third = await processPage(c, state({ runId: "run3" }), withOne());
      expect(writebacksOf(third)).toHaveLength(0);
      expect(totalsOf(third)).toMatchObject({ duplicates: 1 });
    });

    it("a timeout then a retry resends the same body with a new signature", async () => {
      const c = context();
      const result = await processPage(c, state(), withOne((_call, index) => (index === 0 ? new Error("timeout") : reply(200))));
      const calls = writebacksOf(result);
      expect(calls).toHaveLength(2);
      expect(result.sleeps).toEqual([1000]);
      expect(calls[0].body).toBe(calls[1].body);
      expect(calls[0].headers["X-LendLoop-Signature"]).not.toBe(calls[1].headers["X-LendLoop-Signature"]);
      expect((await verifyCall(calls[1], c.secret, API.remindersWriteback, NOW_MS + 1000)).ok).toBe(true);
      expect(totalsOf(result)).toMatchObject({ sent: 1, failed: 0 });
    });

    it("the next UTC day is a new reminder for the same request", async () => {
      const c = context();
      await processPage(c, state(), serve({ query: () => reply(200, pageBody([entry(1)])) }));
      const next = await processPage(c, state({ runId: "run2" }), serve({ query: () => reply(200, pageBody([entry(1, NEXT_DATE)], { reminderDateUtc: NEXT_DATE })) }));
      expect(totalsOf(next)).toMatchObject({ sent: 1, duplicates: 0 });
      expect(parsedBody(writebacksOf(next)[0])).toMatchObject({ idempotencyKey: `r1:${NEXT_DATE}`, reminderDateUtc: NEXT_DATE });
      expect(Object.keys(plain(c.sd.reminders as Json)).sort()).toEqual([`k:r1:${DATE}`, `k:r1:${NEXT_DATE}`]);
      expect(plain(c.sd.mockReminders)).toHaveLength(2);
    });

    it("a mock delivery that cannot be recorded is reported as failed and remembered nowhere", async () => {
      const c = context();
      c.sd.mockReminders = Object.freeze([]);
      const first = await processPage(c, state(), withOne());
      expect(first.error).toBeNull();
      const body = parsedBody(writebacksOf(first)[0]);
      expect(body).toMatchObject({ outcome: "failed", errorCode: "MOCK_DELIVERY_FAILED" });
      expect(parseReminderWriteback(body)).toMatchObject({ ok: true });
      expect(totalsOf(first)).toMatchObject({ failed: 1, sent: 0 });
      expect(plain(c.sd.reminders)).toEqual({});
    });
  });

  describe("items the node does not accept", () => {
    const longId = (length: number) => "r".repeat(length);
    const rejected: Array<[string, unknown]> = [
      ["an extra field (a forged role)", { ...entry(1), role: "admin" }],
      ["an extra field (an owner)", { ...entry(1), ownerId: "u1" }],
      ["a missing tool name", (() => { const e = entry(1); delete e.toolName; return e; })()],
      ["a key for another date", { ...entry(1), reminderKey: "r1:2026-12-27" }],
      ["a key for another request", { ...entry(1), reminderKey: `r2:${DATE}` }],
      ["a request id with a colon", entry("r:1")],
      ["a request id with a dot", entry("r.1")],
      ["a tool name that is a number", { ...entry(1), toolName: 5 }],
      ["an end date of month 13", { ...entry(1), endDate: "2026-13-01" }],
      ["a recipient id with a space", { ...entry(1), recipientUserId: "user 1" }],
      ["an empty recipient id", { ...entry(1), recipientUserId: "" }],
      ["a request id that makes the event id longer than 128 characters", entry(longId(114))],
      ["null", null],
      ["text", "r1"],
      ["a list", []],
    ];

    it.each(rejected)("counts %s as invalid and sends nothing for it", async (_label, item) => {
      const c = context();
      const result = await processPage(c, state(), serve({ query: () => reply(200, pageBody([item])) }));
      expect(result.error).toBeNull();
      expect(totalsOf(result)).toMatchObject({ items: 1, invalid: 1, sent: 0 });
      expect(writebacksOf(result)).toHaveLength(0);
      expect(plain(c.sd.reminders)).toEqual({});
      const finished = await runCode(FINISH, { items: [{ json: plain(firstJson(result)) }], taskRunner });
      expect(finished.error?.message).toBe("REMINDER_RUN_INCOMPLETE ovr-run1");
    });

    it("accepts the longest request id whose event id still fits in 128 characters", async () => {
      const c = context();
      const result = await processPage(c, state(), serve({ query: () => reply(200, pageBody([entry(longId(113))])) }));
      expect(totalsOf(result)).toMatchObject({ items: 1, invalid: 0, sent: 1 });
      expect(String(parsedBody(writebacksOf(result)[0]).eventId)).toHaveLength(128);
    });

    it("counts good and bad items on the same page separately", async () => {
      const c = context();
      const result = await processPage(c, state(), serve({ query: () => reply(200, pageBody([entry(1), { ...entry(2), role: "admin" }, entry(3)])) }));
      expect(totalsOf(result)).toMatchObject({ items: 3, sent: 2, invalid: 1 });
    });
  });

  describe("the time budget", () => {
    async function withBudget(advance: number, items: unknown[], writebackAdvance = 0) {
      const c = context();
      const clock: Clock = { now: NOW_MS };
      const http = serve({
        query: () => {
          clock.now += advance;
          return reply(200, pageBody(items));
        },
        writeback: () => {
          clock.now += writebackAdvance;
          return reply(200);
        },
      });
      const result = await processPage(c, state(), http, { clock });
      return { c, result };
    }

    it("still works at exactly 200000 ms after the start", async () => {
      const { result } = await withBudget(200000, [entry(1), entry(2)]);
      expect(totalsOf(result)).toMatchObject({ sent: 2, deferred: 0 });
    });

    it("defers every item one millisecond later, and records nothing for them", async () => {
      const { c, result } = await withBudget(200001, [entry(1), entry(2)]);
      expect(result.error).toBeNull();
      expect(totalsOf(result)).toMatchObject({ items: 2, sent: 0, deferred: 2 });
      expect(writebacksOf(result)).toHaveLength(0);
      expect(plain(c.sd.reminders)).toEqual({});
      expect(plain(c.sd.mockReminders)).toEqual([]);
      const finished = await runCode(FINISH, { items: [{ json: plain(firstJson(result)) }], taskRunner });
      expect(finished.error?.message).toBe("REMINDER_RUN_INCOMPLETE ovr-run1");
    });

    it("defers only the items after the budget ran out in the middle of a page", async () => {
      const { c, result } = await withBudget(0, [entry(1), entry(2), entry(3)], 200001);
      expect(totalsOf(result)).toMatchObject({ items: 3, sent: 1, deferred: 2 });
      expect(Object.keys(plain(c.sd.reminders as Json))).toEqual([`k:r1:${DATE}`]);
    });

    it("sends a deferred item on the next run", async () => {
      const { c } = await withBudget(200001, [entry(1)]);
      const next = await processPage(c, state({ runId: "run2" }), serve({ query: () => reply(200, pageBody([entry(1)])) }));
      expect(totalsOf(next)).toMatchObject({ sent: 1, deferred: 0 });
    });
  });

  describe("what is remembered", () => {
    it("carries the totals of earlier pages and resets totals that are not whole numbers", async () => {
      const c = context();
      const totals = { items: 10, sent: 3, duplicates: 1, conflicts: 2, failed: "x", invalid: 2.5, deferred: null };
      const result = await processPage(c, state({ totals }), serve({ query: () => reply(200, pageBody([entry(1)])) }));
      expect(totalsOf(result)).toEqual({ items: 11, sent: 4, duplicates: 1, conflicts: 2, failed: 0, invalid: 0, deferred: 0 });
    });

    it("keeps at most 50 mock reminders and drops the oldest", async () => {
      const c = context();
      c.sd.mockReminders = Array.from({ length: 50 }, (_v, index) => ({ reminderKey: `old${index}:${DATE}`, at: NOW_MS }));
      await processPage(c, state(), serve({ query: () => reply(200, pageBody([entry(1)])) }));
      const mock = plain(c.sd.mockReminders) as Array<Json>;
      expect(mock).toHaveLength(50);
      expect(mock[0].reminderKey).toBe(`old1:${DATE}`);
      expect(mock[49].reminderKey).toBe(`r1:${DATE}`);
    });

    it("forgets a reminder after 3 days, not before", async () => {
      const c = context();
      c.sd.reminders = {
        "k:exact:2026-12-25": { at: NOW_MS - 3 * DAY_MS, writeback: "done" },
        "k:older:2026-12-25": { at: NOW_MS - 3 * DAY_MS - 1, writeback: "done" },
        "k:broken:2026-12-25": { writeback: "done" },
      };
      await processPage(c, state(), serve({ query: () => reply(200, pageBody([entry(1)])) }));
      expect(Object.keys(plain(c.sd.reminders as Json)).sort()).toEqual(["k:exact:2026-12-25", `k:r1:${DATE}`]);
    });

    it("keeps at most 5000 reminders and forgets the oldest first", async () => {
      const c = context();
      const reminders: Json = {};
      for (let index = 0; index < 5000; index += 1) reminders[`k:old${index}:2026-12-27`] = { at: NOW_MS - 10_000 + index, writeback: "done" };
      c.sd.reminders = reminders;
      await processPage(c, state(), serve({ query: () => reply(200, pageBody([entry(1)])) }));
      const kept = plain(c.sd.reminders as Json);
      expect(Object.keys(kept)).toHaveLength(5000);
      expect(kept["k:old0:2026-12-27"]).toBeUndefined();
      expect(kept["k:old1:2026-12-27"]).toBeDefined();
      expect(kept[`k:r1:${DATE}`]).toBeDefined();
    });
  });

  describe("starting a run", () => {
    it("starts at page 1 with no cursor and empty totals", async () => {
      const result = await runCode(START, { taskRunner });
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toMatchObject({
        startedAtMs: NOW_MS,
        page: 1,
        cursor: null,
        more: false,
        totals: { items: 0, sent: 0, duplicates: 0, conflicts: 0, failed: 0, invalid: 0, deferred: 0 },
      });
      expect(result.calls).toHaveLength(0);
    });

    it.each([
      ["42", /^42-[a-z0-9]+$/],
      ["ab-12_3", /^ab123-[a-z0-9]+$/],
      ["../x y;", /^xy-[a-z0-9]+$/],
    ])("builds a run id the page node accepts from the execution id %s", async (executionId, shape) => {
      const result = await runCode(START, { taskRunner, executionId });
      const { runId } = plain(firstJson(result)) as { runId: string };
      expect(runId).toMatch(shape);
      expect(runId).toMatch(/^[A-Za-z0-9-]{1,80}$/);
      const c = context();
      const page = await processPage(c, plain(firstJson(result)), serve());
      expect(page.error).toBeNull();
    });
  });

  describe("finishing a run", () => {
    const finish = (json: Json) => runCode(FINISH, { items: [{ json }], taskRunner });
    const zero = { items: 3, sent: 2, duplicates: 1, conflicts: 1, failed: 0, invalid: 0, deferred: 0 };

    it.each([
      ["a failed reminder", { failed: 1 }],
      ["an invalid item", { invalid: 1 }],
      ["a deferred item", { deferred: 1 }],
    ])("ends the run as failed for %s, with the stable code and the run id", async (_label, extra) => {
      const result = await finish({ runId: "run1", totals: { ...zero, ...extra } });
      expectStop(result, "REMINDER_RUN_INCOMPLETE ovr-run1");
    });

    it("completes with duplicates and conflicts only", async () => {
      const result = await finish({ runId: "run1", totals: zero });
      expect(result.error).toBeNull();
      expect(plain(firstJson(result))).toEqual({ runId: "run1", completed: true, totals: zero });
    });

    it("completes an empty run", async () => {
      const result = await finish({ runId: "run1", totals: { ...zero, items: 0, sent: 0, duplicates: 0, conflicts: 0 } });
      expect(plain(firstJson(result))).toMatchObject({ completed: true });
    });

    it("leaves the run id out of the error when it is not text", async () => {
      expectStop(await finish({ runId: 5, totals: { failed: 1 } }), "REMINDER_RUN_INCOMPLETE");
    });

    it("sends nothing and reads no static data", async () => {
      const result = await runCode(FINISH, { items: [{ json: { runId: "run1", totals: zero } }], taskRunner, staticData: { reminders: { "k:x": { writeback: "done" } } } });
      expect(result.calls).toHaveLength(0);
      expect(result.staticData).toEqual({ reminders: { "k:x": { writeback: "done" } } });
    });
  });
});
