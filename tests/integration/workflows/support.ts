import * as nodeCrypto from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as vm from "node:vm";

import { canonicalizeJson } from "../../../convex/domain/canonicalJson";
import { verifyAutomationRequest } from "../../../convex/lib/signatures";
import vectors from "../contracts/golden-vectors.json";

/*
 * Shared helpers for the workflow export tests. The exports are parsed from the
 * repository, the source of each Code node is run in Node with a mocked n8n
 * context (inputs, environment, static data, HTTP helper, clock and timers), and
 * what a node sends is checked with the contract's own verifier. No network and
 * no stored key: every test draws a fresh random secret.
 */

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const WORKFLOW_DIR = join(ROOT, "n8n", "workflows");

export const NOTIFY_FILE = "request-notification.json";
export const OVERDUE_FILE = "daily-overdue.json";
export const ERRORS_FILE = "error-handler.json";

// The instant of the golden message vectors (2026-12-28T00:00:00Z).
export const NOW_S = 1798459200;
export const NOW_MS = NOW_S * 1000;
export const CONVEX_URL = "https://lendloop-test.example";
export const WEBHOOK_PATH = "/webhook/lendloop/v1/events";
export const API = {
  overdueQuery: "/api/automation/v1/overdue/query",
  remindersWriteback: "/api/automation/v1/reminders/writeback",
  eventsWriteback: "/api/automation/v1/events/writeback",
  failures: "/api/automation/v1/failures",
} as const;

export type Json = Record<string, unknown>;
export type Item = { json: Json; binary?: Record<string, { data: string; mimeType?: string }> };

export type N8nNode = {
  id: string;
  name: string;
  type: string;
  typeVersion: number;
  position: number[];
  parameters: Json;
  webhookId?: string;
  credentials?: Json;
};
export type Workflow = {
  id: string;
  name: string;
  active?: boolean;
  nodes: N8nNode[];
  connections: Record<string, { main: Array<Array<{ node: string; type: string; index: number }>> }>;
  settings: Json;
  pinData?: Json;
  staticData?: unknown;
};

export function randomSecret(): string {
  return nodeCrypto.randomBytes(32).toString("hex");
}

export function loadWorkflow(file: string): Workflow {
  return JSON.parse(readFileSync(join(WORKFLOW_DIR, file), "utf8")) as Workflow;
}

export function nodeByName(workflow: Workflow, name: string): N8nNode {
  const node = workflow.nodes.find((candidate) => candidate.name === name);
  if (!node) throw new Error(`no node named ${name} in ${workflow.name}`);
  return node;
}

export function codeOf(workflow: Workflow, name: string): string {
  const code = nodeByName(workflow, name).parameters.jsCode;
  if (typeof code !== "string") throw new Error(`node ${name} has no jsCode`);
  return code;
}

export const SHARED_BEGIN = "// LENDLOOP-SHARED v1 begin";
export const SHARED_END = "// LENDLOOP-SHARED v1 end";

export function extractShared(code: string): string {
  const start = code.indexOf(SHARED_BEGIN);
  const end = code.indexOf(SHARED_END);
  if (start < 0 || end < start) throw new Error("the shared helper block is missing");
  return code.slice(start, end + SHARED_END.length);
}

/** A require that only knows the modules n8n is told to allow (NODE_FUNCTION_ALLOW_BUILTIN). */
export function restrictedRequire(allowed: string[] = ["crypto"]): (name: string) => unknown {
  return (name: string) => {
    if (name === "crypto" && allowed.includes("crypto")) return nodeCrypto;
    throw new Error(`Cannot find module '${name}'`);
  };
}

export type Shared = {
  canonical(value: unknown): string | null;
  parseCanonical(text: string): { ok: boolean; value?: unknown };
  hmacRaw(secret: string, message: string): string;
  hmacHex(secret: string, timestamp: string, eventId: string, method: string, path: string, text: string): string;
  classify(status: number): "ok" | "retry" | "final";
  isSafeId(value: unknown): boolean;
  readSecret(): string | null;
  baseUrl(): string | null;
};

/** Runs only the shared helper block and returns its functions. */
export function loadShared(code: string, env: Record<string, string> = {}): Shared {
  const block = extractShared(code);
  const factory = new Function(
    "require",
    "Buffer",
    "$env",
    "Date",
    "setTimeout",
    `${block}\nreturn { canonical, parseCanonical, hmacRaw, hmacHex, classify, isSafeId, readSecret, baseUrl };`,
  ) as (...args: unknown[]) => Shared;
  return factory(restrictedRequire(), Buffer, env, Date, setTimeout);
}

/* ---------- running a Code node ---------- */

export type HttpCall = { method: string; url: string; headers: Record<string, string>; body: string; options: Json };
export type HttpReply = { statusCode: number; body?: unknown } | Error;
export type Clock = { now: number };

export type RunOptions = {
  items?: Item[];
  // Environment variables the node can read through $env, or "blocked" (access denied).
  env?: Record<string, string> | "blocked";
  staticData?: Json;
  http?: (call: HttpCall, index: number) => HttpReply;
  clock?: Clock;
  executionId?: string;
  allowRequire?: string[];
  // false: the helper that reads binary data is not offered.
  binaryHelper?: boolean;
  // true: run the node the way the n8n task runner does (see TASK_RUNNER_OVERRIDES).
  taskRunner?: boolean;
};

export type RunResult = {
  output: Item[] | null;
  error: Error | null;
  calls: HttpCall[];
  sleeps: number[];
  staticData: Json;
  clock: Clock;
};

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...args: unknown[]) => Promise<unknown>;

const PARAMETERS = ["$input", "$env", "$getWorkflowStaticData", "$execution", "require", "Buffer", "setTimeout", "Date"];

/*
 * What the n8n JavaScript task runner runs before the code of every Code node.
 * These statements are copied from what the runner does in n8n 2.50.20: they turn
 * the prototype and property-definition functions into stubs. A node that relies
 * on any of them works in plain Node and breaks inside n8n.
 */
export const TASK_RUNNER_OVERRIDES = [
  "Object.getPrototypeOf = () => ({});",
  "Reflect.getPrototypeOf = () => ({});",
  "Object.setPrototypeOf = () => false;",
  "Reflect.setPrototypeOf = () => false;",
  "Object.defineProperty = () => ({});",
  "Object.defineProperties = () => ({});",
].join("\n");

type NodeFunction = (...args: unknown[]) => Promise<unknown>;

/**
 * Compiles a Code node. With `taskRunner` the function lives in its own vm context
 * (its own Object and Reflect), so the overrides apply to the node and never to
 * the test process, and they are the first statements of the function body.
 */
export function compileNode(code: string, taskRunner = false): NodeFunction {
  if (!taskRunner) return new AsyncFunction(...PARAMETERS, code);
  const context = vm.createContext({});
  const source = `(async function (${PARAMETERS.join(", ")}) {\n${TASK_RUNNER_OVERRIDES}\n${code}\n})`;
  return vm.runInContext(source, context) as NodeFunction;
}

export function defaultEnv(secret: string): Record<string, string> {
  return { LENDLOOP_WEBHOOK_SECRET: secret, LENDLOOP_CONVEX_SITE_URL: CONVEX_URL };
}

export async function runCode(code: string, options: RunOptions = {}): Promise<RunResult> {
  const items = options.items ?? [{ json: {} }];
  const clock = options.clock ?? { now: NOW_MS };
  const calls: HttpCall[] = [];
  const sleeps: number[] = [];
  const staticData = options.staticData ?? {};
  const env: unknown =
    options.env === "blocked"
      ? new Proxy(
          {},
          {
            get() {
              throw new Error("access to env vars denied");
            },
          },
        )
      : { ...(options.env ?? {}) };

  const helpers: Json = {
    httpRequest: async (request: Json) => {
      const call: HttpCall = {
        method: String(request.method),
        url: String(request.url),
        headers: request.headers as Record<string, string>,
        body: String(request.body),
        options: request,
      };
      calls.push(call);
      const reply: HttpReply = options.http ? options.http(call, calls.length - 1) : { statusCode: 200, body: { ok: true } };
      if (reply instanceof Error) throw reply;
      return { statusCode: reply.statusCode, body: reply.body, headers: {}, statusMessage: "" };
    },
  };
  if (options.binaryHelper !== false) {
    helpers.getBinaryDataBuffer = async (index: number, property: string) => {
      const entry = items[index]?.binary?.[property];
      if (!entry) throw new Error("no binary data");
      return Buffer.from(entry.data, "base64");
    };
  }

  const fakeSetTimeout = (callback: () => void, ms: number) => {
    sleeps.push(ms);
    clock.now += ms;
    callback();
    return 0;
  };

  const input = { first: () => items[0], all: () => items };
  const fn = compileNode(code, options.taskRunner === true);
  try {
    const output = (await fn.call(
      { helpers },
      input,
      env,
      () => staticData,
      { id: options.executionId ?? "42" },
      restrictedRequire(options.allowRequire),
      Buffer,
      fakeSetTimeout,
      { now: () => clock.now },
    )) as Item[];
    return { output, error: null, calls, sleeps, staticData, clock };
  } catch (error) {
    return { output: null, error: error as Error, calls, sleeps, staticData, clock };
  }
}

export function firstJson(result: RunResult): Json {
  if (result.error) throw result.error;
  const first = result.output?.[0];
  if (!first) throw new Error("the node returned no item");
  return first.json;
}

/* ---------- building signed requests (independent of the workflow code) ---------- */

export function canonicalText(value: unknown): string {
  const result = canonicalizeJson(value);
  if (!result.ok) throw new Error("not canonical");
  return result.value;
}

export function signText(
  secret: string,
  timestamp: string | number,
  eventId: string,
  path: string,
  text: string,
  method = "POST",
): string {
  const message = ["v1", String(timestamp), eventId, method, path, text].join("\n");
  return `v1=${nodeCrypto.createHmac("sha256", secret).update(message, "utf8").digest("hex")}`;
}

export function validEvent(mutate?: (event: Json) => void): Json {
  const vector = vectors.messages.find((message) => message.name === "outbound notification event");
  if (!vector) throw new Error("the golden vector for the outbound event is missing");
  const event = structuredClone(vector.body) as unknown as Json;
  mutate?.(event);
  return event;
}

const EVENT_RULES: Record<string, { status: string; role: string }> = {
  "borrow_request.created": { status: "pending", role: "lender" },
  "borrow_request.approved": { status: "approved", role: "borrower" },
  "borrow_request.declined": { status: "declined", role: "borrower" },
  "borrow_request.returned": { status: "returned", role: "lender" },
};

export const EVENT_TYPES = Object.keys(EVENT_RULES);

/** A valid event of the given type, with the keys derived the way Convex derives them. */
export function eventOfType(eventType: string, requestId = "k17abc"): Json {
  const rule = EVENT_RULES[eventType];
  if (!rule) throw new Error("unknown event type");
  return validEvent((event) => {
    const key = `${eventType}:${requestId}`;
    event.eventType = eventType;
    event.idempotencyKey = key;
    event.eventId = `evt_${key.replace(/[.:]/g, "_")}`;
    (event.request as Json).id = requestId;
    (event.request as Json).status = rule.status;
    (event.recipient as Json).role = rule.role;
  });
}

export type WebhookInput = {
  // The key that signs the request.
  secret: string;
  body?: unknown;
  // The text that is delivered (default: the canonical text of body).
  text?: string;
  // The text that is signed (default: the delivered text).
  signedText?: string;
  // null leaves the header out.
  timestamp?: number | string | null;
  headerEventId?: string | null;
  signedEventId?: string;
  signature?: string | null;
  signedPath?: string;
  contentType?: string | null;
  // Raw bytes to deliver instead of the text.
  rawBytes?: Buffer;
};

export function webhookItem(input: WebhookInput): Item {
  const body = input.body ?? validEvent();
  const text = input.text ?? canonicalText(body);
  const bodyEventId = typeof body === "object" && body !== null ? (body as Json).eventId : undefined;
  const headerEventId =
    input.headerEventId === undefined ? (typeof bodyEventId === "string" ? bodyEventId : "evt_unknown") : input.headerEventId;
  const timestamp = input.timestamp === undefined ? String(NOW_S) : input.timestamp;
  const signedEventId = input.signedEventId ?? headerEventId ?? "evt_unknown";
  const signature =
    input.signature === undefined
      ? signText(
          input.secret,
          timestamp === null ? "" : timestamp,
          signedEventId,
          input.signedPath ?? WEBHOOK_PATH,
          input.signedText ?? text,
        )
      : input.signature;

  const headers: Record<string, string> = { host: "n8n.test" };
  if (input.contentType !== null) headers["content-type"] = input.contentType ?? "application/json";
  if (timestamp !== null) headers["x-lendloop-timestamp"] = String(timestamp);
  if (headerEventId !== null) headers["x-lendloop-event-id"] = headerEventId;
  if (signature !== null) headers["x-lendloop-signature"] = signature;

  let parsed: unknown = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = {};
  }
  const bytes = input.rawBytes ?? Buffer.from(text, "utf8");
  return {
    json: { headers, params: {}, query: {}, body: parsed },
    binary: { data: { data: bytes.toString("base64"), mimeType: "application/json" } },
  };
}

/** What the notification workflow's first node hands on after a successful check. */
export function acceptedJob(overrides: { action?: string; event?: Json } = {}): Item {
  return {
    json: {
      accepted: true,
      status: 200,
      outcome: "accepted",
      action: overrides.action ?? "process",
      event: overrides.event ?? {
        eventId: "evt_borrow_request_created_k17abc",
        eventType: "borrow_request.created",
        recipientRole: "lender",
        idempotencyKey: "borrow_request.created:k17abc",
      },
    },
  };
}

/** Verifies a request a node sent with the contract's own verifier. */
export async function verifyCall(call: HttpCall, secret: string, path: string, nowMs: number = NOW_MS) {
  return verifyAutomationRequest({
    secret,
    method: "POST",
    path,
    headers: new Headers(call.headers),
    rawBody: call.body,
    nowMs,
  });
}

export function parsedBody(call: HttpCall): Json {
  return JSON.parse(call.body) as Json;
}
