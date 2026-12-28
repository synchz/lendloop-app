#!/usr/bin/env node
/*
 * Checks the three n8n exports in n8n/workflows against the automation contract,
 * and (with --live) runs the negative and positive scenarios against a local n8n.
 *
 *   node scripts/validate-workflows.mjs [--dir <directory>]
 *   node scripts/validate-workflows.mjs --live
 *
 * Static check (npm run validate:workflows). It exits with 1 and lists every
 * problem if an export is missing or is not valid JSON, holds a secret-looking
 * value, a populated Authorization header, a signature value or a non-local URL
 * with credentials, if the webhook path differs from the contract, if the
 * schedule is not 09:00 UTC, if the error workflow links are missing or can
 * loop, if the notification workflow's delivery node throws or is not followed by
 * the node that ends a failed run (n8n 2.50.20 drops the static data changes of a
 * Code node that throws), or if a Code node does not compile, or if an export holds
 * a meta block or an instance id, or if Code node source holds a long high-entropy
 * string literal, or if the signing secret is read in any way other than through
 * readEnv ($env or process.env outside readEnv, or its name anywhere else). Problems
 * name the file and the place in it, never the offending value.
 *
 * Live check (npm run test:integration:live). It needs a running local n8n with
 * the three workflows imported and active, and the same LENDLOOP_WEBHOOK_SECRET
 * and LENDLOOP_CONVEX_SITE_URL set for n8n and for this command. When a
 * prerequisite is missing it says so and exits with 1. It never skips.
 */
import { Buffer } from "node:buffer";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NOTIFY_FILE = "request-notification.json";
const OVERDUE_FILE = "daily-overdue.json";
const ERRORS_FILE = "error-handler.json";
const FILES = [NOTIFY_FILE, OVERDUE_FILE, ERRORS_FILE];

const WEBHOOK_PATH = "lendloop/v1/events";
const DELIVERY_NODE = "Mock delivery and write-back";
const CLOSING_NODE = "Fail if not written back";
const SCHEDULE_CRON = "0 9 * * *";

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* ---------- static check ---------- */

const SECRET_RULES = [
  [/\bv1=[0-9a-f]{64}\b/i, "holds a signature value"],
  [/[0-9a-fA-F]{40,}/, "looks like a secret (long hexadecimal string)"],
  [/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/, "looks like a secret (bearer token)"],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, "looks like a secret (web token)"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "looks like a secret (private key)"],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/, "looks like a secret (service key)"],
  [/\bAKIA[0-9A-Z]{16}\b/, "looks like a secret (service key)"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/, "looks like a secret (service token)"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "looks like a secret (service token)"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, "contains an email address"],
];

const URL_WITH_CREDENTIALS = /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@([^/\s:?#]+)/gi;
const SENSITIVE_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key"]);
const SENSITIVE_KEYS = /^(password|passwd|secret|token|apikey|api_key|accesstoken|clientsecret)$/i;

function isLocalHost(host) {
  const value = host.toLowerCase();
  return value === "localhost" || value === "[::1]" || /^127(\.[0-9]{1,3}){3}$/.test(value);
}

function scanString(file, where, text, problems) {
  for (const [pattern, message] of SECRET_RULES) {
    if (pattern.test(text)) problems.push(`${file}: ${where} ${message}`);
  }
  for (const match of text.matchAll(URL_WITH_CREDENTIALS)) {
    if (!isLocalHost(match[1])) problems.push(`${file}: ${where} holds a URL with credentials for a non-local host`);
  }
}

function walk(file, value, where, problems) {
  if (typeof value === "string") {
    scanString(file, where, value, problems);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => walk(file, entry, `${where}[${index}]`, problems));
    return;
  }
  if (!isObject(value)) return;

  // A header or parameter entry: { name, value }.
  if (typeof value.name === "string" && typeof value.value === "string" && value.value !== "") {
    const name = value.name.toLowerCase();
    if (SENSITIVE_HEADERS.has(name)) problems.push(`${file}: ${where} holds a populated ${value.name} header`);
    if (name === "x-lendloop-signature" && !value.value.startsWith("=")) {
      problems.push(`${file}: ${where} holds a signature value in a header entry`);
    }
  }
  for (const [key, entry] of Object.entries(value)) {
    const here = `${where}.${key}`;
    if (key.toLowerCase() === "instanceid") problems.push(`${file}: ${here} holds an instance id, which identifies the n8n installation`);
    if (typeof entry === "string" && entry !== "") {
      if (SENSITIVE_HEADERS.has(key.toLowerCase())) problems.push(`${file}: ${here} holds a populated ${key} header`);
      else if (SENSITIVE_KEYS.test(key) && !entry.startsWith("=")) problems.push(`${file}: ${here} holds a populated ${key} value`);
    }
    walk(file, entry, here, problems);
  }
}

function checkShape(file, workflow, problems) {
  if (!isObject(workflow)) {
    problems.push(`${file} is not a workflow (expected a JSON object with nodes and connections)`);
    return false;
  }
  let usable = true;
  if (typeof workflow.id !== "string" || workflow.id === "") {
    problems.push(`${file}: the workflow needs a fixed, non-empty string id`);
    usable = false;
  }
  if (typeof workflow.name !== "string" || workflow.name === "") problems.push(`${file}: the workflow needs a name`);
  if (!Array.isArray(workflow.nodes) || workflow.nodes.length === 0) {
    problems.push(`${file} is not a workflow (no nodes)`);
    return false;
  }
  if (!isObject(workflow.connections)) {
    problems.push(`${file} is not a workflow (no connections object)`);
    return false;
  }
  if (!isObject(workflow.settings)) {
    problems.push(`${file}: the workflow needs a settings object`);
    usable = false;
  }
  return usable;
}

function checkNodes(file, workflow, problems) {
  const names = new Set();
  workflow.nodes.forEach((node, index) => {
    const where = `nodes[${index}]`;
    if (!isObject(node) || typeof node.name !== "string" || typeof node.type !== "string" || !isObject(node.parameters)) {
      problems.push(`${file}: ${where} is not a node (name, type and parameters are required)`);
      return;
    }
    if (names.has(node.name)) problems.push(`${file}: two nodes are named "${node.name}"`);
    names.add(node.name);

    if (node.credentials !== undefined) {
      const references = isObject(node.credentials) ? Object.values(node.credentials) : [null];
      for (const reference of references) {
        const keys = isObject(reference) ? Object.keys(reference) : [];
        if (!isObject(reference) || keys.some((key) => key !== "id" && key !== "name")) {
          problems.push(`${file}: node "${node.name}" holds credentials values; only references (id, name) may be exported`);
        }
      }
    }

    // Outside the source of a Code node (parameters, expressions, notes) nothing may name the signing secret.
    const visible = { ...node, parameters: { ...node.parameters } };
    if (node.type === "n8n-nodes-base.code") delete visible.parameters.jsCode;
    if (JSON.stringify(visible).includes(SECRET_ENV)) {
      problems.push(`${file}: node "${node.name}" names the signing secret outside a Code node's readEnv call`);
    }

    if (node.type === "n8n-nodes-base.code") {
      const code = node.parameters.jsCode;
      if (typeof code !== "string") {
        problems.push(`${file}: Code node "${node.name}" has no source`);
        return;
      }
      try {
        // Compiles only. The source is never run here.
        new AsyncFunction(code);
      } catch {
        problems.push(`${file}: Code node "${node.name}" does not compile`);
      }
      if (/\bconsole\./.test(code)) problems.push(`${file}: Code node "${node.name}" logs (console), which could write data to the logs`);
      if (/\beval\s*\(/.test(code)) problems.push(`${file}: Code node "${node.name}" evaluates text`);
      if (hasHighEntropyLiteral(code)) {
        problems.push(`${file}: Code node "${node.name}" holds a long high-entropy string literal, which could be a secret`);
      }
      checkSecretAccess(file, node.name, code, problems);
    }
  });

  for (const [source, outputs] of Object.entries(workflow.connections)) {
    if (!names.has(source)) problems.push(`${file}: a connection starts at "${source}", which is not a node`);
    const branches = isObject(outputs) && Array.isArray(outputs.main) ? outputs.main : [];
    for (const branch of branches) {
      for (const target of Array.isArray(branch) ? branch : []) {
        if (!isObject(target) || !names.has(target.node)) {
          problems.push(`${file}: a connection from "${source}" points at a node that is missing`);
        }
      }
    }
  }
}

/*
 * Code node source rules.
 *
 * High entropy literal: a string literal of 32 or more characters that is made only of key characters, has a letter and
 * a digit, does not start with "/" (an API path) and has at least 4.2 bits of entropy per character.
 *
 * Secret access: the signing secret is read only through readEnv('<name>'). Outside the body of the function readEnv,
 * $env and process.env are refused, and so is every mention of the secret's name that is not a readEnv call.
 */
// The name of the environment variable (a name, never a value), written in parts.
const SECRET_ENV = ["LENDLOOP", "WEBHOOK", "SECRET"].join("_");
const STRING_LITERAL = /'((?:[^'\\\r\n]|\\.)*)'|"((?:[^"\\\r\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
const KEY_CHARACTERS = /^[A-Za-z0-9+/_=-]+$/;

function entropyPerCharacter(text) {
  const counts = new Map();
  for (const character of text) counts.set(character, (counts.get(character) ?? 0) + 1);
  const length = Array.from(text).length;
  let bits = 0;
  for (const count of counts.values()) {
    const share = count / length;
    bits -= share * Math.log2(share);
  }
  return bits;
}

function hasHighEntropyLiteral(code) {
  for (const match of code.matchAll(STRING_LITERAL)) {
    const text = match[1] ?? match[2] ?? match[3] ?? "";
    if (
      text.length >= 32 &&
      KEY_CHARACTERS.test(text) &&
      !text.startsWith("/") &&
      /[A-Za-z]/.test(text) &&
      /[0-9]/.test(text) &&
      entropyPerCharacter(text) >= 4.2
    ) {
      return true;
    }
  }
  return false;
}

// The source with the body of the first `function readEnv(...) { ... }` taken out. If the body cannot be matched, the
// source is returned whole, so the rules below then see every use (they fail closed).
function withoutReadEnv(code) {
  const start = code.search(/\bfunction\s+readEnv\s*\(/);
  if (start < 0) return code;
  const open = code.indexOf("{", start);
  if (open < 0) return code;
  let depth = 0;
  let quote = null;
  for (let index = open; index < code.length; index += 1) {
    const character = code[index];
    if (quote !== null) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = null;
    } else if (character === "'" || character === '"' || character === "`") {
      quote = character;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) return `${code.slice(0, start)} ${code.slice(index + 1)}`;
    }
  }
  return code;
}

function checkSecretAccess(file, nodeName, code, problems) {
  const rest = withoutReadEnv(code);
  if (/(?<![\w$])\$env(?![\w$])/.test(rest) || /(?<![\w$])process\s*(?:\.\s*env\b|\[)/.test(rest)) {
    problems.push(`${file}: Code node "${nodeName}" reads the environment ($env or process.env) outside readEnv; the signing secret may be read only through readEnv`);
  }
  const allowed = new RegExp(`\\breadEnv\\(\\s*(['"])${SECRET_ENV}\\1\\s*\\)`, "g");
  if (rest.replace(allowed, "").includes(SECRET_ENV)) {
    problems.push(`${file}: Code node "${nodeName}" names the signing secret outside a readEnv call; the signing secret may be read only through readEnv`);
  }
}

function ofType(workflow, type) {
  return workflow.nodes.filter((node) => isObject(node) && node.type === type);
}

function checkNotify(file, workflow, problems) {
  const webhooks = ofType(workflow, "n8n-nodes-base.webhook");
  if (webhooks.length !== 1) {
    problems.push(`${file}: expected exactly one webhook node, found ${webhooks.length}`);
    return;
  }
  const parameters = webhooks[0].parameters;
  if (parameters.path !== WEBHOOK_PATH) {
    problems.push(`${file}: webhook path is "${String(parameters.path)}", the contract requires "${WEBHOOK_PATH}"`);
  }
  if (parameters.httpMethod !== "POST") problems.push(`${file}: the webhook method must be POST`);
  if (!isObject(parameters.options) || parameters.options.rawBody !== true) {
    problems.push(`${file}: the webhook must keep the raw body (options.rawBody) so the signature can be checked`);
  }
  if (parameters.responseMode !== "responseNode" || ofType(workflow, "n8n-nodes-base.respondToWebhook").length === 0) {
    problems.push(`${file}: the webhook must be answered by a Respond to Webhook node, after verification`);
  }
}

/*
 * n8n 2.50.20 drops the static data changes of a Code node that throws, and the notification workflow keeps what it
 * has delivered in static data. So the delivery node must finish normally and hand a failure marker on, and the node
 * right after it must be the one that throws, so a failed run still ends as failed and reaches the error workflow.
 */
function checkDelivery(file, workflow, problems) {
  const codeType = "n8n-nodes-base.code";
  const delivery = workflow.nodes.find((node) => isObject(node) && node.name === DELIVERY_NODE && node.type === codeType);
  if (!delivery || typeof delivery.parameters?.jsCode !== "string") {
    problems.push(`${file}: the delivery node "${DELIVERY_NODE}" (a Code node) is missing`);
    return;
  }
  if (/\bthrow\b/.test(delivery.parameters.jsCode)) {
    problems.push(`${file}: "${DELIVERY_NODE}" throws, and n8n loses the static data changes of a Code node that throws; return a failure marker and throw in the next node`);
  }
  const outputs = workflow.connections[DELIVERY_NODE];
  const targets = isObject(outputs) && Array.isArray(outputs.main) ? outputs.main.flat() : [];
  const closing = targets
    .map((target) => (isObject(target) ? workflow.nodes.find((node) => isObject(node) && node.name === target.node) : undefined))
    .filter((node) => isObject(node) && node.type === codeType && typeof node.parameters?.jsCode === "string" && /\bthrow\b/.test(node.parameters.jsCode));
  if (closing.length === 0) {
    problems.push(`${file}: "${DELIVERY_NODE}" must be followed by a Code node that throws when the run failed ("${CLOSING_NODE}"), so the run still ends as failed`);
  }
}

function checkOverdue(file, workflow, problems) {
  if (ofType(workflow, "n8n-nodes-base.webhook").length > 0) problems.push(`${file}: must not have a webhook node`);
  const schedules = ofType(workflow, "n8n-nodes-base.scheduleTrigger");
  if (schedules.length !== 1) {
    problems.push(`${file}: expected exactly one schedule trigger, found ${schedules.length}`);
  } else {
    const rule = schedules[0].parameters.rule;
    const interval = isObject(rule) && Array.isArray(rule.interval) ? rule.interval : [];
    const ok =
      interval.length === 1 &&
      isObject(interval[0]) &&
      interval[0].field === "cronExpression" &&
      interval[0].expression === SCHEDULE_CRON;
    if (!ok) problems.push(`${file}: the schedule must be the single cron expression "${SCHEDULE_CRON}" (09:00 every day)`);
  }
  if (workflow.settings.timezone !== "UTC") problems.push(`${file}: the timezone must be UTC (settings.timezone), so the schedule is 09:00 UTC`);
}

function checkErrors(file, workflow, problems) {
  if (ofType(workflow, "n8n-nodes-base.errorTrigger").length !== 1) {
    problems.push(`${file}: the error workflow needs exactly one error trigger node`);
  }
  const link = workflow.settings.errorWorkflow;
  if (link !== undefined && link !== null && link !== "") {
    problems.push(`${file}: the error workflow must not have an error workflow of its own (it could trigger itself)`);
  }
  for (const node of workflow.nodes) {
    if (isObject(node) && typeof node.type === "string" && /executeWorkflow/i.test(node.type)) {
      problems.push(`${file}: the error workflow must not start a workflow ("${node.name}")`);
    }
  }
  for (const type of ["n8n-nodes-base.webhook", "n8n-nodes-base.scheduleTrigger"]) {
    if (ofType(workflow, type).length > 0) problems.push(`${file}: the error workflow must only start from its error trigger`);
  }
}

export function validateWorkflows(dir) {
  const problems = [];
  const loaded = {};
  for (const file of FILES) {
    const path = join(dir, file);
    if (!existsSync(path)) {
      problems.push(`${file} is missing`);
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      problems.push(`${file} is not valid JSON`);
      continue;
    }
    if (!checkShape(file, parsed, problems)) continue;
    loaded[file] = parsed;

    checkNodes(file, parsed, problems);
    if (parsed.pinData !== undefined && parsed.pinData !== null && (!isObject(parsed.pinData) || Object.keys(parsed.pinData).length > 0)) {
      problems.push(`${file}: pinned data must not be exported (it can hold real payloads)`);
    }
    if (parsed.staticData !== undefined && parsed.staticData !== null) {
      problems.push(`${file}: static data must not be exported (it holds remembered keys)`);
    }
    if (parsed.meta !== undefined && parsed.meta !== null) {
      problems.push(`${file}: a meta block must not be exported (it can carry the instance id of the n8n installation)`);
    }
    walk(file, parsed, "$", problems);
  }

  if (loaded[NOTIFY_FILE]) {
    checkNotify(NOTIFY_FILE, loaded[NOTIFY_FILE], problems);
    checkDelivery(NOTIFY_FILE, loaded[NOTIFY_FILE], problems);
  }
  if (loaded[OVERDUE_FILE]) checkOverdue(OVERDUE_FILE, loaded[OVERDUE_FILE], problems);
  if (loaded[ERRORS_FILE]) checkErrors(ERRORS_FILE, loaded[ERRORS_FILE], problems);

  const errors = loaded[ERRORS_FILE];
  for (const file of [NOTIFY_FILE, OVERDUE_FILE]) {
    const workflow = loaded[file];
    if (!workflow || !errors || !isObject(workflow.settings)) continue;
    if (typeof workflow.settings.errorWorkflow !== "string" || workflow.settings.errorWorkflow !== errors.id) {
      problems.push(`${file}: the error workflow link is missing or does not point at the error handler (settings.errorWorkflow)`);
    }
  }
  const ids = Object.values(loaded).map((workflow) => workflow.id);
  if (new Set(ids).size !== ids.length) problems.push("the workflows must have distinct ids");

  return { problems, count: Object.keys(loaded).length };
}

/* ---------- live check ---------- */

function canonical(value) {
  if (value === null) return "null";
  if (typeof value === "number") return String(value);
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}

function sign(secret, timestamp, eventId, path, text) {
  const message = ["v1", String(timestamp), eventId, "POST", path, text].join("\n");
  return `v1=${createHmac("sha256", secret).update(message, "utf8").digest("hex")}`;
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function liveProblems(env) {
  const problems = [];
  const secret = env.LENDLOOP_WEBHOOK_SECRET;
  if (!secret) {
    problems.push("prerequisite missing: LENDLOOP_WEBHOOK_SECRET is not set. It must be the value n8n and Convex use (name only, never print it).");
  } else if (Buffer.byteLength(secret, "utf8") < 32) {
    problems.push("prerequisite not met: LENDLOOP_WEBHOOK_SECRET must be at least 32 bytes.");
  }
  if (!env.LENDLOOP_CONVEX_SITE_URL) {
    problems.push("prerequisite missing: LENDLOOP_CONVEX_SITE_URL is not set. n8n needs it too, and a running local Convex behind it.");
  }
  let n8n = null;
  try {
    n8n = new URL(env.LENDLOOP_LIVE_N8N_URL || "http://127.0.0.1:5678");
    if (!["http:", "https:"].includes(n8n.protocol) || !isLocalHost(n8n.hostname)) {
      problems.push("prerequisite not met: LENDLOOP_LIVE_N8N_URL must be a loopback address (localhost, 127.0.0.0/8 or [::1]); signed requests are not sent to other hosts.");
      n8n = null;
    }
  } catch {
    problems.push("prerequisite not met: LENDLOOP_LIVE_N8N_URL is not a URL.");
  }
  return { problems, n8n };
}

async function runLive(env) {
  const { problems, n8n } = liveProblems(env);
  if (problems.length > 0) {
    process.stderr.write(`test:integration:live not run:\n${problems.map((line) => `  ${line}`).join("\n")}\n`);
    return 1;
  }
  const secret = env.LENDLOOP_WEBHOOK_SECRET;
  try {
    const health = await fetch(new URL("/healthz", n8n), { signal: AbortSignal.timeout(5000) });
    if (!health.ok) throw new Error("unhealthy");
  } catch {
    process.stderr.write(
      `test:integration:live not run:\n  prerequisite missing: n8n is not reachable at ${n8n.origin}. Start it (npx n8n) with the three workflows imported and active.\n`,
    );
    return 1;
  }

  const url = new URL(`/webhook/${WEBHOOK_PATH}`, n8n);
  const path = `/webhook/${WEBHOOK_PATH}`;
  const nowSeconds = () => Math.floor(Date.now() / 1000);
  const suffix = randomBytes(6).toString("hex");
  const requestId = `live${suffix}`;
  // The valid event and its repeat use `requestId`. Every negative scenario passes its own tag, so it is its own
  // event (own request id, event id and idempotency key): a negative request that is accepted by mistake can then
  // never turn the later valid event into a duplicate.
  const eventOf = (mutate, tag = "") => {
    const id = `${requestId}${tag}`;
    const key = `borrow_request.created:${id}`;
    const event = {
      schemaVersion: 1,
      eventId: `evt_borrow_request_created_${id}`,
      eventType: "borrow_request.created",
      occurredAt: Date.now(),
      request: { id, toolName: "Live check tool", category: "tools", startDate: "2027-01-02", endDate: "2027-01-03", status: "pending" },
      recipient: { userId: `user${suffix}`, role: "lender" },
      idempotencyKey: key,
    };
    if (mutate) mutate(event);
    return event;
  };
  const send = async (event, over = {}) => {
    const text = over.text ?? canonical(event);
    const timestamp = over.timestamp ?? nowSeconds();
    const eventId = over.headerEventId ?? event.eventId;
    const signature = over.signature ?? sign(secret, timestamp, over.signedEventId ?? eventId, path, over.signedText ?? text);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-LendLoop-Timestamp": String(timestamp),
        "X-LendLoop-Event-Id": eventId,
        "X-LendLoop-Signature": signature,
      },
      body: text,
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  };

  const results = [];
  const check = async (name, run, status, field, value) => {
    try {
      const reply = await run();
      const good = reply.status === status && reply.body && reply.body[field] === value;
      results.push({ name, ok: Boolean(good), detail: good ? "" : `expected ${status} ${field}=${value}, got ${reply.status} ${JSON.stringify(reply.body && reply.body[field])}` });
    } catch {
      results.push({ name, ok: false, detail: "no answer from the webhook" });
    }
  };

  // The window is 300 seconds, inclusive. The probes sit 360 seconds outside it, so a wall-clock second that passes
  // between building the timestamp and the check in n8n cannot bring a probe back inside the window.
  const WINDOW_PROBE_SECONDS = 360;
  await check("bad signature is refused", () => send(eventOf(undefined, "n1"), { signature: `v1=${"0".repeat(64)}` }), 401, "code", "INVALID_SIGNATURE");
  await check("stale timestamp is refused", () => send(eventOf(undefined, "n2"), { timestamp: nowSeconds() - WINDOW_PROBE_SECONDS }), 401, "code", "STALE_TIMESTAMP");
  await check("timestamp from the future is refused", () => send(eventOf(undefined, "n3"), { timestamp: nowSeconds() + WINDOW_PROBE_SECONDS }), 401, "code", "STALE_TIMESTAMP");
  await check("mismatched event id is refused", () => send(eventOf(undefined, "n4"), { headerEventId: "evt_other_event" }), 400, "code", "EVENT_ID_MISMATCH");
  await check("body changed after signing is refused", () => send(eventOf((e) => (e.occurredAt = 1), "n5"), { signedText: canonical(eventOf(undefined, "n5")) }), 401, "code", "INVALID_SIGNATURE");
  await check("another schema version is refused", () => send(eventOf((e) => (e.schemaVersion = 2), "n6")), 400, "code", "UNSUPPORTED_VERSION");
  await check("unknown event type is refused", () => send(eventOf((e) => (e.eventType = "borrow_request.deleted"), "n7")), 400, "code", "INVALID_PAYLOAD");
  await check("valid event is accepted", () => send(eventOf()), 200, "outcome", "accepted");

  // The workflow remembers the key when its run ends, also when the run ends as failed (the event above names a
  // request Convex does not know, so its write-back is refused); repeat until it answers with a duplicate.
  let duplicate = { status: 0, body: null };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await sleep(1000);
    try {
      duplicate = await send(eventOf());
    } catch {
      duplicate = { status: 0, body: null };
    }
    if (duplicate.body && duplicate.body.outcome === "duplicate") break;
  }
  results.push({
    name: "the same event again is a duplicate, with no second delivery",
    ok: duplicate.status === 200 && Boolean(duplicate.body) && duplicate.body.outcome === "duplicate",
    detail: "the repeat was not answered as a duplicate within 10 seconds (is workflow static data saved? see n8n/README.md)",
  });

  for (const result of results) {
    process.stdout.write(`${result.ok ? "ok  " : "FAIL"} ${result.name}${result.ok || !result.detail ? "" : ` (${result.detail})`}\n`);
  }
  const failed = results.filter((result) => !result.ok).length;
  if (failed > 0) {
    process.stderr.write(`test:integration:live failed: ${failed} of ${results.length} scenarios\n`);
    return 1;
  }
  process.stdout.write(
    `test:integration:live ok: ${results.length} scenarios against ${n8n.origin}.\n` +
      "Not covered here (manual, see n8n/README.md): the 09:00 UTC run, paging and a rerun on the same day, the error workflow report in Convex, and the exports after a round trip.\n",
  );
  return 0;
}

/* ---------- entry point ---------- */

function parseArguments(argv) {
  const options = { dir: join(ROOT, "n8n", "workflows"), live: false };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--live") options.live = true;
    else if (argv[index] === "--dir" && argv[index + 1] !== undefined) {
      options.dir = resolve(argv[index + 1]);
      index += 1;
    }
  }
  return options;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const options = parseArguments(process.argv.slice(2));
  if (options.live) {
    process.exitCode = await runLive(process.env);
  } else {
    const { problems, count } = validateWorkflows(options.dir);
    if (problems.length > 0) {
      process.stderr.write(`validate:workflows failed (${problems.length} problem${problems.length === 1 ? "" : "s"}):\n`);
      for (const problem of problems) process.stderr.write(`  ${problem}\n`);
      process.exitCode = 1;
    } else {
      process.stdout.write(`validate:workflows ok (${count} workflows in ${options.dir})\n`);
    }
  }
}
