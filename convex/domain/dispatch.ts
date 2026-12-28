/*
 * Dispatch rules: the limits, the retry classification, the backoff schedule and
 * the plan after a failed attempt. Pure functions: no framework imports, no clock,
 * no environment and no randomness. The caller supplies every time, and the
 * jitter is derived from the event id, so every wait is reproducible.
 *
 * Policy (docs/automation-contract.md, "Delivery"):
 * - 5 attempts in all. A claim counts as an attempt.
 * - Retryable: network failure, timeout, HTTP 408, 425, 429, 500, 502, 503, 504.
 *   Everything else (other 4xx, other 5xx, redirects, signing and schema failures,
 *   anything unknown) is permanent and exhausts the event at once.
 * - Backoff after failed attempts 1 to 4: 30 s, 2 min, 10 min, 30 min, each with a
 *   deterministic jitter of plus or minus 10 percent.
 * - A valid Retry-After on 429 or 503 is honoured, capped at 60 minutes. It never
 *   shortens the backoff.
 * - A row stores a safe failure code only: upper case ASCII, at most 64
 *   characters. Never a response body, a header or exception text.
 */
import { AUTOMATION_PATHS, type FailureClass } from "./automationContract";

export const DISPATCH = {
  // Most rows one claim takes.
  BATCH_MAX: 10,
  // How long a claim holds a row. An expired lease can be claimed again.
  LEASE_MS: 120_000,
  MAX_ATTEMPTS: 5,
  // One request to n8n. A timeout is a retryable failure.
  REQUEST_TIMEOUT_MS: 10_000,
  RETRY_AFTER_CAP_MS: 60 * 60 * 1000,
  // With no configuration a row goes back to pending and waits this long.
  CONFIG_RETRY_MS: 5 * 60 * 1000,
  // How often the recovery sweep runs.
  SWEEP_SECONDS: 60,
  JITTER_RATIO: 0.1,
} as const;

// The wait after failed attempt 1, 2, 3 and 4, before jitter.
export const BACKOFF_BASE_MS = [30_000, 120_000, 600_000, 1_800_000] as const;

// The name written in leaseOwner. It is a constant: only the lease token is random.
export const LEASE_OWNER = "outbox-dispatcher";

// Version of the effect an events.writeback receipt stands for. Receipts written
// before the dispatcher existed have no version: they recorded "accepted" without
// changing the outbox row, so they are applied again (see convex/automation.ts).
export const EVENT_WRITEBACK_EFFECT_VERSION = 1;

export const FAILURE_CODES = {
  NETWORK: "DELIVERY_NETWORK_ERROR",
  TIMEOUT: "DELIVERY_TIMEOUT",
  NOT_CONFIGURED: "DELIVERY_NOT_CONFIGURED",
  PAYLOAD_INVALID: "PAYLOAD_INVALID",
  SIGNING_FAILED: "SIGNING_FAILED",
  LEASE_EXPIRED: "LEASE_EXPIRED",
  UNKNOWN: "DELIVERY_FAILED",
} as const;

const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The code if it is a stable upper case code, otherwise the unknown code. */
export function safeFailureCode(code: unknown): string {
  return typeof code === "string" && SAFE_CODE.test(code) ? code : FAILURE_CODES.UNKNOWN;
}

const RETRYABLE_STATUSES: readonly number[] = [408, 425, 429, 500, 502, 503, 504];

export type DeliveryClass = "sent" | "retryable" | "permanent";

/** What an HTTP status from n8n means for the event. */
export function classifyStatus(status: number): DeliveryClass {
  if (!Number.isInteger(status)) return "permanent";
  if (status >= 200 && status <= 299) return "sent";
  return RETRYABLE_STATUSES.includes(status) ? "retryable" : "permanent";
}

/** "HTTP_503" for a real status, the unknown code for anything else. */
export function statusFailureCode(status: number): string {
  return Number.isInteger(status) && status >= 100 && status <= 599 ? `HTTP_${status}` : FAILURE_CODES.UNKNOWN;
}

/** The failure class a stored code stands for, for the admin view. */
export function failureClassForCode(code: string): FailureClass {
  if (code === FAILURE_CODES.NETWORK || code === FAILURE_CODES.TIMEOUT || code === FAILURE_CODES.LEASE_EXPIRED) {
    return "transient";
  }
  if (code === FAILURE_CODES.PAYLOAD_INVALID || code === FAILURE_CODES.SIGNING_FAILED) return "permanent";
  const status = /^HTTP_([0-9]{3})$/.exec(code);
  if (status !== null) return classifyStatus(Number(status[1])) === "retryable" ? "transient" : "permanent";
  return "unknown";
}

const DIGITS = /^[0-9]{1,9}$/;
const HTTP_DATE = /^[A-Za-z]{3}, [0-9]{2} [A-Za-z]{3} [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/;

function capRetryAfter(ms: number): number {
  return Math.min(ms, DISPATCH.RETRY_AFTER_CAP_MS);
}

/*
 * A Retry-After header as milliseconds to wait, capped at 60 minutes, or null when
 * it is not valid. Accepts whole seconds or an HTTP date (read against `nowMs`).
 */
export function parseRetryAfterMs(value: string | null | undefined, nowMs: number): number | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (DIGITS.test(text)) return capRetryAfter(Number(text) * 1000);
  if (!HTTP_DATE.test(text)) return null;
  const at = Date.parse(text);
  if (!Number.isFinite(at)) return null;
  return capRetryAfter(Math.max(0, at - nowMs));
}

/** Retry-After counts only on 429 and 503. */
export function retryAfterFor(status: number, header: string | null | undefined, nowMs: number): number | null {
  return status === 429 || status === 503 ? parseRetryAfterMs(header, nowMs) : null;
}

// FNV-1a, 32 bit.
function hash32(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** A factor from 0.9 up to (not including) 1.1, derived from the event id and the attempt. */
export function jitterFactor(eventId: string, attempt: number): number {
  const fraction = hash32(`${eventId}#${attempt}`) / 0x100000000;
  return 1 + (fraction * 2 - 1) * DISPATCH.JITTER_RATIO;
}

/** The wait after failed attempt number `failedAttempts` (1 or more). */
export function backoffMs(failedAttempts: number, eventId: string): number {
  const attempts = Number.isFinite(failedAttempts) ? Math.trunc(failedAttempts) : 1;
  const step = Math.min(Math.max(attempts, 1), BACKOFF_BASE_MS.length);
  return Math.round(BACKOFF_BASE_MS[step - 1] * jitterFactor(eventId, failedAttempts));
}

export type FailurePlan =
  | { status: "pending"; nextAttemptAt: number; lastErrorCode: string }
  | { status: "exhausted"; lastErrorCode: string };

/*
 * What to do with a row after a failed attempt. `attemptCount` already counts the
 * attempt that failed. A permanent failure, or the last allowed attempt, exhausts
 * the row; otherwise it returns to pending with a delayed next attempt. The lease
 * is never held through the wait.
 */
export function planAfterFailure(input: {
  eventId: string;
  attemptCount: number;
  now: number;
  retryable: boolean;
  code: string;
  retryAfterMs?: number | null;
}): FailurePlan {
  const lastErrorCode = safeFailureCode(input.code);
  if (!input.retryable || input.attemptCount >= DISPATCH.MAX_ATTEMPTS) {
    return { status: "exhausted", lastErrorCode };
  }
  const requested = typeof input.retryAfterMs === "number" && Number.isFinite(input.retryAfterMs) ? input.retryAfterMs : 0;
  const retryAfter = Math.min(Math.max(requested, 0), DISPATCH.RETRY_AFTER_CAP_MS);
  const wait = Math.max(backoffMs(input.attemptCount, input.eventId), retryAfter);
  return { status: "pending", nextAttemptAt: input.now + wait, lastErrorCode };
}

const OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])";
const IPV4_LOOPBACK = new RegExp(`^127\\.${OCTET}\\.${OCTET}\\.${OCTET}$`);

/*
 * Whether a parsed host name is the local machine: localhost, anything in
 * 127.0.0.0/8, or the IPv6 loopback [::1]. The URL parser has already lower cased
 * the name and written an IPv4 address in dotted form, so a host such as
 * "127.0.0.1.example" or "10.0.0.5" does not match.
 */
function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || IPV4_LOOPBACK.test(hostname);
}

/*
 * The address events are posted to, from the configured value (N8N_WEBHOOK_URL).
 * The value is the address of the n8n host: https, or http for a loopback host
 * only (localhost, 127.0.0.0/8, [::1]); no credentials, query or fragment, and
 * either no path or exactly the event path. The request always goes to
 * <origin>/webhook/lendloop/v1/events, the path the signature covers.
 * Anything else, including http on any other host, is "not configured" (null).
 */
export function resolveWebhookUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol === "http:") {
    if (!isLoopbackHost(url.hostname)) return null;
  } else if (url.protocol !== "https:") {
    return null;
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (path !== "" && path !== AUTOMATION_PATHS.n8nEvents) return null;
  return `${url.origin}${AUTOMATION_PATHS.n8nEvents}`;
}
