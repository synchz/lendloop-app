import { describe, expect, it } from "vitest";

import {
  EVENT_TYPES,
  NOTIFY_FILE,
  NOW_MS,
  NOW_S,
  WEBHOOK_PATH,
  canonicalText,
  codeOf,
  defaultEnv,
  eventOfType,
  firstJson,
  loadWorkflow,
  randomSecret,
  runCode,
  signText,
  validEvent,
  webhookItem,
  type Clock,
  type Item,
  type Json,
  type RunOptions,
  type WebhookInput,
} from "./support";

/*
 * Order and boundaries of the request check in the notification workflow's first
 * node. Nothing is sent and nothing is stored by a refusal, whatever the reason.
 * REQ-025-AC1, REQ-025-AC2, REQ-025-AC3, REQ-030-AC3, REQ-030-AC4, REQ-031-AC1.
 */

const VERIFY = codeOf(loadWorkflow(NOTIFY_FILE), "Verify request");

const STATUS: Record<string, number> = {
  INVALID_HEADERS: 400,
  UNSUPPORTED_VERSION: 400,
  INVALID_PAYLOAD: 400,
  EVENT_ID_MISMATCH: 400,
  INVALID_SIGNATURE: 401,
  STALE_TIMESTAMP: 401,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  AUTOMATION_NOT_CONFIGURED: 503,
};

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

type VerifyOptions = {
  clock?: Clock;
  env?: Record<string, string> | "blocked";
  staticData?: Json;
  allowRequire?: string[];
  binaryHelper?: boolean;
  mutate?: (item: Item) => void;
};

const HEX64 = "0".repeat(64);
const EVENT_ID = String(validEvent().eventId);

// A canonical body of exactly the given size in bytes: the event plus a padding field made of 2-byte characters.
function bodyOfSize(bytes: number): { body: Json; text: string } {
  const body = validEvent();
  body.pad = "";
  const rest = bytes - Buffer.byteLength(canonicalText(body), "utf8");
  body.pad = "é".repeat(Math.floor(rest / 2)) + "a".repeat(rest % 2);
  const text = canonicalText(body);
  expect(Buffer.byteLength(text, "utf8")).toBe(bytes);
  return { body, text };
}

describe.each([
  ["plain Node", false],
  ["the task runner overrides", true],
])("the request check in %s", (_name, taskRunner) => {
  async function verify(input: WebhookInput, options: VerifyOptions = {}) {
    const item = webhookItem(input);
    options.mutate?.(item);
    const run: RunOptions = {
      items: [item],
      env: options.env ?? defaultEnv(input.secret),
      staticData: options.staticData ?? {},
      taskRunner,
    };
    if (options.clock) run.clock = options.clock;
    if (options.allowRequire) run.allowRequire = options.allowRequire;
    if (options.binaryHelper !== undefined) run.binaryHelper = options.binaryHelper;
    return runCode(VERIFY, run);
  }

  async function expectRefused(input: WebhookInput, code: string, options: VerifyOptions = {}) {
    const result = await verify(input, options);
    expect(result.error).toBeNull();
    expect(plain(firstJson(result))).toEqual({ accepted: false, status: STATUS[code], code });
    expect(result.calls).toHaveLength(0);
    expect(result.sleeps).toHaveLength(0);
    if (!options.staticData) expect(result.staticData).toEqual({});
  }

  async function expectAccepted(input: WebhookInput, options: VerifyOptions = {}) {
    const result = await verify(input, options);
    expect(result.error).toBeNull();
    const json = plain(firstJson(result));
    expect(json).toMatchObject({ accepted: true, status: 200 });
    expect(result.calls).toHaveLength(0);
    return json;
  }

  describe("body size", () => {
    it("accepts a body of exactly 16384 bytes as far as the size goes (it fails later, on its fields)", async () => {
      const secret = randomSecret();
      const { body, text } = bodyOfSize(16384);
      await expectRefused({ secret, body, text }, "INVALID_PAYLOAD");
    });

    it("accepts a body of 16383 bytes as far as the size goes", async () => {
      const secret = randomSecret();
      const { body, text } = bodyOfSize(16383);
      await expectRefused({ secret, body, text }, "INVALID_PAYLOAD");
    });

    it("refuses a body of 16385 bytes", async () => {
      const secret = randomSecret();
      const { body, text } = bodyOfSize(16385);
      await expectRefused({ secret, body, text }, "PAYLOAD_TOO_LARGE");
    });

    it("counts bytes, not characters", async () => {
      const secret = randomSecret();
      const { body, text } = bodyOfSize(16385);
      expect(text.length).toBeLessThan(16385);
      await expectRefused({ secret, body, text }, "PAYLOAD_TOO_LARGE");
    });

    it("refuses a body that is too large before the signature or the headers are read", async () => {
      const secret = randomSecret();
      const { body, text } = bodyOfSize(16385);
      await expectRefused({ secret, body, text, signature: HEX64, timestamp: null, headerEventId: null }, "PAYLOAD_TOO_LARGE");
    });

    it("refuses an oversized body with a wrong media type as a media type problem first", async () => {
      const secret = randomSecret();
      const { body, text } = bodyOfSize(16385);
      await expectRefused({ secret, body, text, contentType: "text/plain" }, "UNSUPPORTED_MEDIA_TYPE");
    });

    it("refuses an empty body", async () => {
      await expectRefused({ secret: randomSecret(), text: "" }, "INVALID_PAYLOAD");
    });
  });

  describe("media type", () => {
    it.each([
      ["application/json"],
      ["application/json; charset=utf-8"],
      ["application/json;charset=utf-8"],
      ["application/json; charset=UTF-8"],
      ["APPLICATION/JSON"],
      ["Application/Json ; Charset=Utf-8"],
    ])("accepts %s", async (contentType) => {
      await expectAccepted({ secret: randomSecret(), contentType });
    });

    it.each([
      ["application/json; charset=iso-8859-1"],
      ["application/json; charset=utf-16"],
      ["application/json; charset=utf-8; boundary=x"],
      ["application/json; boundary=x"],
      ["application/json;"],
      ["application/json; charset="],
      ["application/jsonx"],
      ["application/x-json"],
      ["application/json, text/plain"],
      ["text/json"],
      ["text/plain"],
      ["multipart/form-data"],
      [""],
    ])("refuses %s", async (contentType) => {
      await expectRefused({ secret: randomSecret(), contentType }, "UNSUPPORTED_MEDIA_TYPE");
    });

    it("refuses a missing media type", async () => {
      await expectRefused({ secret: randomSecret(), contentType: null }, "UNSUPPORTED_MEDIA_TYPE");
    });

    it("refuses a media type that is not a string", async () => {
      await expectRefused({ secret: randomSecret() }, "UNSUPPORTED_MEDIA_TYPE", {
        mutate: (item) => {
          (item.json.headers as Json)["content-type"] = ["application/json"];
        },
      });
    });

    it("judges the media type before the signature", async () => {
      await expectRefused({ secret: randomSecret(), contentType: "text/plain", signature: `v1=${HEX64}` }, "UNSUPPORTED_MEDIA_TYPE");
    });
  });

  describe("timestamp", () => {
    it.each([0, 1, 299, 300])("accepts a timestamp %i seconds in the past", async (age) => {
      await expectAccepted({ secret: randomSecret(), timestamp: NOW_S - age });
    });

    it.each([1, 299, 300])("accepts a timestamp %i seconds in the future", async (ahead) => {
      await expectAccepted({ secret: randomSecret(), timestamp: NOW_S + ahead });
    });

    it.each([301, 302, 3600])("refuses a timestamp %i seconds in the past", async (age) => {
      await expectRefused({ secret: randomSecret(), timestamp: NOW_S - age }, "STALE_TIMESTAMP");
    });

    it.each([301, 302, 3600])("refuses a timestamp %i seconds in the future", async (ahead) => {
      await expectRefused({ secret: randomSecret(), timestamp: NOW_S + ahead }, "STALE_TIMESTAMP");
    });

    it("compares whole seconds: 300.999 seconds of difference is inside, 301.000 outside (past)", async () => {
      const secret = randomSecret();
      await expectAccepted({ secret }, { clock: { now: NOW_MS + 300999 } });
      await expectRefused({ secret }, "STALE_TIMESTAMP", { clock: { now: NOW_MS + 301000 } });
    });

    it("compares whole seconds on the future side too", async () => {
      const secret = randomSecret();
      await expectAccepted({ secret }, { clock: { now: NOW_MS - 300000 } });
      await expectRefused({ secret }, "STALE_TIMESTAMP", { clock: { now: NOW_MS - 300001 } });
    });

    it("refuses the epoch", async () => {
      await expectRefused({ secret: randomSecret(), timestamp: "0" }, "STALE_TIMESTAMP");
    });

    it("refuses a twelve digit timestamp that is far away", async () => {
      await expectRefused({ secret: randomSecret(), timestamp: "999999999999" }, "STALE_TIMESTAMP");
    });

    it.each([
      ["a leading zero", `0${NOW_S}`],
      ["two zeros", "00"],
      ["milliseconds (thirteen digits)", `${NOW_S}000`],
      ["a plus sign", `+${NOW_S}`],
      ["a minus sign", "-1"],
      ["a fraction", `${NOW_S}.0`],
      ["a leading space", ` ${NOW_S}`],
      ["a trailing space", `${NOW_S} `],
      ["an exponent", "1e9"],
      ["hexadecimal", "0x10"],
      ["empty text", ""],
      ["non-ASCII digits", "١٢٣"],
    ])("refuses a timestamp with %s as bad headers", async (_label, timestamp) => {
      await expectRefused({ secret: randomSecret(), timestamp }, "INVALID_HEADERS");
    });

    it("refuses a missing timestamp header", async () => {
      await expectRefused({ secret: randomSecret(), timestamp: null }, "INVALID_HEADERS");
    });

    it("judges the timestamp format before staleness and the signature", async () => {
      await expectRefused({ secret: randomSecret(), timestamp: "00", signature: `v1=${HEX64}` }, "INVALID_HEADERS");
    });

    it("judges staleness before the signature", async () => {
      await expectRefused({ secret: randomSecret(), timestamp: NOW_S - 301, signature: `v1=${HEX64}` }, "STALE_TIMESTAMP");
    });
  });

  describe("signature", () => {
    it.each([
      ["v2", `v2=${HEX64}`],
      ["v0", `v0=${HEX64}`],
      ["v10", `v10=${HEX64}`],
      ["v01", `v01=${HEX64}`],
      ["a very large version", `v${"9".repeat(20)}=${HEX64}`],
      ["v2 with a short value", "v2=abc"],
    ])("refuses version %s as an unsupported version", async (_label, signature) => {
      await expectRefused({ secret: randomSecret(), signature }, "UNSUPPORTED_VERSION");
    });

    it("refuses an unsupported version before it looks at the timestamp age", async () => {
      await expectRefused({ secret: randomSecret(), timestamp: NOW_S - 1000, signature: `v2=${HEX64}` }, "UNSUPPORTED_VERSION");
    });

    it.each([
      ["a value with 63 hex digits", `v1=${"a".repeat(63)}`],
      ["a value with 65 hex digits", `v1=${"a".repeat(65)}`],
      ["upper case hex", `v1=${"A".repeat(64)}`],
      ["non-hex characters", `v1=${"g".repeat(64)}`],
      ["no prefix", "a".repeat(64)],
      ["an upper case prefix", `V1=${"a".repeat(64)}`],
      ["a colon instead of an equals sign", `v1:${"a".repeat(64)}`],
      ["a trailing space", `v1=${"a".repeat(64)} `],
      ["an empty value", "v1="],
      ["empty text", ""],
    ])("refuses %s as bad headers", async (_label, signature) => {
      await expectRefused({ secret: randomSecret(), signature }, "INVALID_HEADERS");
    });

    it("refuses a missing signature header", async () => {
      await expectRefused({ secret: randomSecret(), signature: null }, "INVALID_HEADERS");
    });

    it("refuses one changed hex digit", async () => {
      const secret = randomSecret();
      const good = signText(secret, NOW_S, EVENT_ID, WEBHOOK_PATH, canonicalText(validEvent()));
      const last = good.endsWith("0") ? "1" : "0";
      await expectRefused({ secret, signature: good.slice(0, -1) + last }, "INVALID_SIGNATURE");
    });

    it("refuses a signature made with another key", async () => {
      await expectRefused({ secret: randomSecret(), signature: signText(randomSecret(), NOW_S, EVENT_ID, WEBHOOK_PATH, canonicalText(validEvent())) }, "INVALID_SIGNATURE");
    });

    it.each([
      ["the test path", "/webhook-test/lendloop/v1/events"],
      ["a trailing slash", `${WEBHOOK_PATH}/`],
      ["another path", "/webhook/lendloop/v2/events"],
      ["the write-back path", "/api/automation/v1/events/writeback"],
    ])("refuses a signature made for %s", async (_label, signedPath) => {
      await expectRefused({ secret: randomSecret(), signedPath }, "INVALID_SIGNATURE");
    });

    it("refuses a signature made for another timestamp", async () => {
      const secret = randomSecret();
      const signature = signText(secret, NOW_S - 1, EVENT_ID, WEBHOOK_PATH, canonicalText(validEvent()));
      await expectRefused({ secret, signature }, "INVALID_SIGNATURE");
    });

    it("refuses a signature made for another event id", async () => {
      const secret = randomSecret();
      await expectRefused({ secret, signedEventId: "evt_other_event" }, "INVALID_SIGNATURE");
    });

    it("refuses a body changed after signing", async () => {
      const secret = randomSecret();
      const other = validEvent((event) => ((event.request as Json).toolName = "Another tool"));
      await expectRefused({ secret, body: other, signedText: canonicalText(validEvent()) }, "INVALID_SIGNATURE");
    });

    it("refuses a signature over a text with a trailing newline when the body has none", async () => {
      await expectRefused({ secret: randomSecret(), signedText: `${canonicalText(validEvent())}\n` }, "INVALID_SIGNATURE");
    });

    it("judges the signature before the canonical form and the event id", async () => {
      const body = validEvent();
      const descending = Object.fromEntries(Object.entries(body).sort(([a], [b]) => (a < b ? 1 : -1)));
      await expectRefused({ secret: randomSecret(), body, text: JSON.stringify(descending), signature: `v1=${HEX64}` }, "INVALID_SIGNATURE");
      await expectRefused({ secret: randomSecret(), headerEventId: "evt_other_event", signature: `v1=${HEX64}` }, "INVALID_SIGNATURE");
    });
  });

  describe("header event id", () => {
    it.each([
      ["a colon", "evt:a"],
      ["a dot", "evt.a"],
      ["a space", "evt a"],
      ["129 characters", "a".repeat(129)],
      ["a non-ASCII letter", "évt_a"],
      ["a control character", "evt_\u007f"],
      ["a tab", "evt\ta"],
      ["a newline", "evt\na"],
      ["empty text", ""],
    ])("refuses an id with %s", async (_label, headerEventId) => {
      await expectRefused({ secret: randomSecret(), headerEventId }, "INVALID_HEADERS");
    });

    it("refuses a missing id header", async () => {
      await expectRefused({ secret: randomSecret(), headerEventId: null }, "INVALID_HEADERS");
    });

    it("refuses an id header that is not a string", async () => {
      await expectRefused({ secret: randomSecret() }, "INVALID_HEADERS", {
        mutate: (item) => {
          (item.json.headers as Json)["x-lendloop-event-id"] = [EVENT_ID];
        },
      });
    });

    it("refuses a header that holds a timestamp that is not a string", async () => {
      await expectRefused({ secret: randomSecret() }, "INVALID_HEADERS", {
        mutate: (item) => {
          (item.json.headers as Json)["x-lendloop-timestamp"] = NOW_S;
        },
      });
    });

    it("treats a safe id of 128 characters as safe and then as a mismatch", async () => {
      await expectRefused({ secret: randomSecret(), headerEventId: "a".repeat(128) }, "EVENT_ID_MISMATCH");
    });

    it("refuses an id that differs from the body only by case", async () => {
      await expectRefused({ secret: randomSecret(), headerEventId: EVENT_ID.toUpperCase() }, "EVENT_ID_MISMATCH");
    });

    it("refuses a header id that differs from the body, even with a valid signature over that header id", async () => {
      await expectRefused({ secret: randomSecret(), headerEventId: "evt_other_event" }, "EVENT_ID_MISMATCH");
    });

    it("judges a mismatch before the event rules", async () => {
      const body = validEvent((event) => (event.extra = 1));
      await expectRefused({ secret: randomSecret(), body, headerEventId: "evt_other_event" }, "EVENT_ID_MISMATCH");
    });

    it("accepts the longest event id the contract allows and refuses one more character", async () => {
      const secret = randomSecret();
      const length = 129 - String(eventOfType("borrow_request.created", "x").eventId).length;
      await expectAccepted({ secret, body: eventOfType("borrow_request.created", "r".repeat(length)) });
      await expectRefused({ secret, body: eventOfType("borrow_request.created", "r".repeat(length + 1)) }, "INVALID_HEADERS");
    });
  });

  describe("body shape", () => {
    it.each([
      ["a trailing newline", (text: string) => `${text}\n`],
      ["a leading space", (text: string) => ` ${text}`],
      ["a number written with a fraction", (text: string) => text.replace(/"occurredAt":(\d+)/, '"occurredAt":$1.0')],
      ["a number written with an exponent", (text: string) => text.replace(/"occurredAt":(\d+)/, '"occurredAt":$1e0')],
      ["a byte order mark", (text: string) => `﻿${text}`],
      ["a body that is not an object", () => "[]"],
      ["a body that is a string", () => '"x"'],
      ["a body that is null", () => "null"],
      ["text that is not JSON", () => "not json"],
    ])("refuses %s even when it is signed", async (_label, change) => {
      const text = change(canonicalText(validEvent()));
      await expectRefused({ secret: randomSecret(), text }, "INVALID_PAYLOAD");
    });

    it("refuses bytes that are not valid UTF-8 even when they are signed over the decoded text", async () => {
      const secret = randomSecret();
      const text = canonicalText(validEvent());
      await expectRefused({ secret, text, rawBytes: Buffer.concat([Buffer.from(text, "utf8"), Buffer.from([0xff])]) }, "INVALID_PAYLOAD");
    });

    it("refuses a body that comes without binary data", async () => {
      await expectRefused({ secret: randomSecret() }, "INVALID_PAYLOAD", {
        mutate: (item) => {
          delete item.binary;
        },
      });
    });

    it("reads the raw bytes from the item when the binary helper is not offered", async () => {
      await expectAccepted({ secret: randomSecret() }, { binaryHelper: false });
    });

    it("refuses an own __proto__ key in the body, signed and in canonical order", async () => {
      const text = `{"__proto__":1,${canonicalText(validEvent()).slice(1)}`;
      await expectRefused({ secret: randomSecret(), text }, "INVALID_PAYLOAD");
    });

    it("refuses an own constructor key in the body, signed and in canonical order", async () => {
      const text = `{"constructor":1,${canonicalText(validEvent()).slice(1)}`;
      await expectRefused({ secret: randomSecret(), text }, "INVALID_PAYLOAD");
    });

    it("refuses a recipient with contact data and a request with an owner", async () => {
      await expectRefused({ secret: randomSecret(), body: validEvent((event) => ((event.recipient as Json).email = "x")) }, "INVALID_PAYLOAD");
      await expectRefused({ secret: randomSecret(), body: validEvent((event) => ((event.request as Json).ownerId = "u1")) }, "INVALID_PAYLOAD");
    });
  });

  describe("event rules and their boundaries", () => {
    const edit = (change: (event: Json) => void) => validEvent(change);
    const request = (event: Json) => event.request as Json;
    const recipient = (event: Json) => event.recipient as Json;

    it("accepts the boundary values", async () => {
      const secret = randomSecret();
      await expectAccepted({ secret, body: edit((event) => (request(event).toolName = "t".repeat(80))) });
      await expectAccepted({ secret, body: edit((event) => (request(event).toolName = "\u{1F528}".repeat(80))) });
      await expectAccepted({ secret, body: edit((event) => (request(event).category = "c".repeat(64))) });
      await expectAccepted({ secret, body: edit((event) => (request(event).endDate = String(request(event).startDate))) });
      await expectAccepted({ secret, body: edit((event) => (event.occurredAt = 0)) });
    });

    const refused: Array<[string, (event: Json) => void]> = [
      ["a tool name of 81 characters", (event) => (request(event).toolName = "t".repeat(81))],
      ["a tool name of 81 code points", (event) => (request(event).toolName = "\u{1F528}".repeat(81))],
      ["an empty tool name", (event) => (request(event).toolName = "")],
      ["a tool name that is not a string", (event) => (request(event).toolName = 5)],
      ["a category of 65 characters", (event) => (request(event).category = "c".repeat(65))],
      ["an empty category", (event) => (request(event).category = "")],
      [
        "an end date before the start date",
        (event) => {
          request(event).startDate = "2027-01-02";
          request(event).endDate = "2027-01-01";
        },
      ],
      ["a month 13", (event) => (request(event).startDate = "2026-13-01")],
      ["a day 32", (event) => (request(event).endDate = "2026-12-32")],
      ["a month without a leading zero", (event) => (request(event).startDate = "2026-1-01")],
      ["a date with a time", (event) => (request(event).startDate = "2026-12-28T00:00:00Z")],
      ["a negative time of occurrence", (event) => (event.occurredAt = -1)],
      ["a time of occurrence that is a string", (event) => (event.occurredAt = "1")],
      ["a schema version that is a string", (event) => (event.schemaVersion = "1")],
      ["an unknown event type", (event) => (event.eventType = "borrow_request.deleted")],
      ["an event type in upper case", (event) => (event.eventType = "BORROW_REQUEST.CREATED")],
      ["an event type named like an Object property", (event) => (event.eventType = "constructor")],
      ["an event type named toString", (event) => (event.eventType = "toString")],
      ["an event type named __proto__", (event) => (event.eventType = "__proto__")],
      ["a recipient id with a colon", (event) => (recipient(event).userId = "user:1")],
      ["a recipient id with a dot", (event) => (recipient(event).userId = "user.1")],
      ["an empty recipient id", (event) => (recipient(event).userId = "")],
      ["a request id with a dot", (event) => (request(event).id = "k.17")],
      ["a request id with a space", (event) => (request(event).id = "k 17")],
      ["an idempotency key for another request", (event) => (event.idempotencyKey = "borrow_request.created:other")],
      ["an event id that does not follow the key", (event) => (event.eventId = "evt_something_else")],
      ["a missing field", (event) => delete event.occurredAt],
      ["a missing recipient", (event) => delete event.recipient],
      ["a recipient that is an array", (event) => (event.recipient = [])],
      ["a request that is null", (event) => (event.request = null)],
    ];

    it.each(refused)("refuses %s", async (_label, change) => {
      await expectRefused({ secret: randomSecret(), body: edit(change) }, "INVALID_PAYLOAD");
    });

    it("refuses schema version 0 as an unsupported version", async () => {
      await expectRefused({ secret: randomSecret(), body: edit((event) => (event.schemaVersion = 0)) }, "UNSUPPORTED_VERSION");
    });

    it.each(EVENT_TYPES)("refuses %s with the wrong status, and with a forged role", async (eventType) => {
      const secret = randomSecret();
      const wrongStatus = eventOfType(eventType);
      request(wrongStatus).status = "bogus";
      await expectRefused({ secret, body: wrongStatus }, "INVALID_PAYLOAD");
      const forged = eventOfType(eventType);
      recipient(forged).role = "admin";
      await expectRefused({ secret, body: forged }, "INVALID_PAYLOAD");
      const swapped = eventOfType(eventType);
      recipient(swapped).role = recipient(swapped).role === "lender" ? "borrower" : "lender";
      await expectRefused({ secret, body: swapped }, "INVALID_PAYLOAD");
    });
  });

  describe("configuration", () => {
    it("refuses with a short secret and accepts exactly 32 bytes", async () => {
      await expectRefused({ secret: "a".repeat(31) }, "AUTOMATION_NOT_CONFIGURED", { env: defaultEnv("a".repeat(31)) });
      const exact = "a".repeat(32);
      await expectAccepted({ secret: exact }, { env: defaultEnv(exact) });
    });

    it("counts bytes of the secret, not characters", async () => {
      const secret = "é".repeat(16);
      await expectAccepted({ secret }, { env: defaultEnv(secret) });
    });

    it("refuses a secret that is only white space", async () => {
      await expectRefused({ secret: randomSecret() }, "AUTOMATION_NOT_CONFIGURED", { env: defaultEnv(" ".repeat(40)) });
    });

    it("refuses without any secret, and when the environment cannot be read", async () => {
      await expectRefused({ secret: randomSecret() }, "AUTOMATION_NOT_CONFIGURED", { env: {} });
      await expectRefused({ secret: randomSecret() }, "AUTOMATION_NOT_CONFIGURED", { env: "blocked" });
    });

    it("refuses when the crypto module is not allowed", async () => {
      await expectRefused({ secret: randomSecret() }, "AUTOMATION_NOT_CONFIGURED", { allowRequire: [] });
    });

    it("needs no Convex address to verify a request", async () => {
      const secret = randomSecret();
      await expectAccepted({ secret }, { env: { LENDLOOP_WEBHOOK_SECRET: secret } });
    });

    it("judges the configuration before the media type", async () => {
      await expectRefused({ secret: randomSecret(), contentType: "text/plain" }, "AUTOMATION_NOT_CONFIGURED", { env: {} });
    });
  });

  describe("duplicate and resume", () => {
    const KEY = "k:borrow_request.created:k17abc";
    const known = (record: unknown): Json => ({ events: { [KEY]: record } });

    it("answers a new key as accepted with the action process", async () => {
      const json = await expectAccepted({ secret: randomSecret() });
      expect(json).toMatchObject({ outcome: "accepted", action: "process" });
    });

    it("resumes only the write-back while it is pending", async () => {
      const json = await expectAccepted({ secret: randomSecret() }, { staticData: known({ eventId: EVENT_ID, at: NOW_MS, writeback: "pending" }) });
      expect(json).toMatchObject({ outcome: "duplicate", action: "resume" });
    });

    it.each(["done", "final", "weird", undefined])("treats a remembered event with write-back %s as a duplicate with no action", async (writeback) => {
      const json = await expectAccepted({ secret: randomSecret() }, { staticData: known({ eventId: EVENT_ID, at: NOW_MS, writeback }) });
      expect(json).toMatchObject({ outcome: "duplicate", action: "none" });
    });

    it("does not change the remembered events", async () => {
      const staticData = known({ eventId: EVENT_ID, at: NOW_MS, writeback: "pending" });
      const before = plain(staticData);
      await expectAccepted({ secret: randomSecret() }, { staticData });
      expect(plain(staticData)).toEqual(before);
    });

    it("does not mix up another event type or another request", async () => {
      const otherType: Json = { events: { "k:borrow_request.approved:k17abc": { writeback: "done" } } };
      const otherRequest: Json = { events: { "k:borrow_request.created:k17abd": { writeback: "done" } } };
      expect(await expectAccepted({ secret: randomSecret() }, { staticData: otherType })).toMatchObject({ outcome: "accepted", action: "process" });
      expect(await expectAccepted({ secret: randomSecret() }, { staticData: otherRequest })).toMatchObject({ outcome: "accepted", action: "process" });
    });

    it("ignores remembered events that are not an object", async () => {
      expect(await expectAccepted({ secret: randomSecret() }, { staticData: { events: [] } })).toMatchObject({ action: "process" });
      expect(await expectAccepted({ secret: randomSecret() }, { staticData: { events: "x" } })).toMatchObject({ action: "process" });
    });

    it("does not look up inherited names as remembered keys", async () => {
      const json = await expectAccepted({ secret: randomSecret() }, { staticData: { events: Object.create({ [KEY]: { writeback: "done" } }) } });
      expect(json).toMatchObject({ outcome: "accepted", action: "process" });
    });
  });
});
