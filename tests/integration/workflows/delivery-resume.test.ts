import { describe, expect, it } from "vitest";

import { parseEventWriteback } from "../../../convex/domain/automationContract";
import {
  API,
  CONVEX_URL,
  NOTIFY_FILE,
  NOW_MS,
  acceptedJob,
  codeOf,
  defaultEnv,
  firstJson,
  loadWorkflow,
  parsedBody,
  randomSecret,
  runCode,
  verifyCall,
  webhookItem,
  type HttpCall,
  type HttpReply,
  type Item,
  type Json,
  type RunOptions,
} from "./support";

/*
 * Duplicate and resume handling in the delivery node, the write-back rules, the
 * remembered-event limits, and the node that ends a failed run. The delivery node
 * never throws: it hands a failure marker on. REQ-025-AC3, REQ-025-AC4, REQ-025-AC5,
 * REQ-030-AC1, REQ-030-AC2, REQ-030-AC4, REQ-030-AC5, REQ-031-AC2, REQ-033-AC2.
 */

const notify = loadWorkflow(NOTIFY_FILE);
const VERIFY = codeOf(notify, "Verify request");
const DELIVER = codeOf(notify, "Mock delivery and write-back");
const CLOSE = codeOf(notify, "Fail if not written back");

const EVENT_ID = "evt_borrow_request_created_k17abc";
const KEY = "k:borrow_request.created:k17abc";
const DAY_MS = 86_400_000;

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function jobFor(name: string, action = "process"): Item {
  return acceptedJob({
    action,
    event: {
      eventId: `evt_borrow_request_created_${name}`,
      eventType: "borrow_request.created",
      recipientRole: "lender",
      idempotencyKey: `borrow_request.created:${name}`,
    },
  });
}

function reply(statusCode: number, body: unknown = { ok: true, outcome: "recorded" }): HttpReply {
  return { statusCode, body };
}

describe.each([
  ["plain Node", false],
  ["the task runner overrides", true],
])("delivery, resume and closing in %s", (_name, taskRunner) => {
  function options(secret: string, staticData: Json, extra: Partial<RunOptions> = {}): RunOptions {
    return { env: defaultEnv(secret), staticData, taskRunner, ...extra };
  }

  async function deliver(secret: string, staticData: Json, items: Item[], extra: Partial<RunOptions> = {}) {
    return runCode(DELIVER, { ...options(secret, staticData, extra), items });
  }

  async function verifyAgain(secret: string, staticData: Json) {
    return runCode(VERIFY, { ...options(secret, staticData), items: [webhookItem({ secret })] });
  }

  async function close(items: Item[]) {
    return runCode(CLOSE, { items, taskRunner });
  }

  describe("a refused write-back", () => {
    it.each([400, 401, 403, 404, 409, 422, 301])("with status %i is final: one call, then a duplicate that adds no second record", async (status) => {
      const secret = randomSecret();
      const staticData: Json = {};
      const delivered = await deliver(secret, staticData, [acceptedJob()], { http: () => reply(status, { ok: false, code: "SOMETHING_REFUSED" }) });
      expect(delivered.error).toBeNull();
      expect(delivered.calls).toHaveLength(1);
      expect(delivered.sleeps).toHaveLength(0);
      expect(plain(firstJson(delivered))).toEqual({
        eventId: EVENT_ID,
        outcome: "sent",
        writeback: "final",
        attempts: 1,
        failure: { code: status === 409 ? "WRITEBACK_CONFLICT" : "WRITEBACK_REJECTED", eventId: EVENT_ID },
      });
      expect(plain(staticData.events)).toMatchObject({ [KEY]: { writeback: "final" } });
      expect(plain(staticData.mock)).toHaveLength(1);

      const again = await verifyAgain(secret, staticData);
      expect(plain(firstJson(again))).toMatchObject({ accepted: true, outcome: "duplicate", action: "none" });

      const repeat = await deliver(secret, staticData, [{ json: firstJson(again) }]);
      expect(repeat.error).toBeNull();
      expect(repeat.output).toEqual([]);
      expect(repeat.calls).toHaveLength(0);
      expect(plain(staticData.mock)).toHaveLength(1);
    });
  });

  describe("a write-back that cannot be delivered", () => {
    it.each([429, 500, 502, 503, 504, 0])("with status %i is tried three times, with the waits 2 s and 10 s, and stays pending", async (status) => {
      const secret = randomSecret();
      const staticData: Json = {};
      const http = (): HttpReply => (status === 0 ? new Error("network down") : reply(status, null));
      const delivered = await deliver(secret, staticData, [acceptedJob()], { http });
      expect(delivered.error).toBeNull();
      expect(delivered.calls).toHaveLength(3);
      expect(delivered.sleeps).toEqual([2000, 10000]);
      expect(plain(firstJson(delivered))).toEqual({
        eventId: EVENT_ID,
        outcome: "sent",
        writeback: "exhausted",
        attempts: 3,
        failure: { code: "WRITEBACK_RETRIES_EXHAUSTED", eventId: EVENT_ID },
      });
      expect(plain(staticData.events)).toMatchObject({ [KEY]: { writeback: "pending" } });
      expect(new Set(delivered.calls.map((call) => call.body)).size).toBe(1);
      expect(new Set(delivered.calls.map((call) => call.headers["X-LendLoop-Event-Id"])).size).toBe(1);
    });

    it("a repeat while the write-back is pending resumes only the write-back and adds no second mock record", async () => {
      const secret = randomSecret();
      const staticData: Json = {};
      await deliver(secret, staticData, [acceptedJob()], { http: () => reply(503, null) });
      expect(plain(staticData.mock)).toHaveLength(1);

      const again = await verifyAgain(secret, staticData);
      expect(plain(firstJson(again))).toMatchObject({ accepted: true, outcome: "duplicate", action: "resume" });

      const resumed = await deliver(secret, staticData, [{ json: firstJson(again) }], { http: () => reply(200) });
      expect(resumed.error).toBeNull();
      expect(plain(firstJson(resumed))).toEqual({ eventId: EVENT_ID, outcome: "sent", writeback: "ok", attempts: 1 });
      expect(resumed.calls).toHaveLength(1);
      expect(plain(staticData.mock)).toHaveLength(1);
      expect(plain(staticData.events)).toMatchObject({ [KEY]: { writeback: "done" } });
      expect(parsedBody(resumed.calls[0])).toMatchObject({ eventId: EVENT_ID, outcome: "sent", idempotencyKey: `wb:${EVENT_ID}:sent` });

      const last = await verifyAgain(secret, staticData);
      expect(plain(firstJson(last))).toMatchObject({ outcome: "duplicate", action: "none" });
    });

    it("a resume that is refused for good ends as final and a further repeat does nothing", async () => {
      const secret = randomSecret();
      const staticData: Json = {};
      await deliver(secret, staticData, [acceptedJob()], { http: () => reply(503, null) });
      const resumed = await deliver(secret, staticData, [acceptedJob({ action: "resume" })], { http: () => reply(409, { ok: false, code: "WRITEBACK_CONFLICT" }) });
      expect(plain(firstJson(resumed))).toMatchObject({ writeback: "final", failure: { code: "WRITEBACK_CONFLICT" } });
      expect(plain(staticData.events)).toMatchObject({ [KEY]: { writeback: "final" } });
      expect(plain(staticData.mock)).toHaveLength(1);
      const again = await verifyAgain(secret, staticData);
      expect(plain(firstJson(again))).toMatchObject({ outcome: "duplicate", action: "none" });
    });

    it("a resume with no remembered record sends the write-back and records nothing new", async () => {
      const secret = randomSecret();
      const staticData: Json = {};
      const resumed = await deliver(secret, staticData, [acceptedJob({ action: "resume" })], { http: () => reply(200) });
      expect(resumed.error).toBeNull();
      expect(resumed.calls).toHaveLength(1);
      expect(plain(staticData.mock)).toEqual([]);
      expect(plain(staticData.events)).toEqual({});
    });

    it("a timeout then a retry resends the same body and event id with a new signature that verifies", async () => {
      const secret = randomSecret();
      const staticData: Json = {};
      const calls: HttpCall[] = [];
      const http = (call: HttpCall, index: number): HttpReply => {
        calls.push(call);
        return index === 0 ? new Error("timeout") : reply(200);
      };
      const delivered = await deliver(secret, staticData, [acceptedJob()], { http });
      expect(delivered.error).toBeNull();
      expect(delivered.sleeps).toEqual([2000]);
      expect(plain(firstJson(delivered))).toEqual({ eventId: EVENT_ID, outcome: "sent", writeback: "ok", attempts: 2 });
      expect(calls[0].body).toBe(calls[1].body);
      expect(calls[0].headers["X-LendLoop-Event-Id"]).toBe(calls[1].headers["X-LendLoop-Event-Id"]);
      expect(calls[0].headers["X-LendLoop-Timestamp"]).not.toBe(calls[1].headers["X-LendLoop-Timestamp"]);
      expect((await verifyCall(calls[0], secret, API.eventsWriteback, NOW_MS)).ok).toBe(true);
      expect((await verifyCall(calls[1], secret, API.eventsWriteback, NOW_MS + 2000)).ok).toBe(true);
      expect(plain(staticData.events)).toMatchObject({ [KEY]: { writeback: "done" } });
    });

    it("recovers on the third try with both waits", async () => {
      const staticData: Json = {};
      const delivered = await deliver(randomSecret(), staticData, [acceptedJob()], { http: (_call, index) => (index < 2 ? reply(503, null) : reply(200)) });
      expect(delivered.sleeps).toEqual([2000, 10000]);
      expect(plain(firstJson(delivered))).toEqual({ eventId: EVENT_ID, outcome: "sent", writeback: "ok", attempts: 3 });
    });

    it("stops retrying at the first refusal that is final", async () => {
      const staticData: Json = {};
      const delivered = await deliver(randomSecret(), staticData, [acceptedJob()], { http: (_call, index) => (index === 0 ? reply(429, null) : reply(409, { ok: false })) });
      expect(delivered.calls).toHaveLength(2);
      expect(plain(firstJson(delivered))).toMatchObject({ writeback: "final", attempts: 2, failure: { code: "WRITEBACK_CONFLICT" } });
    });

    it.each([200, 201, 204])("accepts status %i as written back", async (status) => {
      const staticData: Json = {};
      const delivered = await deliver(randomSecret(), staticData, [acceptedJob()], { http: () => reply(status, null) });
      expect(plain(firstJson(delivered))).toEqual({ eventId: EVENT_ID, outcome: "sent", writeback: "ok", attempts: 1 });
      expect(plain(staticData.events)).toMatchObject({ [KEY]: { writeback: "done" } });
    });

    it("never follows a redirect and never sends more than the minimum in the write-back body", async () => {
      const secret = randomSecret();
      const delivered = await deliver(secret, {}, [acceptedJob()]);
      const call = delivered.calls[0];
      expect(call.url).toBe(`${CONVEX_URL}${API.eventsWriteback}`);
      expect(call.options).toMatchObject({ disableFollowRedirect: true, ignoreHttpStatusErrors: true, timeout: 10000 });
      const body = parsedBody(call);
      expect(Object.keys(body).sort()).toEqual(["eventId", "idempotencyKey", "outcome", "schemaVersion"]);
      expect(parseEventWriteback(body)).toMatchObject({ ok: true });
    });
  });

  describe("a mock delivery that cannot be recorded", () => {
    it("reports outcome failed, remembers nothing, and lets the event be tried again", async () => {
      const secret = randomSecret();
      const staticData: Json = { mock: Object.freeze([]) };
      const delivered = await deliver(secret, staticData, [acceptedJob()]);
      expect(delivered.error).toBeNull();
      expect(plain(firstJson(delivered))).toEqual({
        eventId: EVENT_ID,
        outcome: "failed",
        writeback: "ok",
        attempts: 1,
        failure: { code: "MOCK_DELIVERY_FAILED", eventId: EVENT_ID },
      });
      const body = parsedBody(delivered.calls[0]);
      expect(body).toMatchObject({ outcome: "failed", errorCode: "MOCK_DELIVERY_FAILED", idempotencyKey: `wb:${EVENT_ID}:failed` });
      expect(parseEventWriteback(body)).toMatchObject({ ok: true });
      expect(plain(staticData.events)).toEqual({});
      const again = await verifyAgain(secret, staticData);
      expect(plain(firstJson(again))).toMatchObject({ outcome: "accepted", action: "process" });
    });
  });

  describe("what the node does with jobs it should not run", () => {
    it.each([
      ["a duplicate with nothing to do", acceptedJob({ action: "none" })],
      ["an unknown action", acceptedJob({ action: "replay" })],
      ["a refused request", { json: { accepted: false, status: 401, code: "INVALID_SIGNATURE" } }],
      ["accepted given as text", { json: { accepted: "true", action: "process", event: { eventId: EVENT_ID } } }],
      ["a job without an event", { json: { accepted: true, action: "process" } }],
      ["an empty item", { json: {} }],
    ] as Array<[string, Item]>)("does nothing for %s", async (_label, item) => {
      const staticData: Json = {};
      const delivered = await deliver(randomSecret(), staticData, [item]);
      expect(delivered.error).toBeNull();
      expect(delivered.output).toEqual([]);
      expect(delivered.calls).toHaveLength(0);
      expect(staticData).toEqual({});
    });

    it("does nothing when there is no item at all", async () => {
      const delivered = await deliver(randomSecret(), {}, []);
      expect(delivered.output).toEqual([]);
      expect(delivered.calls).toHaveLength(0);
    });

    it("handles two jobs one after the other and keeps going after the first is refused", async () => {
      const secret = randomSecret();
      const staticData: Json = {};
      const delivered = await deliver(secret, staticData, [jobFor("a1"), jobFor("b2")], {
        http: (call) => (parsedBody(call).eventId === "evt_borrow_request_created_a1" ? reply(409, { ok: false }) : reply(200)),
      });
      expect(delivered.error).toBeNull();
      const out = plain(delivered.output ?? []);
      expect(out).toHaveLength(2);
      expect(out[0].json).toMatchObject({ eventId: "evt_borrow_request_created_a1", writeback: "final", failure: { code: "WRITEBACK_CONFLICT" } });
      expect(out[1].json).toEqual({ eventId: "evt_borrow_request_created_b2", outcome: "sent", writeback: "ok", attempts: 1 });
      expect(plain(staticData.mock)).toHaveLength(2);

      const closed = await close(delivered.output ?? []);
      expect(closed.output).toBeNull();
      expect(closed.error?.message).toBe("WRITEBACK_CONFLICT evt_borrow_request_created_a1");
    });
  });

  describe("configuration", () => {
    it.each([
      ["no secret", {}],
      ["a secret of 31 bytes", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(31), LENDLOOP_CONVEX_SITE_URL: CONVEX_URL }],
      ["no address", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40) }],
      ["a plain http address on another host", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40), LENDLOOP_CONVEX_SITE_URL: "http://convex.example" }],
      ["a loopback look-alike host", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40), LENDLOOP_CONVEX_SITE_URL: "http://127.0.0.1.evil.example" }],
      ["a localhost look-alike host", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40), LENDLOOP_CONVEX_SITE_URL: "http://localhost.evil.example" }],
      ["an address with credentials", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40), LENDLOOP_CONVEX_SITE_URL: "https://user@convex.example" }],
      ["an address with a path", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40), LENDLOOP_CONVEX_SITE_URL: "https://convex.example/api" }],
      ["an address that is not a URL", { LENDLOOP_WEBHOOK_SECRET: "a".repeat(40), LENDLOOP_CONVEX_SITE_URL: "convex.example" }],
    ] as Array<[string, Record<string, string>]>)("hands on a failure marker and sends nothing with %s", async (_label, env) => {
      const staticData: Json = {};
      const delivered = await runCode(DELIVER, { items: [acceptedJob()], env, staticData, taskRunner });
      expect(delivered.error).toBeNull();
      expect(plain(firstJson(delivered))).toEqual({ failure: { code: "AUTOMATION_NOT_CONFIGURED", eventId: EVENT_ID } });
      expect(delivered.calls).toHaveLength(0);
      expect(staticData).toEqual({});
    });

    it("hands on a failure marker when the environment cannot be read", async () => {
      const delivered = await runCode(DELIVER, { items: [acceptedJob()], env: "blocked", taskRunner });
      expect(plain(firstJson(delivered))).toEqual({ failure: { code: "AUTOMATION_NOT_CONFIGURED", eventId: EVENT_ID } });
    });

    it.each([["http://127.0.0.1:3211"], ["http://localhost:3211"], ["http://[::1]:3211"]])("accepts the loopback address %s", async (url) => {
      const secret = randomSecret();
      const delivered = await runCode(DELIVER, { items: [acceptedJob()], env: { LENDLOOP_WEBHOOK_SECRET: secret, LENDLOOP_CONVEX_SITE_URL: url }, taskRunner });
      expect(delivered.calls[0].url).toBe(`${url}${API.eventsWriteback}`);
    });
  });

  describe("the mock record and the remembered events", () => {
    it("keeps the mock list at 50 entries and drops the oldest", async () => {
      const secret = randomSecret();
      const staticData: Json = {};
      for (let index = 0; index < 55; index += 1) {
        const delivered = await deliver(secret, staticData, [jobFor(`r${index}`)]);
        expect(delivered.error).toBeNull();
      }
      const mock = plain(staticData.mock) as Array<Json>;
      expect(mock).toHaveLength(50);
      expect(mock[0].eventId).toBe("evt_borrow_request_created_r5");
      expect(mock[49].eventId).toBe("evt_borrow_request_created_r54");
    });

    it("trims a list that is already longer than 50", async () => {
      const staticData: Json = { mock: Array.from({ length: 60 }, (_v, index) => ({ eventId: `old${index}`, at: NOW_MS })) };
      await deliver(randomSecret(), staticData, [acceptedJob()]);
      const mock = plain(staticData.mock) as Array<Json>;
      expect(mock).toHaveLength(50);
      expect(mock[0].eventId).toBe("old11");
      expect(mock[49].eventId).toBe(EVENT_ID);
    });

    it("records only the role, the event type, the event id and the time", async () => {
      const staticData: Json = {};
      await deliver(randomSecret(), staticData, [acceptedJob()]);
      const [entry] = plain(staticData.mock) as Array<Json>;
      expect(Object.keys(entry).sort()).toEqual(["at", "eventId", "eventType", "recipientRole"]);
      expect(entry).toEqual({ eventId: EVENT_ID, eventType: "borrow_request.created", recipientRole: "lender", at: NOW_MS });
    });

    it("forgets a remembered event after 30 days, not before", async () => {
      const staticData: Json = {
        events: {
          "k:exactly-30-days": { eventId: "a", at: NOW_MS - 30 * DAY_MS, writeback: "done" },
          "k:one-ms-older": { eventId: "b", at: NOW_MS - 30 * DAY_MS - 1, writeback: "done" },
          "k:broken": { eventId: "c", writeback: "done" },
        },
      };
      await deliver(randomSecret(), staticData, [acceptedJob()]);
      const keys = Object.keys(plain(staticData.events as Json)).sort();
      expect(keys).toEqual([KEY, "k:exactly-30-days"].sort());
    });

    it("keeps at most 5000 remembered events and forgets the oldest first", async () => {
      const events: Json = {};
      for (let index = 0; index < 5000; index += 1) events[`k:old${index}`] = { eventId: `o${index}`, at: NOW_MS - 10_000 + index, writeback: "done" };
      const staticData: Json = { events };
      await deliver(randomSecret(), staticData, [acceptedJob()]);
      const remembered = plain(staticData.events as Json);
      expect(Object.keys(remembered)).toHaveLength(5000);
      expect(remembered["k:old0"]).toBeUndefined();
      expect(remembered["k:old1"]).toBeDefined();
      expect(remembered[KEY]).toBeDefined();
    });
  });

  describe("the node that ends a failed run", () => {
    const marked = (failure: unknown): Item => ({ json: { eventId: "evt_a", failure } });

    it("passes the output through when there is no marker", async () => {
      const items: Item[] = [{ json: { eventId: "evt_a", outcome: "sent", writeback: "ok", attempts: 1 } }, { json: { failure: null } }, { json: { failure: undefined } }, { json: {} }];
      const closed = await close(items);
      expect(closed.error).toBeNull();
      expect(closed.output).toEqual(items);
    });

    it("passes an empty output through", async () => {
      const closed = await close([]);
      expect(closed.error).toBeNull();
      expect(closed.output).toEqual([]);
    });

    it("throws the stable code and the event id, and nothing else", async () => {
      const closed = await close([marked({ code: "WRITEBACK_RETRIES_EXHAUSTED", eventId: "evt_borrow_request_created_k17abc", extra: "secret text" })]);
      expect(closed.output).toBeNull();
      expect(closed.error?.message).toBe("WRITEBACK_RETRIES_EXHAUSTED evt_borrow_request_created_k17abc");
    });

    it("throws the first failure and ignores the later ones", async () => {
      const closed = await close([
        { json: { eventId: "ok1", outcome: "sent" } },
        marked({ code: "WRITEBACK_CONFLICT", eventId: "evt_first" }),
        marked({ code: "WRITEBACK_REJECTED", eventId: "evt_second" }),
      ]);
      expect(closed.error?.message).toBe("WRITEBACK_CONFLICT evt_first");
    });

    it("still throws when a marker comes after clean items", async () => {
      const closed = await close([{ json: { failure: null } }, marked({ code: "MOCK_DELIVERY_FAILED", eventId: "evt_x" })]);
      expect(closed.error?.message).toBe("MOCK_DELIVERY_FAILED evt_x");
    });

    it("leaves the event id out when it is missing or not a string", async () => {
      expect((await close([marked({ code: "WRITEBACK_CONFLICT" })])).error?.message).toBe("WRITEBACK_CONFLICT");
      expect((await close([marked({ code: "WRITEBACK_CONFLICT", eventId: 5 })])).error?.message).toBe("WRITEBACK_CONFLICT");
    });

    it.each([
      ["a space", "evt a"],
      ["a dot", "evt.a"],
      ["a colon", "evt:a"],
      ["a newline and more text", "evt_a\nAuthorization: x"],
      ["a non-ASCII letter", "évt"],
      ["121 characters", "a".repeat(121)],
      ["no characters", ""],
    ])("leaves out an event id with %s", async (_label, eventId) => {
      const closed = await close([marked({ code: "WRITEBACK_CONFLICT", eventId })]);
      expect(closed.error?.message).toBe("WRITEBACK_CONFLICT");
    });

    it("keeps an event id of exactly 120 characters", async () => {
      const id = "a".repeat(120);
      expect((await close([marked({ code: "WRITEBACK_CONFLICT", eventId: id })])).error?.message).toBe(`WRITEBACK_CONFLICT ${id}`);
    });

    it("keeps a code of exactly 64 characters and replaces one of 65", async () => {
      const code64 = `A${"B".repeat(63)}`;
      expect((await close([marked({ code: code64, eventId: "e" })])).error?.message).toBe(`${code64} e`);
      expect((await close([marked({ code: `${code64}B`, eventId: "e" })])).error?.message).toBe("WORKFLOW_ERROR e");
    });

    it.each([
      ["a lower case code", { code: "writeback_conflict", eventId: "e" }],
      ["a code that starts with a digit", { code: "1ABC", eventId: "e" }],
      ["a code with a space", { code: "A B", eventId: "e" }],
      ["a code with a newline", { code: "A\nB", eventId: "e" }],
      ["a code that is not a string", { code: 5, eventId: "e" }],
      ["no code", { eventId: "e" }],
      ["an empty code", { code: "", eventId: "e" }],
    ])("replaces %s with WORKFLOW_ERROR", async (_label, failure) => {
      expect((await close([marked(failure)])).error?.message).toBe("WORKFLOW_ERROR e");
    });

    it.each([
      ["text", "WRITEBACK_CONFLICT evt_a"],
      ["false", false],
      ["zero", 0],
      ["true", true],
      ["an empty text", ""],
      ["an array", ["WRITEBACK_CONFLICT"]],
    ])("treats a marker that is %s as a failure with no usable code", async (_label, failure) => {
      expect((await close([marked(failure)])).error?.message).toBe("WORKFLOW_ERROR");
    });

    it("never carries other text of the item into the error", async () => {
      const closed = await close([{ json: { failure: { code: "WRITEBACK_CONFLICT", eventId: "evt_a" }, token: "SECRET-MARKER", url: "https://x.example/?k=SECRET-MARKER" } }]);
      expect(closed.error?.message).not.toContain("SECRET-MARKER");
      expect(closed.error?.message).toMatch(/^[A-Z][A-Z0-9_]{0,63}( [A-Za-z0-9_-]{1,120})?$/);
    });

    it("ends the notification run as failed for every failure the delivery node reports", async () => {
      const secret = randomSecret();
      const cases: Array<[() => Promise<{ output: Item[] | null }>, string]> = [
        [() => deliver(secret, {}, [acceptedJob()], { http: () => reply(409, null) }), "WRITEBACK_CONFLICT"],
        [() => deliver(secret, {}, [acceptedJob()], { http: () => reply(403, null) }), "WRITEBACK_REJECTED"],
        [() => deliver(secret, {}, [acceptedJob()], { http: () => reply(503, null) }), "WRITEBACK_RETRIES_EXHAUSTED"],
        [() => deliver(secret, { mock: Object.freeze([]) }, [acceptedJob()]), "MOCK_DELIVERY_FAILED"],
      ];
      for (const [run, code] of cases) {
        const delivered = await run();
        const closed = await close(delivered.output ?? []);
        expect(closed.error?.message).toBe(`${code} ${EVENT_ID}`);
      }
      const clean = await deliver(secret, {}, [acceptedJob()]);
      expect((await close(clean.output ?? [])).error).toBeNull();
    });
  });
});
