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
  type Json,
  type RunResult,
} from "./support";

/*
 * The daily overdue workflow's Code nodes, run in Node the way the graph runs
 * them: start, then process one page at a time while "more" is true, then finish.
 * A mock Convex serves the pages and records the write-backs.
 * REQ-031-AC1..AC6, REQ-025-AC1..AC3, REQ-033-AC4.
 */

const workflow = loadWorkflow(OVERDUE_FILE);
const START = codeOf(workflow, "Start run");
const PROCESS = codeOf(workflow, "Process page");
const FINISH = codeOf(workflow, "Finish run");

const DATE = "2026-12-28";

type Entry = { reminderKey: string; requestId: string; toolName: string; endDate: string; recipientUserId: string };

function entry(n: number): Entry {
  return { reminderKey: `req${n}:${DATE}`, requestId: `req${n}`, toolName: "Cordless drill", endDate: "2026-12-20", recipientUserId: `user${n}` };
}

type Page = { items: unknown[]; nextCursor: string | null };

// Cursor "cN" asks for page N; no cursor asks for page 0.
function pageFor(pages: Page[], call: HttpCall): Page {
  const body = parsedBody(call);
  const cursor = body.cursor;
  const index = typeof cursor === "string" ? Number(cursor.slice(1)) : 0;
  return pages[index];
}

type Mock = {
  pages: Page[];
  // Reply to a query call, by the order of query calls (0-based). Default: the page.
  query?: (call: HttpCall, queryIndex: number) => HttpReply | null;
  // Reply to a reminder write-back by request id and the order of calls for it.
  writeback?: (body: Json, attempt: number) => HttpReply | null;
  onQuery?: () => void;
};

function convex(mock: Mock) {
  let queryIndex = 0;
  const attempts = new Map<string, number>();
  return (call: HttpCall): HttpReply => {
    if (call.url === `${CONVEX_URL}${API.overdueQuery}`) {
      const index = queryIndex;
      queryIndex += 1;
      mock.onQuery?.();
      const override = mock.query?.(call, index);
      if (override) return override;
      const page = pageFor(mock.pages, call);
      return { statusCode: 200, body: { ok: true, schemaVersion: 1, reminderDateUtc: DATE, items: page.items, nextCursor: page.nextCursor } };
    }
    if (call.url === `${CONVEX_URL}${API.remindersWriteback}`) {
      const body = parsedBody(call);
      const key = String(body.idempotencyKey);
      const attempt = attempts.get(key) ?? 0;
      attempts.set(key, attempt + 1);
      const override = mock.writeback?.(body, attempt);
      if (override) return override;
      return { statusCode: 200, body: { ok: true, outcome: "recorded" } };
    }
    return { statusCode: 404, body: { ok: false, code: "INVALID_PAYLOAD" } };
  };
}

type RunOutcome = {
  error: Error | null;
  finished: Json | null;
  calls: HttpCall[];
  sleeps: number[];
  staticData: Json;
  pages: number;
  clock: Clock;
  lastState: Json | null;
};

// Runs the workflow like the graph does. `shared` keeps static data and the clock between runs.
async function runWorkflow(
  secret: string,
  mock: Mock,
  shared: { staticData: Json; clock: Clock } = { staticData: {}, clock: { now: NOW_MS } },
  executionId = "42",
  env: Record<string, string> = defaultEnv(secret),
): Promise<RunOutcome> {
  const calls: HttpCall[] = [];
  const sleeps: number[] = [];
  const http = convex(mock);
  const common = { env, staticData: shared.staticData, clock: shared.clock, http: (call: HttpCall) => http(call), executionId };
  const out: RunOutcome = { error: null, finished: null, calls, sleeps, staticData: shared.staticData, pages: 0, clock: shared.clock, lastState: null };

  const collect = (result: RunResult) => {
    calls.push(...result.calls);
    sleeps.push(...result.sleeps);
  };

  const start = await runCode(START, { ...common, items: [{ json: {} }] });
  let state = firstJson(start);
  for (let guard = 0; guard < 400; guard += 1) {
    const step = await runCode(PROCESS, { ...common, items: [{ json: state }] });
    collect(step);
    if (step.error) {
      out.error = step.error;
      return out;
    }
    out.pages += 1;
    state = firstJson(step);
    out.lastState = state;
    if (state.more !== true) break;
  }
  const finish = await runCode(FINISH, { ...common, items: [{ json: state }] });
  if (finish.error) {
    out.error = finish.error;
    return out;
  }
  out.finished = firstJson(finish);
  return out;
}

function queryCalls(outcome: { calls: HttpCall[] }): HttpCall[] {
  return outcome.calls.filter((call) => call.url.endsWith(API.overdueQuery));
}
function reminderCalls(outcome: { calls: HttpCall[] }): HttpCall[] {
  return outcome.calls.filter((call) => call.url.endsWith(API.remindersWriteback));
}

describe("a run that pages through everything", () => {
  const pages: Page[] = [
    { items: [entry(1), entry(2)], nextCursor: "c1" },
    // A short page, here empty, that still carries a cursor: it is not the end.
    { items: [], nextCursor: "c2" },
    { items: [entry(3)], nextCursor: null },
  ];

  it("asks for every page until the cursor is null and writes back every item under its reminder key", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages });
    expect(run.error).toBeNull();
    expect(run.pages).toBe(3);
    expect(queryCalls(run)).toHaveLength(3);
    expect(reminderCalls(run)).toHaveLength(3);
    expect(run.finished).toMatchObject({ completed: true, totals: { items: 3, sent: 3, failed: 0, invalid: 0, deferred: 0, duplicates: 0, conflicts: 0 } });

    const keys = reminderCalls(run).map((call) => parsedBody(call).idempotencyKey);
    expect(keys).toEqual([`req1:${DATE}`, `req2:${DATE}`, `req3:${DATE}`]);
  });

  it("sends each query with a new event id, the page size, and the cursor it was given", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages });
    const bodies = queryCalls(run).map(parsedBody);
    expect(bodies.map((body) => body.cursor)).toEqual([undefined, "c1", "c2"]);
    expect(new Set(bodies.map((body) => body.eventId)).size).toBe(3);
    for (const body of bodies) {
      expect(Object.keys(body).filter((key) => key !== "cursor").sort()).toEqual(["eventId", "limit", "schemaVersion"]);
      expect(body.schemaVersion).toBe(1);
      expect(body.limit).toBe(50);
    }
    for (const call of queryCalls(run)) {
      expect(parseOverdueQuery(parsedBody(call)).ok).toBe(true);
      expect((await verifyCall(call, secret, API.overdueQuery)).ok).toBe(true);
    }
  });

  it("does not reuse the event id of the day before or of an earlier run: ids differ per execution and per page", async () => {
    const secret = randomSecret();
    const first = await runWorkflow(secret, { pages }, undefined, "100");
    const second = await runWorkflow(secret, { pages }, { staticData: {}, clock: { now: NOW_MS + 24 * 3600 * 1000 } }, "101");
    const ids = [...queryCalls(first), ...queryCalls(second)].map((call) => parsedBody(call).eventId);
    expect(new Set(ids).size).toBe(6);
    for (const id of ids) expect(String(id)).toMatch(/^ovq-[A-Za-z0-9-]+-p[0-9]+$/);
  });

  it("signs each write-back, and Convex's parser accepts exactly the contract fields", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages });
    for (const call of reminderCalls(run)) {
      expect((await verifyCall(call, secret, API.remindersWriteback)).ok).toBe(true);
      const body = parsedBody(call);
      const parsed = parseReminderWriteback(body);
      expect(parsed.ok).toBe(true);
      expect(Object.keys(body).sort()).toEqual(["eventId", "idempotencyKey", "outcome", "reminderDateUtc", "requestId", "schemaVersion"]);
      expect(body.outcome).toBe("sent");
      expect(body.reminderDateUtc).toBe(DATE);
      expect(call.headers["X-LendLoop-Event-Id"]).toBe(body.eventId);
      // No tool name, borrower reference or message is sent back.
      expect(call.body).not.toContain("Cordless");
      expect(call.body).not.toContain("user1");
    }
  });

  it("records one mock reminder per item, with the reminder key and a time only", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages });
    const mock = run.staticData.mockReminders as Array<Record<string, unknown>>;
    expect(mock).toHaveLength(3);
    for (const record of mock) expect(Object.keys(record).sort()).toEqual(["at", "reminderKey"]);
    expect(mock.map((record) => record.reminderKey)).toEqual([`req1:${DATE}`, `req2:${DATE}`, `req3:${DATE}`]);
    expect(JSON.stringify(mock)).not.toContain("user");
    expect(JSON.stringify(mock)).not.toContain("Cordless");
  });

  it("derives the write-back event id from the reminder key, so a repeat of it has the same body", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages });
    expect(parsedBody(reminderCalls(run)[0]).eventId).toBe(`rem_req1_${DATE}`);
  });
});

describe("the query is retried only for transient failures, within the window", () => {
  const onePage: Page[] = [{ items: [entry(1)], nextCursor: null }];

  it("resends the same event id and body after a network error, a timeout, a 429 or a 503", async () => {
    const secret = randomSecret();
    const replies: Array<HttpReply | null> = [new Error("ECONNRESET"), new Error("ETIMEDOUT"), { statusCode: 429 }, { statusCode: 503 }, null];
    const run = await runWorkflow(secret, { pages: onePage, query: (_call, index) => replies[index] });
    expect(run.error).toBeNull();
    const queries = queryCalls(run);
    expect(queries).toHaveLength(5);
    expect(new Set(queries.map((call) => call.body)).size).toBe(1);
    expect(new Set(queries.map((call) => call.headers["X-LendLoop-Event-Id"])).size).toBe(1);
    expect(run.sleeps.slice(0, 4)).toEqual([2000, 5000, 15000, 45000]);
    expect(run.finished).toMatchObject({ completed: true });
  });

  it("gives up after five tries and fails visibly", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages: onePage, query: () => ({ statusCode: 503 }) });
    expect(queryCalls(run)).toHaveLength(5);
    expect(reminderCalls(run)).toHaveLength(0);
    expect(run.error?.message).toMatch(/^OVERDUE_QUERY_RETRIES_EXHAUSTED ovq-[A-Za-z0-9-]+-p1$/);
  });

  it("does not retry after the window has passed", async () => {
    const secret = randomSecret();
    const clock = { now: NOW_MS };
    const run = await runWorkflow(
      secret,
      {
        pages: onePage,
        onQuery: () => {
          clock.now += 31 * 60 * 1000;
        },
        query: () => ({ statusCode: 503 }),
      },
      { staticData: {}, clock },
    );
    expect(queryCalls(run)).toHaveLength(1);
    expect(run.error?.message).toMatch(/^OVERDUE_QUERY_RETRIES_EXHAUSTED /);
  });

  it.each([400, 401, 404, 409, 413])("never retries a %i", async (status) => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages: onePage, query: () => ({ statusCode: status, body: { ok: false, code: "INVALID_PAYLOAD" } }) });
    expect(queryCalls(run)).toHaveLength(1);
    expect(run.sleeps).toEqual([]);
    expect(run.error?.message).toMatch(/^OVERDUE_QUERY_REJECTED ovq-/);
  });

  it.each([
    ["not an object", "oops"],
    ["no ok flag", { schemaVersion: 1, reminderDateUtc: DATE, items: [], nextCursor: null }],
    ["another schema version", { ok: true, schemaVersion: 2, reminderDateUtc: DATE, items: [], nextCursor: null }],
    ["a bad date", { ok: true, schemaVersion: 1, reminderDateUtc: "28-12-2026", items: [], nextCursor: null }],
    ["items that are not a list", { ok: true, schemaVersion: 1, reminderDateUtc: DATE, items: "x", nextCursor: null }],
    ["a cursor that is not a token", { ok: true, schemaVersion: 1, reminderDateUtc: DATE, items: [], nextCursor: "a b" }],
    ["a missing cursor", { ok: true, schemaVersion: 1, reminderDateUtc: DATE, items: [] }],
    ["more items than the page size", { ok: true, schemaVersion: 1, reminderDateUtc: DATE, items: Array.from({ length: 51 }, (_, n) => entry(n + 1)), nextCursor: null }],
  ])("refuses an answer with %s", async (_name, body) => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages: onePage, query: () => ({ statusCode: 200, body }) });
    expect(run.error?.message).toMatch(/^OVERDUE_RESPONSE_INVALID /);
    expect(reminderCalls(run)).toHaveLength(0);
  });

  it("stops when the server hands back the cursor it was given", async () => {
    const secret = randomSecret();
    const pages: Page[] = [
      { items: [], nextCursor: "c1" },
      { items: [], nextCursor: "c1" },
    ];
    const run = await runWorkflow(secret, { pages });
    expect(run.error?.message).toMatch(/^OVERDUE_CURSOR_REPEATED /);
    expect(queryCalls(run)).toHaveLength(2);
  });

  it("stops at the page limit", async () => {
    const secret = randomSecret();
    const pages: Page[] = Array.from({ length: 300 }, (_, index) => ({ items: [], nextCursor: `c${index + 1}` }));
    const run = await runWorkflow(secret, { pages });
    expect(run.error?.message).toBe("OVERDUE_PAGE_LIMIT");
    expect(queryCalls(run)).toHaveLength(200);
  });
});

describe("write-backs: bounded retry, and a 409 is final", () => {
  const twoItems: Page[] = [{ items: [entry(1), entry(2)], nextCursor: null }];

  it("retries a 503 for the same item and then succeeds, with the same body and key", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, {
      pages: twoItems,
      writeback: (body, attempt) => (body.requestId === "req1" && attempt < 2 ? { statusCode: 503 } : null),
    });
    expect(run.error).toBeNull();
    const first = reminderCalls(run).filter((call) => parsedBody(call).requestId === "req1");
    expect(first).toHaveLength(3);
    expect(new Set(first.map((call) => call.body)).size).toBe(1);
    expect(run.sleeps).toEqual([1000, 4000]);
    expect(run.finished).toMatchObject({ totals: { sent: 2, failed: 0 } });
  });

  it("gives up after three tries, goes on with the next item, and fails the run visibly at the end", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, {
      pages: twoItems,
      writeback: (body) => (body.requestId === "req1" ? { statusCode: 500 } : null),
    });
    expect(reminderCalls(run).filter((call) => parsedBody(call).requestId === "req1")).toHaveLength(3);
    expect(reminderCalls(run).filter((call) => parsedBody(call).requestId === "req2")).toHaveLength(1);
    expect(run.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE ovr-/);
    expect(run.lastState).toMatchObject({ totals: { sent: 1, failed: 1 } });
  });

  it("treats a 409 CALLBACK_STATE_CONFLICT as a final, benign conflict: sent once, never retried, the run succeeds", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, {
      pages: twoItems,
      writeback: (body) => (body.requestId === "req1" ? { statusCode: 409, body: { ok: false, code: "CALLBACK_STATE_CONFLICT" } } : null),
    });
    expect(reminderCalls(run).filter((call) => parsedBody(call).requestId === "req1")).toHaveLength(1);
    expect(run.sleeps).toEqual([]);
    expect(run.error).toBeNull();
    expect(run.finished).toMatchObject({ totals: { items: 2, sent: 1, conflicts: 1, failed: 0 } });
  });

  it.each([
    ["IDEMPOTENCY_KEY_REUSED", { ok: false, code: "IDEMPOTENCY_KEY_REUSED" }],
    ["another code", { ok: false, code: "SOMETHING_ELSE" }],
    ["no code", { ok: false }],
    ["no body", undefined],
  ])("counts a 409 with %s as failed, never retries it, and fails the run visibly", async (_name, replyBody) => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, {
      pages: twoItems,
      writeback: (body) => (body.requestId === "req1" ? { statusCode: 409, body: replyBody } : null),
    });
    expect(reminderCalls(run).filter((call) => parsedBody(call).requestId === "req1")).toHaveLength(1);
    expect(run.sleeps).toEqual([]);
    expect(run.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE ovr-/);
    expect(run.lastState).toMatchObject({ totals: { items: 2, sent: 1, conflicts: 0, failed: 1 } });
  });

  it.each([400, 401, 403, 404, 413])("never retries a %i, and the run fails visibly", async (status) => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, {
      pages: [{ items: [entry(1)], nextCursor: null }],
      writeback: () => ({ statusCode: status, body: { ok: false, code: "INVALID_PAYLOAD" } }),
    });
    expect(reminderCalls(run)).toHaveLength(1);
    expect(run.sleeps).toEqual([]);
    expect(run.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE /);
  });

  it("retries a network error twice and then gives up", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages: [{ items: [entry(1)], nextCursor: null }], writeback: () => new Error("ECONNRESET") });
    expect(reminderCalls(run)).toHaveLength(3);
    expect(run.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE /);
  });
});

describe("a rerun on the same UTC day does not create a second reminder", () => {
  const pages: Page[] = [{ items: [entry(1), entry(2)], nextCursor: null }];

  it("skips an item whose reminder was already sent and reported: no mock record, no write-back", async () => {
    const secret = randomSecret();
    const shared = { staticData: {} as Json, clock: { now: NOW_MS } };
    const first = await runWorkflow(secret, { pages }, shared, "1");
    expect(reminderCalls(first)).toHaveLength(2);

    // Convex offers the same two loans again (for example after a reservation ran out).
    const second = await runWorkflow(secret, { pages }, shared, "2");
    expect(second.error).toBeNull();
    expect(reminderCalls(second)).toHaveLength(0);
    expect(second.finished).toMatchObject({ totals: { items: 2, sent: 0, duplicates: 2 } });
    expect((shared.staticData.mockReminders as unknown[]).length).toBe(2);
  });

  it("resumes a write-back that never got through, with the same body and no second mock record", async () => {
    const secret = randomSecret();
    const shared = { staticData: {} as Json, clock: { now: NOW_MS } };
    const first = await runWorkflow(secret, { pages, writeback: (body) => (body.requestId === "req2" ? { statusCode: 503 } : null) }, shared, "1");
    expect(first.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE /);

    const second = await runWorkflow(secret, { pages }, shared, "2");
    expect(second.error).toBeNull();
    const resumed = reminderCalls(second);
    expect(resumed).toHaveLength(1);
    const original = reminderCalls(first).find((call) => parsedBody(call).requestId === "req2") as HttpCall;
    expect(resumed[0].body).toBe(original.body);
    expect((shared.staticData.mockReminders as unknown[]).length).toBe(2);
  });

  it("does not repeat an item whose write-back was refused for good, and fails the later run visibly", async () => {
    const secret = randomSecret();
    const shared = { staticData: {} as Json, clock: { now: NOW_MS } };
    await runWorkflow(secret, { pages, writeback: () => ({ statusCode: 400, body: { ok: false, code: "INVALID_PAYLOAD" } }) }, shared, "1");
    const second = await runWorkflow(secret, { pages }, shared, "2");
    expect(reminderCalls(second)).toHaveLength(0);
    expect(second.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE ovr-/);
    expect(second.lastState).toMatchObject({ totals: { items: 2, sent: 0, failed: 2, duplicates: 0 } });
    expect((shared.staticData.mockReminders as unknown[]).length).toBe(2);
  });

  it("does not repeat an item whose write-back got a 409 other than CALLBACK_STATE_CONFLICT, and fails the later run visibly", async () => {
    const secret = randomSecret();
    const shared = { staticData: {} as Json, clock: { now: NOW_MS } };
    await runWorkflow(secret, { pages, writeback: (body) => (body.requestId === "req1" ? { statusCode: 409, body: { ok: false, code: "IDEMPOTENCY_KEY_REUSED" } } : null) }, shared, "1");
    const second = await runWorkflow(secret, { pages }, shared, "2");
    expect(reminderCalls(second)).toHaveLength(0);
    expect(second.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE ovr-/);
    expect(second.lastState).toMatchObject({ totals: { items: 2, sent: 0, failed: 1, duplicates: 1 } });
  });

  it("counts an item whose record is done as a duplicate and the run succeeds", async () => {
    const secret = randomSecret();
    const shared = { staticData: {} as Json, clock: { now: NOW_MS } };
    await runWorkflow(secret, { pages, writeback: (body) => (body.requestId === "req1" ? { statusCode: 409, body: { ok: false, code: "CALLBACK_STATE_CONFLICT" } } : null) }, shared, "1");
    const second = await runWorkflow(secret, { pages }, shared, "2");
    expect(reminderCalls(second)).toHaveLength(0);
    expect(second.error).toBeNull();
    expect(second.finished).toMatchObject({ totals: { items: 2, sent: 0, duplicates: 2, failed: 0 } });
  });

  it("treats the next day's key as a new reminder", async () => {
    const secret = randomSecret();
    const shared = { staticData: {} as Json, clock: { now: NOW_MS } };
    await runWorkflow(secret, { pages }, shared, "1");
    const tomorrow: Page[] = [{ items: [{ ...entry(1), reminderKey: "req1:2026-12-29" }], nextCursor: null }];
    const run = await runWorkflow(
      secret,
      {
        pages: tomorrow,
        query: () => ({ statusCode: 200, body: { ok: true, schemaVersion: 1, reminderDateUtc: "2026-12-29", items: tomorrow[0].items, nextCursor: null } }),
      },
      shared,
      "2",
    );
    expect(run.error).toBeNull();
    expect(reminderCalls(run)).toHaveLength(1);
    expect(parsedBody(reminderCalls(run)[0]).idempotencyKey).toBe("req1:2026-12-29");
  });

  it("forgets reminders older than three days", async () => {
    const secret = randomSecret();
    const shared = { staticData: { reminders: { "k:old:2026-01-01": { at: 1, writeback: "done" } } } as Json, clock: { now: NOW_MS } };
    await runWorkflow(secret, { pages }, shared, "1");
    expect(Object.keys(shared.staticData.reminders as Json)).not.toContain("k:old:2026-01-01");
  });
});

describe("items that are not what the contract promises", () => {
  const bad: Array<[string, unknown]> = [
    ["an extra field", { ...entry(1), email: "x" }],
    ["a missing field", { reminderKey: `req1:${DATE}`, requestId: "req1", toolName: "T", endDate: "2026-12-20" }],
    ["a key that is not request id and date", { ...entry(1), reminderKey: "req1:2020-01-01" }],
    ["a request id with a colon", { ...entry(1), requestId: "a:b", reminderKey: `a:b:${DATE}` }],
    ["a bad end date", { ...entry(1), endDate: "tomorrow" }],
    ["a tool name that is not text", { ...entry(1), toolName: 5 }],
    ["not an object", "req1"],
  ];

  it.each(bad)("does not send a reminder for an item with %s, and fails the run visibly", async (_name, item) => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages: [{ items: [item, entry(2)], nextCursor: null }] });
    expect(reminderCalls(run)).toHaveLength(1);
    expect(parsedBody(reminderCalls(run)[0]).requestId).toBe("req2");
    expect(run.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE /);
    expect(run.lastState).toMatchObject({ totals: { invalid: 1, sent: 1 } });
  });
});

describe("time budget and configuration", () => {
  it("defers the items it has no time for, sends nothing for them, and fails the run visibly", async () => {
    const secret = randomSecret();
    const clock = { now: NOW_MS };
    const run = await runWorkflow(
      secret,
      {
        pages: [{ items: [entry(1), entry(2)], nextCursor: null }],
        onQuery: () => {
          clock.now += 201_000;
        },
      },
      { staticData: {}, clock },
    );
    expect(reminderCalls(run)).toHaveLength(0);
    expect(run.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE /);
    expect(run.lastState).toMatchObject({ totals: { deferred: 2 } });
  });

  it("fails visibly, and sends nothing, when the secret or the address is missing", async () => {
    const secret = randomSecret();
    const noSecret = await runWorkflow(secret, { pages: [] }, undefined, "1", { LENDLOOP_CONVEX_SITE_URL: CONVEX_URL });
    expect(noSecret.error?.message).toBe("AUTOMATION_NOT_CONFIGURED");
    expect(noSecret.calls).toHaveLength(0);
    const noUrl = await runWorkflow(secret, { pages: [] }, undefined, "1", { LENDLOOP_WEBHOOK_SECRET: secret });
    expect(noUrl.error?.message).toBe("AUTOMATION_NOT_CONFIGURED");
    expect(noUrl.calls).toHaveLength(0);
    const blocked = await runCode(PROCESS, { env: "blocked", items: [{ json: { runId: "1-x", page: 1, cursor: null } }] });
    expect(blocked.error?.message).toBe("AUTOMATION_NOT_CONFIGURED");
  });

  it("refuses a state it did not make", async () => {
    const secret = randomSecret();
    for (const state of [{}, { runId: "a b", page: 1, cursor: null }, { runId: "1-x", page: 0, cursor: null }, { runId: "1-x", page: 1, cursor: 5 }]) {
      const result = await runCode(PROCESS, { env: defaultEnv(secret), items: [{ json: state }] });
      expect(result.error?.message).toBe("OVERDUE_STATE_INVALID");
      expect(result.calls).toHaveLength(0);
    }
  });

  it("starts every run with a fresh run id built from the execution", async () => {
    const one = firstJson(await runCode(START, { executionId: "7" }));
    const two = firstJson(await runCode(START, { executionId: "8" }));
    expect(one.runId).not.toBe(two.runId);
    expect(one).toMatchObject({ page: 1, cursor: null, more: false });
    expect(String(one.runId)).toMatch(/^7-[0-9a-z]+$/);
  });

  /*
   * n8n 2.50.20 drops the static data changes of a Code node that throws. The overdue workflow is safe because of
   * two facts, which these tests pin: every throw of "Process page" happens before it touches static data (the
   * items are never handled by a node that can still throw), and "Finish run" never touches static data. Every
   * page that was handled ended normally in an earlier node run, so its records are kept.
   */
  describe("a node that throws has changed no static data", () => {
    const seed = (): Json => ({
      reminders: { [`k:old1:${DATE}`]: { at: NOW_MS, writeback: "done" } },
      mockReminders: [{ reminderKey: `old1:${DATE}`, at: NOW_MS }],
    });
    const state = { runId: "1-x", page: 1, cursor: null };
    const refused = (statusCode: number): HttpReply => ({ statusCode, body: { ok: false, code: "INVALID_PAYLOAD" } });
    const answer = (body: unknown): HttpReply => ({ statusCode: 200, body });

    const cases: Array<[string, Json, HttpReply | null, Record<string, string> | null, string]> = [
      ["a query that Convex refuses", state, refused(400), null, "OVERDUE_QUERY_REJECTED"],
      ["a query that runs out of tries", state, { statusCode: 503 }, null, "OVERDUE_QUERY_RETRIES_EXHAUSTED"],
      ["an answer that is not the contract's", state, answer({ ok: true, schemaVersion: 2, reminderDateUtc: DATE, items: [], nextCursor: null }), null, "OVERDUE_RESPONSE_INVALID"],
      [
        "a cursor that comes back unchanged",
        { runId: "1-x", page: 2, cursor: "c1" },
        answer({ ok: true, schemaVersion: 1, reminderDateUtc: DATE, items: [entry(1)], nextCursor: "c1" }),
        null,
        "OVERDUE_CURSOR_REPEATED",
      ],
      ["a page past the limit", { runId: "1-x", page: 201, cursor: "c200" }, null, null, "OVERDUE_PAGE_LIMIT"],
      ["a state it did not make", {}, null, null, "OVERDUE_STATE_INVALID"],
      ["a missing configuration", state, null, {}, "AUTOMATION_NOT_CONFIGURED"],
    ];

    it.each(cases)("Process page, with %s, leaves the static data as it was", async (_name, input, reply, env, code) => {
      const secret = randomSecret();
      const staticData = seed();
      const result = await runCode(PROCESS, {
        items: [{ json: input }],
        env: env ?? defaultEnv(secret),
        staticData,
        http: () => reply ?? { statusCode: 200, body: { ok: true } },
      });
      expect(result.error?.message.startsWith(code)).toBe(true);
      expect(result.staticData).toEqual(seed());
    });

    it("Finish run, which ends a run as failed, never touches static data", async () => {
      const staticData = seed();
      const result = await runCode(FINISH, {
        items: [{ json: { runId: "1-x", totals: { items: 3, sent: 1, failed: 1, invalid: 1, deferred: 1 } } }],
        staticData,
        env: defaultEnv(randomSecret()),
      });
      expect(result.error?.message).toBe("REMINDER_RUN_INCOMPLETE ovr-1-x");
      expect(result.calls).toHaveLength(0);
      expect(result.staticData).toEqual(seed());
    });

    it("keeps the records of the earlier pages when a later page fails, and the run still ends as failed", async () => {
      const secret = randomSecret();
      const pages: Page[] = [
        { items: [entry(1), entry(2)], nextCursor: "c1" },
        { items: [entry(3)], nextCursor: null },
      ];
      const run = await runWorkflow(secret, { pages, query: (_call, index) => (index >= 1 ? { statusCode: 503 } : null) });
      expect(run.error?.message).toMatch(/^OVERDUE_QUERY_RETRIES_EXHAUSTED ovq-[A-Za-z0-9-]+-p2$/);
      expect(run.pages).toBe(1);
      expect(Object.keys(run.staticData.reminders as Json).sort()).toEqual([`k:req1:${DATE}`, `k:req2:${DATE}`]);
      expect(Object.values(run.staticData.reminders as Record<string, { writeback: string }>).map((record) => record.writeback)).toEqual(["done", "done"]);
      expect((run.staticData.mockReminders as unknown[]).length).toBe(2);
    });

    it("keeps every record of a run whose items failed: they are counted, the run ends as failed in the last node", async () => {
      const secret = randomSecret();
      const run = await runWorkflow(secret, {
        pages: [{ items: [entry(1), entry(2)], nextCursor: null }],
        writeback: (body) => (body.requestId === "req1" ? refused(404) : null),
      });
      expect(run.error?.message).toMatch(/^REMINDER_RUN_INCOMPLETE ovr-/);
      const reminders = run.staticData.reminders as Record<string, { writeback: string }>;
      expect(reminders[`k:req1:${DATE}`].writeback).toBe("final");
      expect(reminders[`k:req2:${DATE}`].writeback).toBe("done");
      expect((run.staticData.mockReminders as unknown[]).length).toBe(2);
    });
  });

  it("finishes cleanly with no items at all", async () => {
    const secret = randomSecret();
    const run = await runWorkflow(secret, { pages: [{ items: [], nextCursor: null }] });
    expect(run.error).toBeNull();
    expect(run.finished).toMatchObject({ completed: true, totals: { items: 0 } });
    expect(reminderCalls(run)).toHaveLength(0);
  });
});
