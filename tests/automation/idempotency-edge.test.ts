// @vitest-environment edge-runtime
import { anyApi } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signAutomationRequest } from "../../convex/lib/signatures";
import {
  NOON,
  NOON_SECONDS,
  PATHS,
  SECRET,
  WINDOW_MS,
  eventWritebackBody,
  failureBody,
  freezeClock,
  makeTest,
  outbox,
  postRawSigned,
  postSigned,
  readJson,
  reminderBody,
  restoreClock,
  seedOutbox,
  seedRequest,
  seedWorld,
  writtenRows,
  type T,
} from "./support";

/*
 * Idempotency and conflict semantics, negative and boundary cases (REQ-033-AC1..AC4,
 * REQ-025-AC3). First use is 200; the same key with the same canonical body replays
 * the stored answer with no new side effect; the same key with another body is 409
 * IDEMPOTENCY_KEY_REUSED; a different command that contradicts recorded state is 409
 * CALLBACK_STATE_CONFLICT. Fixed UTC clock, random signing key.
 */

beforeEach(freezeClock);
afterEach(restoreClock);

const OK_RECORDED = { ok: true, outcome: "recorded" };
const OK_ACCEPTED = { ok: true, outcome: "accepted" };
const REUSED = { ok: false, code: "IDEMPOTENCY_KEY_REUSED" };
const CONFLICT = { ok: false, code: "CALLBACK_STATE_CONFLICT" };
const INVALID = { ok: false, code: "INVALID_PAYLOAD" };
const EMPTY_ROWS = { receipts: [], reminders: [], failures: [], outbox: [] };

async function answer(response: Promise<Response>) {
  const { status, body } = await readJson(await response);
  return { status, body };
}

async function overdueLoan(t: T, endDate = "2026-12-20") {
  const world = await seedWorld(t);
  const requestId = await seedRequest(t, world, { status: "approved", startDate: "2026-12-10", endDate });
  return { world, requestId };
}

describe("the same command in another spelling: key order and whitespace", () => {
  it("objects built with a different key order are the same command: 200 both times, one side effect", async () => {
    const t = makeTest();
    const ordered = failureBody();
    const reversed = Object.fromEntries(Object.entries(ordered).reverse());
    expect(Object.keys(reversed)).not.toEqual(Object.keys(ordered));

    expect(await answer(postSigned(t, PATHS.failures, ordered))).toEqual({ status: 200, body: OK_RECORDED });
    const rows = await writtenRows(t);
    expect(await answer(postSigned(t, PATHS.failures, reversed))).toEqual({ status: 200, body: OK_RECORDED });
    expect(await writtenRows(t)).toEqual(rows);
    expect(rows.failures).toHaveLength(1);
    expect(rows.receipts).toHaveLength(1);
  });

  it("a reverse-sorted key order with every optional field present is the same command too", async () => {
    const t = makeTest();
    const a = failureBody({ workflowId: "wf_01", executionId: "42", correlationId: "c-1" });
    const b = Object.fromEntries(Object.entries(a).sort(([x], [y]) => (x < y ? 1 : -1)));
    await postSigned(t, PATHS.failures, a);
    expect(await answer(postSigned(t, PATHS.failures, b))).toEqual({ status: 200, body: OK_RECORDED });
    expect((await writtenRows(t)).receipts).toHaveLength(1);
  });

  it.each([
    ["pretty printed", (body: Record<string, unknown>) => JSON.stringify(body, null, 2)],
    ["compact but unsorted", (body: Record<string, unknown>) => JSON.stringify(body)],
    ["with a trailing newline", (body: Record<string, unknown>) => `${JSON.stringify(Object.fromEntries(Object.entries(body).sort(([x], [y]) => (x < y ? -1 : 1))))}\n`],
    ["with a space after each colon", (body: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(body).sort(([x], [y]) => (x < y ? -1 : 1)))).replace(/":/g, '": ')],
  ])("the same data sent %s is refused as non-canonical and never reaches the receipts", async (_name, spell) => {
    const t = makeTest();
    await postSigned(t, PATHS.failures, failureBody());
    const rows = await writtenRows(t);
    const refused = await answer(postRawSigned(t, PATHS.failures, spell(failureBody()), { eventId: "evt_example_1" }));
    expect(refused).toEqual({ status: 400, body: INVALID });
    expect(await writtenRows(t)).toEqual(rows);
    // The canonical original still replays.
    expect(await answer(postSigned(t, PATHS.failures, failureBody()))).toEqual({ status: 200, body: OK_RECORDED });
  });

  it("the internal command treats equal hashes as equal commands whatever the payload key order", async () => {
    const t = makeTest();
    const hash = "b".repeat(64);
    const a = failureBody();
    const b = Object.fromEntries(Object.entries(a).reverse());
    const call = (payload: Record<string, unknown>, canonicalPayloadHash: string) =>
      t.mutation(anyApi.automation.applyCommand, { canonicalPayloadHash, command: { operation: "failures", payload } } as never);
    expect(await call(a, hash)).toEqual(OK_RECORDED);
    expect(await call(b, hash)).toEqual(OK_RECORDED);
    expect((await writtenRows(t)).failures).toHaveLength(1);
    expect(await call(b, "c".repeat(64))).toEqual(REUSED);
    expect((await writtenRows(t)).failures).toHaveLength(1);
  });
});

describe("the same key with another body is 409 IDEMPOTENCY_KEY_REUSED", () => {
  it.each([
    ["an added workflow id", { workflowId: "wf_02" }],
    ["an added execution id", { executionId: "7" }],
    ["an added correlation id", { correlationId: "c-9" }],
    ["another error code", { errorCode: "HTTP_503" }],
    ["another class", { failureClass: "unknown" }],
  ])("failures: %s", async (_name, change) => {
    const t = makeTest();
    await postSigned(t, PATHS.failures, failureBody());
    const rows = await writtenRows(t);
    expect(await answer(postSigned(t, PATHS.failures, failureBody(change)))).toEqual({ status: 409, body: REUSED });
    expect(await writtenRows(t)).toEqual(rows);
  });

  it.each([
    ["another provider reference", { providerRef: "msg-0002" }],
    ["another outcome", { outcome: "skipped", providerRef: undefined }],
    ["another date for the same key", { reminderDateUtc: "2026-12-27" }],
  ])("reminders: %s", async (_name, change) => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t);
    await postSigned(t, PATHS.remindersWriteback, reminderBody(requestId));
    const rows = await writtenRows(t);
    expect(await answer(postSigned(t, PATHS.remindersWriteback, reminderBody(requestId, change)))).toEqual({
      status: 409,
      body: REUSED,
    });
    expect(await writtenRows(t)).toEqual(rows);
  });

  it("events: another provider reference under the same key", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "pending");
    await postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1"));
    expect(await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { providerRef: "ref-2" })))).toEqual({
      status: 409,
      body: REUSED,
    });
  });

  it("is reported before a state conflict: the key was used, so the answer is about the key", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "sent");
    const first = eventWritebackBody("evt_known_1", { idempotencyKey: "cmd-a" });
    expect(await answer(postSigned(t, PATHS.eventsWriteback, first))).toEqual({ status: 200, body: OK_ACCEPTED });
    const contradicting = eventWritebackBody("evt_known_1", {
      idempotencyKey: "cmd-a",
      outcome: "failed",
      errorCode: "HTTP_503",
      providerRef: undefined,
    });
    expect(await answer(postSigned(t, PATHS.eventsWriteback, contradicting))).toEqual({ status: 409, body: REUSED });
  });

  it("a malformed second body under a used key is INVALID_PAYLOAD and leaves the receipt alone", async () => {
    const t = makeTest();
    const first = await answer(postSigned(t, PATHS.failures, failureBody()));
    const rows = await writtenRows(t);
    for (const change of [{ errorCode: "lower_case" }, { failureClass: "fatal" }, { extra: 1 }, { schemaVersion: "1" }]) {
      expect(await answer(postSigned(t, PATHS.failures, failureBody(change)))).toEqual({ status: 400, body: INVALID });
    }
    expect(await writtenRows(t)).toEqual(rows);
    expect(await answer(postSigned(t, PATHS.failures, failureBody()))).toEqual(first);
  });

  it("two commands in turn that share a key but differ: exactly one is applied, the other is 409", async () => {
    const t = makeTest();
    const results = await Promise.all([
      answer(postSigned(t, PATHS.failures, failureBody({ errorCode: "FIRST_CODE" }))),
      answer(postSigned(t, PATHS.failures, failureBody({ errorCode: "SECOND_CODE" }))),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(results.find((result) => result.status === 409)?.body).toEqual(REUSED);
    const rows = await writtenRows(t);
    expect(rows.failures).toHaveLength(1);
    expect(rows.receipts).toHaveLength(1);
  });
});

describe("state regression is 409 CALLBACK_STATE_CONFLICT and does not use up the key", () => {
  const failed = { outcome: "failed", errorCode: "HTTP_503", providerRef: undefined };

  it("a state that moved to sent after an accepted command rejects a new contradicting command, and still replays the old one", async () => {
    const t = makeTest();
    const row = await seedOutbox(t, "evt_known_1", "pending");
    const first = await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { idempotencyKey: "cmd-1" })));
    expect(first).toEqual({ status: 200, body: OK_ACCEPTED });
    await t.run(async (ctx) => ctx.db.patch(row, { status: "sent" }));
    const before = await outbox(t);

    const regression = eventWritebackBody("evt_known_1", { ...failed, idempotencyKey: "cmd-2" });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await answer(postSigned(t, PATHS.eventsWriteback, regression))).toEqual({ status: 409, body: CONFLICT });
    }
    expect(await outbox(t)).toEqual(before);
    expect((await writtenRows(t)).receipts).toHaveLength(1);

    expect(await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { idempotencyKey: "cmd-1" })))).toEqual(first);
    expect(
      await answer(postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { idempotencyKey: "cmd-3" }))),
    ).toEqual({ status: 200, body: OK_ACCEPTED });
  });

  it("a refused command leaves its key free for a command that agrees with the state", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "sent");
    const refused = eventWritebackBody("evt_known_1", { ...failed, idempotencyKey: "cmd-x" });
    expect(await answer(postSigned(t, PATHS.eventsWriteback, refused))).toEqual({ status: 409, body: CONFLICT });
    expect((await writtenRows(t)).receipts).toEqual([]);
    const agreeing = eventWritebackBody("evt_known_1", { outcome: "sent", idempotencyKey: "cmd-x" });
    expect(await answer(postSigned(t, PATHS.eventsWriteback, agreeing))).toEqual({ status: 200, body: OK_ACCEPTED });
    expect((await writtenRows(t)).receipts).toHaveLength(1);
  });

  it("the two 409 answers carry different codes", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "exhausted");
    const conflict = await answer(
      postSigned(t, PATHS.eventsWriteback, eventWritebackBody("evt_known_1", { outcome: "sent", idempotencyKey: "cmd-q" })),
    );
    const accepted = await answer(
      postSigned(
        t,
        PATHS.eventsWriteback,
        eventWritebackBody("evt_known_1", { outcome: "exhausted", errorCode: "HTTP_503", providerRef: undefined, idempotencyKey: "cmd-r" }),
      ),
    );
    expect(accepted.status).toBe(200);
    const reused = await answer(
      postSigned(
        t,
        PATHS.eventsWriteback,
        eventWritebackBody("evt_known_1", { outcome: "exhausted", errorCode: "HTTP_500", providerRef: undefined, idempotencyKey: "cmd-r" }),
      ),
    );
    expect(conflict).toEqual({ status: 409, body: CONFLICT });
    expect(reused).toEqual({ status: 409, body: REUSED });
  });

  it("a second reminder for one loan and day is a conflict whatever the first outcome was", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t);
    const first = reminderBody(requestId, { outcome: "failed", errorCode: "PROVIDER_TIMEOUT", providerRef: undefined });
    expect(await answer(postSigned(t, PATHS.remindersWriteback, first))).toEqual({ status: 200, body: OK_RECORDED });
    for (const outcome of [{ outcome: "sent" }, { outcome: "skipped", providerRef: undefined }]) {
      const second = reminderBody(requestId, { ...outcome, idempotencyKey: `reminder:retry:${outcome.outcome}`, eventId: `rem_${requestId}_${outcome.outcome}` });
      expect(await answer(postSigned(t, PATHS.remindersWriteback, second))).toEqual({ status: 409, body: CONFLICT });
    }
    expect((await writtenRows(t)).reminders).toHaveLength(1);
  });
});

describe("reminders are bound to the server's UTC day", () => {
  const request = (t: T, requestId: string, date: string, clockMs: number, extra: Record<string, unknown> = {}) =>
    answer(
      postSigned(
        t,
        PATHS.remindersWriteback,
        reminderBody(requestId, {
          reminderDateUtc: date,
          idempotencyKey: `reminder:${requestId}:${date}`,
          // The event id has its own, stricter alphabet; the date under test may not fit it.
          eventId: `rem_${requestId}_${date.replace(/[^0-9A-Za-z]/g, "_")}`,
          ...extra,
        }),
        { timestampSeconds: Math.floor(clockMs / 1000) },
      ),
    );

  it("a loan that ends today is not overdue until the first millisecond of the next UTC day", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t, "2026-12-28");

    const lastMs = Date.parse("2026-12-28T23:59:59.999Z");
    vi.setSystemTime(lastMs);
    expect(await request(t, requestId, "2026-12-29", lastMs)).toEqual({ status: 400, body: INVALID });
    expect(await request(t, requestId, "2026-12-28", lastMs)).toEqual({ status: 409, body: CONFLICT });
    expect((await writtenRows(t)).reminders).toEqual([]);

    const firstMs = Date.parse("2026-12-29T00:00:00.000Z");
    vi.setSystemTime(firstMs);
    expect(await request(t, requestId, "2026-12-28", firstMs)).toEqual({ status: 409, body: CONFLICT });
    expect(await request(t, requestId, "2026-12-29", firstMs)).toEqual({ status: 200, body: OK_RECORDED });
    expect((await writtenRows(t)).reminders).toHaveLength(1);
  });

  it("a loan that ended yesterday is overdue today and was not overdue the day before", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t, "2026-12-27");
    expect(await request(t, requestId, "2026-12-27", NOON)).toEqual({ status: 409, body: CONFLICT });
    expect(await request(t, requestId, "2026-12-28", NOON)).toEqual({ status: 200, body: OK_RECORDED });
  });

  it("a date that is not a real calendar date is refused", async () => {
    const t = makeTest();
    const { requestId } = await overdueLoan(t);
    for (const date of ["2026-02-30", "2026-13-01", "2026-12-28T00:00:00Z", "28-12-2026", "2026-1-1"]) {
      expect(await request(t, requestId, date, NOON), date).toEqual({ status: 400, body: INVALID });
    }
    expect((await writtenRows(t)).receipts).toEqual([]);
  });
});

describe("the event id and the idempotency key are validated separately", () => {
  const longestKey = "k".repeat(200);

  it.each([
    ["200 characters", longestKey],
    ["colons, dots and slashes", "fail:evt.1/2=3"],
    ["a single character", "k"],
    ["the first and last printable characters", "!~"],
  ])("accepts a key of %s", async (_name, idempotencyKey) => {
    const t = makeTest();
    expect(await answer(postSigned(t, PATHS.failures, failureBody({ idempotencyKey })))).toEqual({ status: 200, body: OK_RECORDED });
  });

  it.each([
    ["201 characters", "k".repeat(201)],
    ["empty", ""],
    ["a space", "a b"],
    ["a tab", "a\tb"],
    ["a DEL character", "a\u007fb"],
    ["a non-ASCII letter", "é"],
    ["an emoji", "\u{1F600}"],
    ["a null character", "a\u0000b"],
    ["a number", 7],
    ["null", null],
  ])("refuses a key that is %s", async (_name, idempotencyKey) => {
    const t = makeTest();
    expect(await answer(postSigned(t, PATHS.failures, failureBody({ idempotencyKey })))).toEqual({ status: 400, body: INVALID });
    expect(await writtenRows(t)).toEqual(EMPTY_ROWS);
  });

  it("a colon is fine in a key and not in an event id", async () => {
    const t = makeTest();
    expect((await postSigned(t, PATHS.failures, failureBody({ idempotencyKey: "a:b" }))).status).toBe(200);
    const colonBody = failureBody({ eventId: "a:b", idempotencyKey: "other-key" });
    // The signing helper itself refuses a colon in an event id.
    const refusedToSign = await signAutomationRequest({
      secret: SECRET,
      timestampSeconds: NOON_SECONDS,
      eventId: "a:b",
      method: "POST",
      path: PATHS.failures,
      body: colonBody,
    });
    expect(refusedToSign.ok).toBe(false);
    if (!refusedToSign.ok) expect(refusedToSign.code).toBe("INVALID_HEADERS");
    // The endpoint refuses it too, even with a correctly formed signature over a canonical body.
    const sorted = JSON.stringify(colonBody, Object.keys(colonBody).sort());
    const answerForId = await answer(postRawSigned(t, PATHS.failures, sorted, { eventId: "a:b" }));
    expect(answerForId).toEqual({ status: 400, body: { ok: false, code: "INVALID_HEADERS" } });
    expect((await writtenRows(t)).failures).toHaveLength(1);
  });

  it("an event id of 128 characters is accepted and its key is still checked on its own", async () => {
    const t = makeTest();
    const eventId = "e".repeat(128);
    expect((await postSigned(t, PATHS.failures, failureBody({ eventId, idempotencyKey: "short" }))).status).toBe(200);
    expect(
      await answer(postSigned(t, PATHS.failures, failureBody({ eventId, idempotencyKey: "k".repeat(201) }))),
    ).toEqual({ status: 400, body: INVALID });
  });

  it.each([PATHS.remindersWriteback, PATHS.eventsWriteback, PATHS.failures])(
    "%s needs both an event id and an idempotency key in the body",
    async (path) => {
      const t = makeTest();
      await seedOutbox(t, "evt_known_1", "pending");
      const full =
        path === PATHS.remindersWriteback
          ? reminderBody("req1")
          : path === PATHS.eventsWriteback
            ? eventWritebackBody("evt_known_1")
            : failureBody();
      const without = (key: string) => Object.fromEntries(Object.entries(full).filter(([name]) => name !== key));
      expect(await answer(postSigned(t, path, without("idempotencyKey")))).toEqual({ status: 400, body: INVALID });
      const withoutEvent = without("eventId");
      expect(await answer(postRawSigned(t, path, JSON.stringify(withoutEvent, Object.keys(withoutEvent).sort()), { eventId: String(full.eventId) }))).toEqual({
        status: 400,
        body: INVALID,
      });
    },
  );

  it("one event with two keys makes two commands; one key on two events is one command", async () => {
    const t = makeTest();
    await seedOutbox(t, "evt_known_1", "pending");
    await seedOutbox(t, "evt_known_2", "pending");
    const one = eventWritebackBody("evt_known_1", { idempotencyKey: "cmd-1" });
    const two = eventWritebackBody("evt_known_1", { idempotencyKey: "cmd-2" });
    expect((await answer(postSigned(t, PATHS.eventsWriteback, one))).status).toBe(200);
    expect((await answer(postSigned(t, PATHS.eventsWriteback, two))).status).toBe(200);
    expect((await writtenRows(t)).receipts).toHaveLength(2);

    const sameKeyOtherEvent = eventWritebackBody("evt_known_2", { idempotencyKey: "cmd-1" });
    expect(await answer(postSigned(t, PATHS.eventsWriteback, sameKeyOtherEvent))).toEqual({ status: 409, body: REUSED });
    expect((await writtenRows(t)).receipts).toHaveLength(2);
  });
});

describe("a timeout and then a retry", () => {
  async function send(t: T, path: string, signed: { headers: Record<string, string>; body: string }) {
    return answer(t.fetch(path, { method: "POST", headers: signed.headers, body: signed.body }));
  }

  async function sign(body: Record<string, unknown>, timestampSeconds: number) {
    const signed = await signAutomationRequest({
      secret: SECRET,
      timestampSeconds,
      eventId: String(body.eventId),
      method: "POST",
      path: PATHS.failures,
      body,
    });
    if (!signed.ok) throw new Error(`test request could not be signed: ${signed.code}`);
    return signed.value;
  }

  it("the very same bytes delivered twice inside the window are applied once", async () => {
    const t = makeTest();
    const signed = await sign(failureBody(), NOON_SECONDS);
    expect(await send(t, PATHS.failures, signed)).toEqual({ status: 200, body: OK_RECORDED });
    expect(await send(t, PATHS.failures, signed)).toEqual({ status: 200, body: OK_RECORDED });
    const rows = await writtenRows(t);
    expect(rows.failures).toHaveLength(1);
    expect(rows.receipts).toHaveLength(1);
  });

  it("a retry after the window must be signed again, and then it replays the first answer", async () => {
    const t = makeTest();
    const original = await sign(failureBody(), NOON_SECONDS);
    expect(await send(t, PATHS.failures, original)).toEqual({ status: 200, body: OK_RECORDED });
    const [receipt] = (await writtenRows(t)).receipts;

    // The client never saw the answer. Five minutes and a second later it retries.
    vi.setSystemTime(NOON + 301_000);
    expect(await send(t, PATHS.failures, original)).toEqual({ status: 401, body: { ok: false, code: "STALE_TIMESTAMP" } });

    const retry = await sign(failureBody(), NOON_SECONDS + 301);
    expect(await send(t, PATHS.failures, retry)).toEqual({ status: 200, body: OK_RECORDED });

    const rows = await writtenRows(t);
    expect(rows.failures).toHaveLength(1);
    expect(rows.receipts).toEqual([receipt]);
    expect(rows.receipts[0].createdAt).toBeLessThan(NOON + WINDOW_MS);
  });

  it("a retry with a changed body under the same key is refused, not merged", async () => {
    const t = makeTest();
    await send(t, PATHS.failures, await sign(failureBody(), NOON_SECONDS));
    const changed = await sign(failureBody({ failureClass: "permanent" }), NOON_SECONDS + 10);
    expect(await send(t, PATHS.failures, changed)).toEqual({ status: 409, body: REUSED });
    expect((await writtenRows(t)).failures).toHaveLength(1);
  });

  it("a command that never reached the server is applied once when it is finally delivered", async () => {
    const t = makeTest();
    expect(await writtenRows(t)).toEqual(EMPTY_ROWS);
    vi.setSystemTime(NOON + 200_000);
    const late = await sign(failureBody(), NOON_SECONDS + 200);
    expect(await send(t, PATHS.failures, late)).toEqual({ status: 200, body: OK_RECORDED });
    expect(await send(t, PATHS.failures, await sign(failureBody(), NOON_SECONDS + 200))).toEqual({ status: 200, body: OK_RECORDED });
    expect((await writtenRows(t)).failures).toHaveLength(1);
  });
});
