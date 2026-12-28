import { describe, expect, it } from "vitest";

import { parseEventWriteback } from "../../../convex/domain/automationContract";
import {
  API,
  CONVEX_URL,
  ERRORS_FILE,
  NOTIFY_FILE,
  NOW_S,
  EVENT_TYPES,
  acceptedJob,
  canonicalText,
  codeOf,
  defaultEnv,
  eventOfType,
  firstJson,
  loadWorkflow,
  parsedBody,
  randomSecret,
  runCode,
  signText,
  validEvent,
  verifyCall,
  webhookItem,
  type HttpCall,
  type HttpReply,
  type Json,
  type RunResult,
  type WebhookInput,
} from "./support";

/*
 * The request notification workflow's two Code nodes, run in Node with a mocked
 * n8n context. REQ-025-AC1..AC3, REQ-030-AC3, REQ-030-AC4, REQ-033-AC1..AC4.
 */

const workflow = loadWorkflow(NOTIFY_FILE);
const VERIFY = codeOf(workflow, "Verify request");
const DELIVER = codeOf(workflow, "Mock delivery and write-back");
const FAIL = codeOf(workflow, "Fail if not written back");
const SANITIZE = codeOf(loadWorkflow(ERRORS_FILE), "Sanitize failure");

async function verify(input: WebhookInput, options: { secret?: string; staticData?: Json } = {}) {
  const secret = options.secret ?? input.secret;
  const result = await runCode(VERIFY, {
    items: [webhookItem(input)],
    env: defaultEnv(secret),
    ...(options.staticData ? { staticData: options.staticData } : {}),
  });
  return { result, json: firstJson(result) };
}

describe("verification: a valid request", () => {
  it("is accepted, with only the fields the next step needs", async () => {
    const secret = randomSecret();
    const { result, json } = await verify({ secret });
    expect(json).toEqual({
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
    const text = JSON.stringify(json);
    expect(text).not.toContain("Cordless drill");
    expect(text).not.toContain("2026-12-30");
    expect(text).not.toContain(secret);
    // Verification has no side effect: nothing sent, nothing stored.
    expect(result.calls).toHaveLength(0);
    expect(result.staticData).toEqual({});
  });

  it.each(EVENT_TYPES)("accepts %s", async (eventType) => {
    const secret = randomSecret();
    const { json } = await verify({ secret, body: eventOfType(eventType) });
    expect(json.accepted).toBe(true);
    expect((json.event as Json).eventType).toBe(eventType);
  });

  it("accepts the edges of the replay window, 300 seconds either way", async () => {
    const secret = randomSecret();
    expect((await verify({ secret, timestamp: NOW_S - 300 })).json.accepted).toBe(true);
    expect((await verify({ secret, timestamp: NOW_S + 300 })).json.accepted).toBe(true);
  });

  it("reads the raw body even when the binary helper is not offered", async () => {
    const secret = randomSecret();
    const result = await runCode(VERIFY, {
      items: [webhookItem({ secret })],
      env: defaultEnv(secret),
      binaryHelper: false,
    });
    expect(firstJson(result).accepted).toBe(true);
  });

  it("accepts the charset parameter on the media type", async () => {
    const secret = randomSecret();
    expect((await verify({ secret, contentType: "application/json; charset=utf-8" })).json.accepted).toBe(true);
    expect((await verify({ secret, contentType: "Application/JSON" })).json.accepted).toBe(true);
  });
});

describe("verification: refusals, each with a stable code and no side effect", () => {
  const cases: Array<[string, (secret: string) => WebhookInput, string, number]> = [
    ["bad signature", (secret) => ({ secret, signature: `v1=${"0".repeat(64)}` }), "INVALID_SIGNATURE", 401],
    [
      "last character of the signature changed",
      (secret) => {
        const good = signText(secret, NOW_S, "evt_borrow_request_created_k17abc", "/webhook/lendloop/v1/events", canonicalText(validEvent()));
        return { secret, signature: `${good.slice(0, -1)}${good.endsWith("0") ? "1" : "0"}` };
      },
      "INVALID_SIGNATURE",
      401,
    ],
    ["signed for another path", (secret) => ({ secret, signedPath: "/webhook/lendloop/v1/other" }), "INVALID_SIGNATURE", 401],
    [
      "signed for another path that only differs by a trailing slash",
      (secret) => ({ secret, signedPath: "/webhook/lendloop/v1/events/" }),
      "INVALID_SIGNATURE",
      401,
    ],
    [
      "body changed after signing",
      (secret) => ({
        secret,
        text: canonicalText(validEvent((event) => (event.occurredAt = 1))),
        signedText: canonicalText(validEvent()),
      }),
      "INVALID_SIGNATURE",
      401,
    ],
    ["timestamp changed after signing", (secret) => ({ secret, timestamp: NOW_S, signature: signText(secret, NOW_S + 1, "evt_borrow_request_created_k17abc", "/webhook/lendloop/v1/events", canonicalText(validEvent())) }), "INVALID_SIGNATURE", 401],
    ["stale timestamp (301 seconds old)", (secret) => ({ secret, timestamp: NOW_S - 301 }), "STALE_TIMESTAMP", 401],
    ["timestamp from the future (301 seconds ahead)", (secret) => ({ secret, timestamp: NOW_S + 301 }), "STALE_TIMESTAMP", 401],
    ["very old timestamp", (secret) => ({ secret, timestamp: 0 }), "STALE_TIMESTAMP", 401],
    ["event id header differs from the body", (secret) => ({ secret, headerEventId: "evt_other_event" }), "EVENT_ID_MISMATCH", 400],
    ["missing timestamp header", (secret) => ({ secret, timestamp: null }), "INVALID_HEADERS", 400],
    ["missing event id header", (secret) => ({ secret, headerEventId: null }), "INVALID_HEADERS", 400],
    ["missing signature header", (secret) => ({ secret, signature: null }), "INVALID_HEADERS", 400],
    ["timestamp with a decimal point", (secret) => ({ secret, timestamp: "1798459200.5" }), "INVALID_HEADERS", 400],
    ["timestamp with a leading zero", (secret) => ({ secret, timestamp: "01798459200" }), "INVALID_HEADERS", 400],
    ["timestamp in exponent form", (secret) => ({ secret, timestamp: "1e9" }), "INVALID_HEADERS", 400],
    ["event id header with a colon", (secret) => ({ secret, headerEventId: "evt:1" }), "INVALID_HEADERS", 400],
    ["event id header with a dot", (secret) => ({ secret, headerEventId: "evt.1" }), "INVALID_HEADERS", 400],
    ["signature not in hex", (secret) => ({ secret, signature: `v1=${"z".repeat(64)}` }), "INVALID_HEADERS", 400],
    ["signature in upper case hex", (secret) => ({ secret, signature: `v1=${"A".repeat(64)}` }), "INVALID_HEADERS", 400],
    ["another signature version", (secret) => ({ secret, signature: `v2=${"0".repeat(64)}` }), "UNSUPPORTED_VERSION", 400],
    ["wrong media type", (secret) => ({ secret, contentType: "text/plain" }), "UNSUPPORTED_MEDIA_TYPE", 415],
    ["no media type", (secret) => ({ secret, contentType: null }), "UNSUPPORTED_MEDIA_TYPE", 415],
    ["another charset", (secret) => ({ secret, contentType: "application/json; charset=latin1" }), "UNSUPPORTED_MEDIA_TYPE", 415],
    [
      "body over 16384 bytes",
      (secret) => ({ secret, body: { eventId: "evt_big", pad: "x".repeat(17000) } }),
      "PAYLOAD_TOO_LARGE",
      413,
    ],
    [
      "body that is not UTF-8",
      (secret) => ({ secret, rawBytes: Buffer.from([0x7b, 0xff, 0xfe, 0x7d]) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "signed text that is not canonical (spaces)",
      (secret) => ({ secret, text: JSON.stringify(validEvent(), null, 1) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "signed text with unordered keys",
      (secret) => ({ secret, text: JSON.stringify(Object.fromEntries(Object.entries(validEvent()).reverse())) }),
      "INVALID_PAYLOAD",
      400,
    ],
    ["signed text that is not JSON", (secret) => ({ secret, text: "not json", headerEventId: "evt_x" }), "INVALID_PAYLOAD", 400],
    ["signed body that is an array", (secret) => ({ secret, text: "[]", headerEventId: "evt_x" }), "INVALID_PAYLOAD", 400],
    ["signed body without an event id", (secret) => ({ secret, body: { schemaVersion: 1 }, headerEventId: "evt_x" }), "INVALID_PAYLOAD", 400],
    [
      "schemaVersion 2",
      (secret) => ({ secret, body: validEvent((event) => (event.schemaVersion = 2)) }),
      "UNSUPPORTED_VERSION",
      400,
    ],
    [
      "schemaVersion as text",
      (secret) => ({ secret, body: validEvent((event) => (event.schemaVersion = "1")) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "unknown event type",
      (secret) => ({ secret, body: validEvent((event) => (event.eventType = "borrow_request.deleted")) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "event type that is not text",
      (secret) => ({ secret, body: validEvent((event) => (event.eventType = ["borrow_request.created"])) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "unlisted key at the top level",
      (secret) => ({ secret, body: validEvent((event) => (event.recipientEmail = "x")) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "unlisted key in the request",
      (secret) => ({ secret, body: validEvent((event) => ((event.request as Json).description = "x")) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "unlisted key in the recipient",
      (secret) => ({ secret, body: validEvent((event) => ((event.recipient as Json).email = "x")) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "recipient role that does not match the event type",
      (secret) => ({ secret, body: validEvent((event) => ((event.recipient as Json).role = "borrower")) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "request status that does not match the event type",
      (secret) => ({ secret, body: validEvent((event) => ((event.request as Json).status = "approved")) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "idempotency key that is not derived from the event",
      (secret) => ({ secret, body: validEvent((event) => (event.idempotencyKey = "borrow_request.created:other")) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "occurredAt that is a fraction",
      (secret) => ({ secret, text: canonicalText(validEvent()).replace("1798459200000", "1798459200000.5") }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "end date before the start date",
      (secret) => ({ secret, body: validEvent((event) => ((event.request as Json).endDate = "2026-12-01")) }),
      "INVALID_PAYLOAD",
      400,
    ],
    [
      "tool name longer than 80 characters",
      (secret) => ({ secret, body: validEvent((event) => ((event.request as Json).toolName = "t".repeat(81))) }),
      "INVALID_PAYLOAD",
      400,
    ],
  ];

  it.each(cases)("%s", async (_name, build, code, status) => {
    const secret = randomSecret();
    const { result, json } = await verify(build(secret));
    expect(json).toEqual({ accepted: false, status, code });
    expect(result.calls).toHaveLength(0);
    expect(result.staticData).toEqual({});
  });

  it("refuses a request signed with another secret", async () => {
    const { result, json } = await verify({ secret: randomSecret() }, { secret: randomSecret() });
    expect(json).toEqual({ accepted: false, status: 401, code: "INVALID_SIGNATURE" });
    expect(result.staticData).toEqual({});
  });

  it("answers with a code only: nothing from the request is echoed", async () => {
    const { json } = await verify({
      secret: randomSecret(),
      body: validEvent((event) => ((event.request as Json).toolName = "SECRET-LOOKING-TOOL-NAME-1234")),
      signature: `v1=${"0".repeat(64)}`,
    });
    expect(Object.keys(json).sort()).toEqual(["accepted", "code", "status"]);
    expect(JSON.stringify(json)).not.toContain("SECRET-LOOKING");
  });

  it("refuses every request when the secret is missing, too short, blank or the environment is blocked", async () => {
    const item = () => webhookItem({ secret: randomSecret() });
    const refused = { accepted: false, status: 503, code: "AUTOMATION_NOT_CONFIGURED" };
    expect(firstJson(await runCode(VERIFY, { items: [item()], env: {} }))).toEqual(refused);
    expect(firstJson(await runCode(VERIFY, { items: [item()], env: { LENDLOOP_WEBHOOK_SECRET: "a".repeat(31) } }))).toEqual(refused);
    expect(firstJson(await runCode(VERIFY, { items: [item()], env: { LENDLOOP_WEBHOOK_SECRET: " ".repeat(40) } }))).toEqual(refused);
    expect(firstJson(await runCode(VERIFY, { items: [item()], env: "blocked" }))).toEqual(refused);
  });

  it("refuses when the crypto module is not allowed", async () => {
    const secret = randomSecret();
    const result = await runCode(VERIFY, { items: [webhookItem({ secret })], env: defaultEnv(secret), allowRequire: [] });
    expect(firstJson(result)).toEqual({ accepted: false, status: 503, code: "AUTOMATION_NOT_CONFIGURED" });
  });

  it("answers an unexpected failure with INTERNAL_ERROR and no detail", async () => {
    const secret = randomSecret();
    const item = webhookItem({ secret });
    const result = await runCode(VERIFY, {
      items: [item],
      env: defaultEnv(secret),
      staticData: Object.defineProperty({}, "events", {
        get() {
          throw new Error("storage detail that must not leak");
        },
      }),
    });
    expect(firstJson(result)).toEqual({ accepted: false, status: 500, code: "INTERNAL_ERROR" });
  });
});

describe("verification: de-duplication on the idempotency key", () => {
  const key = "k:borrow_request.created:k17abc";

  it("answers a repeat of a delivered and reported event with 200 and no further work", async () => {
    const secret = randomSecret();
    const { json } = await verify(
      { secret },
      { staticData: { events: { [key]: { eventId: "evt_borrow_request_created_k17abc", at: 1, writeback: "done" } } } },
    );
    expect(json).toMatchObject({ accepted: true, status: 200, outcome: "duplicate", action: "none" });
  });

  it("resumes the write-back of an event that was delivered but not reported", async () => {
    const secret = randomSecret();
    const { json } = await verify(
      { secret },
      { staticData: { events: { [key]: { eventId: "evt_borrow_request_created_k17abc", at: 1, writeback: "pending" } } } },
    );
    expect(json).toMatchObject({ accepted: true, outcome: "duplicate", action: "resume" });
  });

  it("does not repeat an event whose write-back was refused for good", async () => {
    const secret = randomSecret();
    const { json } = await verify(
      { secret },
      { staticData: { events: { [key]: { eventId: "evt_borrow_request_created_k17abc", at: 1, writeback: "final" } } } },
    );
    expect(json).toMatchObject({ accepted: true, outcome: "duplicate", action: "none" });
  });

  it("treats another event as new, and an empty memory as new", async () => {
    const secret = randomSecret();
    const other = await verify({ secret, body: eventOfType("borrow_request.approved") }, { staticData: { events: { [key]: { writeback: "done" } } } });
    expect(other.json).toMatchObject({ outcome: "accepted", action: "process" });
    const empty = await verify({ secret }, { staticData: { events: {} } });
    expect(empty.json).toMatchObject({ outcome: "accepted", action: "process" });
  });

  it("does not look at the idempotency key of a refused request", async () => {
    const secret = randomSecret();
    const { json } = await verify(
      { secret, signature: `v1=${"0".repeat(64)}` },
      { staticData: { events: { [key]: { writeback: "done" } } } },
    );
    expect(json).toMatchObject({ accepted: false, code: "INVALID_SIGNATURE" });
  });
});

describe("mock delivery and signed write-back", () => {
  type DeliverOptions = {
    items?: Json[];
    http?: (index: number) => HttpReply;
    staticData?: Json;
    env?: Record<string, string>;
    taskRunner?: boolean;
  };

  // The delivery node alone.
  async function deliverRaw(secret: string, options: DeliverOptions = {}) {
    const items = (options.items ?? [acceptedJob().json]).map((json) => ({ json }));
    const reply = options.http;
    return runCode(DELIVER, {
      items,
      env: options.env ?? defaultEnv(secret),
      staticData: options.staticData,
      http: reply ? (_call: HttpCall, index: number) => reply(index) : undefined,
      taskRunner: options.taskRunner,
    });
  }

  // The delivery node and then the node that ends a failed run, as the graph runs them. The delivery node
  // must finish normally (n8n 2.50.20 drops the static data changes of a Code node that throws), so a failed
  // run shows up as the error of the second node, with the static data the first node saved.
  async function deliver(secret: string, options: DeliverOptions = {}): Promise<RunResult> {
    const raw = await deliverRaw(secret, options);
    if (raw.error) throw raw.error;
    const closing = await runCode(FAIL, { items: raw.output ?? [] });
    return { ...raw, output: closing.output, error: closing.error };
  }

  it("records a mock notification without contact data and reports sent, signed", async () => {
    const secret = randomSecret();
    const result = await deliver(secret);
    expect(result.error).toBeNull();
    expect(firstJson(result)).toEqual({
      eventId: "evt_borrow_request_created_k17abc",
      outcome: "sent",
      writeback: "ok",
      attempts: 1,
    });

    // The mock record holds the recipient role, the event type and the event id, and nothing else.
    const mock = result.staticData.mock as Array<Record<string, unknown>>;
    expect(mock).toHaveLength(1);
    expect(Object.keys(mock[0]).sort()).toEqual(["at", "eventId", "eventType", "recipientRole"]);
    expect(mock[0]).toMatchObject({
      eventId: "evt_borrow_request_created_k17abc",
      eventType: "borrow_request.created",
      recipientRole: "lender",
    });
    // The event is remembered with the state of its write-back, and nothing else.
    const events = result.staticData.events as Record<string, Json>;
    expect(Object.keys(events)).toEqual(["k:borrow_request.created:k17abc"]);
    const remembered = events["k:borrow_request.created:k17abc"];
    expect(Object.keys(remembered).sort()).toEqual(["at", "eventId", "writeback"]);
    expect(remembered).toMatchObject({ eventId: "evt_borrow_request_created_k17abc", writeback: "done" });

    // One signed POST to the event write-back path, which Convex's own verifier accepts.
    expect(result.calls).toHaveLength(1);
    const call = result.calls[0];
    expect(call.url).toBe(`${CONVEX_URL}${API.eventsWriteback}`);
    expect(call.headers.Authorization).toBeUndefined();
    const verified = await verifyCall(call, secret, API.eventsWriteback);
    expect(verified.ok).toBe(true);
    const parsed = parseEventWriteback(parsedBody(call));
    expect(parsed).toEqual({
      ok: true,
      value: {
        schemaVersion: 1,
        eventId: "evt_borrow_request_created_k17abc",
        idempotencyKey: "wb:evt_borrow_request_created_k17abc:sent",
        outcome: "sent",
      },
    });
    expect(call.headers["X-LendLoop-Event-Id"]).toBe("evt_borrow_request_created_k17abc");
    // The body holds no recipient and no message.
    expect(call.body).not.toContain("lender");
    expect(call.body).not.toContain("Cordless");
  });

  it("does not send the write-back with a redirect, and never with an Authorization header", async () => {
    const secret = randomSecret();
    const result = await deliver(secret);
    expect(result.calls[0].options.disableFollowRedirect).toBe(true);
    expect(result.calls[0].options.timeout).toBe(10000);
    expect(Object.keys(result.calls[0].headers).sort()).toEqual([
      "Content-Type",
      "X-LendLoop-Event-Id",
      "X-LendLoop-Signature",
      "X-LendLoop-Timestamp",
    ]);
  });

  it("does nothing for a repeat that was already reported", async () => {
    const secret = randomSecret();
    const result = await deliver(secret, { items: [acceptedJob({ action: "none" }).json] });
    expect(result.output).toEqual([]);
    expect(result.calls).toHaveLength(0);
    expect(result.staticData).toEqual({});
  });

  it("resumes only the write-back, with no second mock record, and the same body and key", async () => {
    const secret = randomSecret();
    const first = await deliver(secret, { http: () => ({ statusCode: 503 }) });
    expect(first.error?.message).toBe("WRITEBACK_RETRIES_EXHAUSTED evt_borrow_request_created_k17abc");
    // The delivery stays remembered as not yet reported.
    const events = first.staticData.events as Record<string, { writeback: string }>;
    expect(events["k:borrow_request.created:k17abc"].writeback).toBe("pending");

    const second = await deliver(secret, { items: [acceptedJob({ action: "resume" }).json], staticData: first.staticData });
    expect(second.error).toBeNull();
    expect((second.staticData.mock as unknown[]).length).toBe(1);
    expect(second.calls).toHaveLength(1);
    expect(second.calls[0].body).toBe(first.calls[0].body);
    expect((second.staticData.events as Record<string, { writeback: string }>)["k:borrow_request.created:k17abc"].writeback).toBe("done");
  });

  describe("bounded retry of the write-back", () => {
    it.each([429, 500, 502, 503, 504])("retries %i and succeeds on the second try", async (status) => {
      const secret = randomSecret();
      const replies: HttpReply[] = [{ statusCode: status }, { statusCode: 200, body: { ok: true, outcome: "accepted" } }];
      const result = await deliver(secret, { http: (index) => replies[index] });
      expect(result.error).toBeNull();
      expect(result.calls).toHaveLength(2);
      expect(result.sleeps).toEqual([2000]);
      expect(firstJson(result)).toMatchObject({ writeback: "ok", attempts: 2 });
    });

    it("retries a network error and a timeout, with the same event id, body and key each time, and a fresh signature", async () => {
      const secret = randomSecret();
      const replies: HttpReply[] = [new Error("ECONNRESET"), new Error("ETIMEDOUT"), { statusCode: 200, body: { ok: true } }];
      const result = await deliver(secret, { http: (index) => replies[index] });
      expect(result.error).toBeNull();
      expect(result.calls).toHaveLength(3);
      expect(result.sleeps).toEqual([2000, 10000]);
      const bodies = new Set(result.calls.map((call) => call.body));
      expect(bodies.size).toBe(1);
      expect(new Set(result.calls.map((call) => call.headers["X-LendLoop-Event-Id"])).size).toBe(1);
      for (const call of result.calls) {
        expect((await verifyCall(call, secret, API.eventsWriteback, result.clock.now)).ok).toBe(true);
      }
    });

    it("gives up after three tries and makes the failure visible with a stable code", async () => {
      const secret = randomSecret();
      const result = await deliver(secret, { http: () => ({ statusCode: 503 }) });
      expect(result.calls).toHaveLength(3);
      expect(result.sleeps).toEqual([2000, 10000]);
      expect(result.error?.message).toBe("WRITEBACK_RETRIES_EXHAUSTED evt_borrow_request_created_k17abc");
    });

    it("gives up after three network errors", async () => {
      const secret = randomSecret();
      const result = await deliver(secret, { http: () => new Error("ECONNREFUSED") });
      expect(result.calls).toHaveLength(3);
      expect(result.error?.message).toMatch(/^WRITEBACK_RETRIES_EXHAUSTED /);
    });

    it.each([400, 401, 403, 404, 413, 415])("never retries a %i", async (status) => {
      const secret = randomSecret();
      const result = await deliver(secret, { http: () => ({ statusCode: status, body: { ok: false, code: "INVALID_PAYLOAD" } }) });
      expect(result.calls).toHaveLength(1);
      expect(result.sleeps).toEqual([]);
      expect(result.error?.message).toBe("WRITEBACK_REJECTED evt_borrow_request_created_k17abc");
      const events = result.staticData.events as Record<string, { writeback: string }>;
      expect(events["k:borrow_request.created:k17abc"].writeback).toBe("final");
    });

    it.each(["IDEMPOTENCY_KEY_REUSED", "CALLBACK_STATE_CONFLICT"])("treats a 409 %s as final: no retry", async (code) => {
      const secret = randomSecret();
      const result = await deliver(secret, { http: () => ({ statusCode: 409, body: { ok: false, code } }) });
      expect(result.calls).toHaveLength(1);
      expect(result.sleeps).toEqual([]);
      expect(result.error?.message).toBe("WRITEBACK_CONFLICT evt_borrow_request_created_k17abc");
    });

    it("does not retry a status outside the retryable list, such as 501", async () => {
      const secret = randomSecret();
      const result = await deliver(secret, { http: () => ({ statusCode: 501 }) });
      expect(result.calls).toHaveLength(1);
      expect(result.error?.message).toMatch(/^WRITEBACK_REJECTED /);
    });
  });

  it("reports a delivery that failed as failed with a stable code, then shows the failure", async () => {
    const secret = randomSecret();
    const result = await deliver(secret, { staticData: { mock: Object.freeze([]) } });
    expect(result.calls).toHaveLength(1);
    const parsed = parseEventWriteback(parsedBody(result.calls[0]));
    expect(parsed).toEqual({
      ok: true,
      value: {
        schemaVersion: 1,
        eventId: "evt_borrow_request_created_k17abc",
        idempotencyKey: "wb:evt_borrow_request_created_k17abc:failed",
        outcome: "failed",
        errorCode: "MOCK_DELIVERY_FAILED",
      },
    });
    expect(result.error?.message).toBe("MOCK_DELIVERY_FAILED evt_borrow_request_created_k17abc");
    // A failed delivery is not remembered as delivered, so a redelivery is processed again.
    expect(result.staticData.events).toEqual({});
  });

  it("fails visibly, and sends nothing, when the secret or the address is missing", async () => {
    const result = await deliver(randomSecret(), { env: { LENDLOOP_WEBHOOK_SECRET: randomSecret() } });
    expect(result.error?.message).toBe("AUTOMATION_NOT_CONFIGURED evt_borrow_request_created_k17abc");
    expect(result.calls).toHaveLength(0);
    const noSecret = await deliver(randomSecret(), { env: { LENDLOOP_CONVEX_SITE_URL: CONVEX_URL } });
    expect(noSecret.error?.message).toMatch(/^AUTOMATION_NOT_CONFIGURED/);
    expect(noSecret.calls).toHaveLength(0);
  });

  it("keeps the remembered events and mock records bounded", async () => {
    const secret = randomSecret();
    const events: Record<string, unknown> = {};
    for (let index = 0; index < 5000; index += 1) events[`k:old:${index}`] = { eventId: `e${index}`, at: 1_798_459_000_000 + index, writeback: "done" };
    const mock = Array.from({ length: 50 }, (_, index) => ({ eventId: `e${index}`, eventType: "t", recipientRole: "lender", at: index }));
    const result = await deliver(secret, { staticData: { events, mock } });
    expect(Object.keys(result.staticData.events as Json).length).toBeLessThanOrEqual(5000);
    expect((result.staticData.mock as unknown[]).length).toBe(50);
    expect(Object.keys(result.staticData.events as Json)).toContain("k:borrow_request.created:k17abc");
  });

  it("forgets events older than 30 days", async () => {
    const secret = randomSecret();
    const old = { "k:old:1": { eventId: "e1", at: 1, writeback: "done" } };
    const result = await deliver(secret, { staticData: { events: old } });
    expect(Object.keys(result.staticData.events as Json)).toEqual(["k:borrow_request.created:k17abc"]);
  });

  /*
   * n8n 2.50.20: the JavaScript task runner hands the changed static data back only when a Code node finishes
   * normally. A node that throws loses its static data changes, so a failed run forgot the event and a repeat
   * was delivered again. The delivery node therefore never throws: it returns a failure marker, and the next
   * node, "Fail if not written back", throws the same error text, so the run still ends as failed.
   */
  describe("a failed run: the delivery node returns a marker, the next node ends the run", () => {
    const EVENT_ID = "evt_borrow_request_created_k17abc";
    const KEY = "k:borrow_request.created:k17abc";
    const refused = (statusCode: number, code: string) => () => ({ statusCode, body: { ok: false, code } }) as HttpReply;

    // What the saved static data must hold after the delivery node: a write-back state, "forgotten" (the event is
    // not remembered, so a redelivery is processed again) or "untouched" (nothing was stored).
    const cases: Array<[string, () => DeliverOptions, string, string]> = [
      ["write-back refused (404)", () => ({ http: refused(404, "EVENT_NOT_FOUND") }), "WRITEBACK_REJECTED", "final"],
      ["write-back conflict (409)", () => ({ http: refused(409, "CALLBACK_STATE_CONFLICT") }), "WRITEBACK_CONFLICT", "final"],
      ["write-back retries exhausted (503)", () => ({ http: () => ({ statusCode: 503 }) }), "WRITEBACK_RETRIES_EXHAUSTED", "pending"],
      ["mock delivery failed", () => ({ staticData: { mock: Object.freeze([]) } }), "MOCK_DELIVERY_FAILED", "forgotten"],
      [
        "not configured",
        () => ({ env: { LENDLOOP_CONVEX_SITE_URL: CONVEX_URL } }),
        "AUTOMATION_NOT_CONFIGURED",
        "untouched",
      ],
    ];

    it.each(cases)("%s: finishes normally with the marker and keeps what it saved", async (_name, options, code, state) => {
      const raw = await deliverRaw(randomSecret(), options());
      expect(raw.error).toBeNull();
      const json = firstJson(raw);
      expect(json.failure).toEqual({ code, eventId: EVENT_ID });
      if (state === "untouched") {
        expect(json).toEqual({ failure: { code, eventId: EVENT_ID } });
        expect(raw.staticData).toEqual({});
      } else if (state === "forgotten") {
        expect(raw.staticData.events).toEqual({});
      } else {
        const events = raw.staticData.events as Record<string, { writeback: string }>;
        expect(Object.keys(events)).toEqual([KEY]);
        expect(events[KEY].writeback).toBe(state);
        expect((raw.staticData.mock as unknown[]).length).toBe(1);
      }
    });

    it.each(cases)("%s: the next node throws the same code and event id, and the sanitizer reads it", async (_name, options, code) => {
      const raw = await deliverRaw(randomSecret(), options());
      const closing = await runCode(FAIL, { items: raw.output ?? [] });
      expect(closing.output).toBeNull();
      expect(closing.error?.message).toBe(`${code} ${EVENT_ID}`);

      const sanitized = firstJson(
        await runCode(SANITIZE, {
          items: [{ json: { workflow: { id: "LendLoopNotify01" }, execution: { id: "1234", error: { message: closing.error?.message } } } }],
        }),
      );
      expect(sanitized).toMatchObject({ errorCode: code, eventId: EVENT_ID, workflowId: "LendLoopNotify01" });
    });

    it("keeps the event after a refused write-back, so the same event is a duplicate and is not delivered twice", async () => {
      const secret = randomSecret();
      const raw = await deliverRaw(secret, { http: refused(404, "EVENT_NOT_FOUND") });
      // The saved memory is what Verify request reads for the repeat.
      const again = await runCode(VERIFY, {
        items: [webhookItem({ secret })],
        env: defaultEnv(secret),
        staticData: raw.staticData,
      });
      expect(firstJson(again)).toMatchObject({ accepted: true, status: 200, outcome: "duplicate", action: "none" });
    });

    it("works the same under the task runner's replaced functions", async () => {
      const raw = await deliverRaw(randomSecret(), { http: refused(404, "EVENT_NOT_FOUND"), taskRunner: true });
      expect(raw.error).toBeNull();
      expect(JSON.parse(JSON.stringify(firstJson(raw).failure))).toEqual({ code: "WRITEBACK_REJECTED", eventId: EVENT_ID });
      const closing = await runCode(FAIL, { items: raw.output ?? [], taskRunner: true });
      expect(closing.error?.message).toBe(`WRITEBACK_REJECTED ${EVENT_ID}`);
    });

    it("marks each job, goes on with the next one, and the run ends with the first failure", async () => {
      const approved = {
        eventId: "evt_borrow_request_approved_k17abc",
        eventType: "borrow_request.approved",
        recipientRole: "borrower",
        idempotencyKey: "borrow_request.approved:k17abc",
      };
      const raw = await deliverRaw(randomSecret(), {
        items: [acceptedJob().json, acceptedJob({ event: approved }).json],
        http: (index) => (index === 0 ? { statusCode: 404, body: { ok: false, code: "EVENT_NOT_FOUND" } } : { statusCode: 200, body: { ok: true } }),
      });
      expect(raw.error).toBeNull();
      expect(raw.calls).toHaveLength(2);
      expect(raw.output?.map((item) => item.json.failure)).toEqual([{ code: "WRITEBACK_REJECTED", eventId: EVENT_ID }, undefined]);
      // Both events are remembered, the failed one and the one after it. `.sort()` puts "approved" before "created".
      expect(Object.keys(raw.staticData.events as Json).sort()).toEqual(["k:borrow_request.approved:k17abc", KEY]);
      const closing = await runCode(FAIL, { items: raw.output ?? [] });
      expect(closing.error?.message).toBe(`WRITEBACK_REJECTED ${EVENT_ID}`);
    });

    it("adds no marker to a run that went well, and the next node hands the result on unchanged", async () => {
      const raw = await deliverRaw(randomSecret());
      expect(raw.error).toBeNull();
      expect(Object.keys(firstJson(raw)).sort()).toEqual(["attempts", "eventId", "outcome", "writeback"]);
      const closing = await runCode(FAIL, { items: raw.output ?? [] });
      expect(closing.error).toBeNull();
      expect(closing.output).toEqual(raw.output);
      expect((await runCode(FAIL, { items: [] })).output).toEqual([]);
    });

    it("the next node sends nothing and never touches static data", async () => {
      const seed = { events: { [KEY]: { eventId: EVENT_ID, at: 1, writeback: "final" } }, mock: [{ eventId: EVENT_ID, at: 1 }] };
      const staticData = structuredClone(seed);
      const closing = await runCode(FAIL, {
        items: [{ json: { failure: { code: "WRITEBACK_REJECTED", eventId: EVENT_ID } } }],
        staticData,
        env: defaultEnv(randomSecret()),
      });
      expect(closing.error?.message).toBe(`WRITEBACK_REJECTED ${EVENT_ID}`);
      expect(closing.calls).toHaveLength(0);
      expect(closing.staticData).toEqual(seed);
    });

    it("the next node copies nothing but a code of the stable shape and an id of the sanitizer's shape", async () => {
      const message = async (failure: unknown) =>
        (await runCode(FAIL, { items: [{ json: { failure, detail: "Cordless drill" } }] })).error?.message;
      expect(await message({ code: "WRITEBACK_REJECTED" })).toBe("WRITEBACK_REJECTED");
      expect(await message({ code: "WRITEBACK_REJECTED", eventId: "a b/../c" })).toBe("WRITEBACK_REJECTED");
      expect(await message({ code: "not a stable code", eventId: EVENT_ID })).toBe(`WORKFLOW_ERROR ${EVENT_ID}`);
      expect(await message({ code: 5, eventId: 7 })).toBe("WORKFLOW_ERROR");
      expect(await message(true)).toBe("WORKFLOW_ERROR");
    });

    it("the delivery node source never throws; the closing node does", () => {
      expect(DELIVER).not.toMatch(/\bthrow\b/);
      expect(FAIL).toMatch(/throw new Error\(/);
    });
  });
});
