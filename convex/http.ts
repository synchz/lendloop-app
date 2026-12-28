import { httpActionGeneric, httpRouter, makeFunctionReference } from "convex/server";
import type { GenericActionCtx, GenericDataModel } from "convex/server";
import type { ObjectType } from "convex/values";

import type { AutomationResult, OverdueQueryResult } from "./automation";
import {
  AUTOMATION_PATHS,
  automationCodeFor,
  automationStatusFor,
  parseEventWriteback,
  parseFailureReport,
  parseOverdueQuery,
  parseReminderWriteback,
  type WriteOperation,
} from "./domain/automationContract";
import { ok, type ErrorCode, type Result } from "./domain/errors";
import { readWebhookSecret, verifyAutomationRequest, type VerifiedAutomationRequest } from "./lib/signatures";
import type { applyAutomationCommandArgs, reserveOverdueArgs } from "./lib/validators";

/*
 * Signed HTTP endpoints for the automation service (contract v1, see
 * docs/automation-contract.md). Exactly four POST routes; no GET route carries a
 * signed body and there is no generic or unauthenticated webhook.
 *
 * Policy: every request is verified by verifyAutomationRequest before anything
 * else happens: the secret (environment only, fail closed), media type, size,
 * headers, timestamp window, HMAC signature (constant time), canonical body and
 * the event id. Only then is the body schema-validated and passed to the
 * internal functions in convex/automation.ts, which authorize nothing from the
 * request beyond that: no owner, role, trusted flag, availability or overdue
 * status is read from the body.
 *
 * Every response is JSON and carries a stable code only: no stack trace, secret,
 * signature, header or echoed input. An unexpected failure is INTERNAL_ERROR
 * (500), which the automation service may retry. Nothing here logs.
 */

type AutomationCommand = ObjectType<typeof applyAutomationCommandArgs>["command"];

const applyCommandRef = makeFunctionReference<
  "mutation",
  ObjectType<typeof applyAutomationCommandArgs>,
  AutomationResult
>("automation:applyCommand");

const reserveOverdueRef = makeFunctionReference<"mutation", ObjectType<typeof reserveOverdueArgs>, OverdueQueryResult>(
  "automation:reserveOverdue",
);

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function errorResponse(code: ErrorCode): Response {
  return jsonResponse(automationStatusFor(code), { ok: false, code: automationCodeFor(code) });
}

type ActionCtx = GenericActionCtx<GenericDataModel>;

// Verifies the signed request, then hands the verified body to `handle`.
function signedRoute(path: string, handle: (ctx: ActionCtx, verified: VerifiedAutomationRequest) => Promise<Response>) {
  return httpActionGeneric(async (ctx, request) => {
    try {
      const rawBody = new Uint8Array(await request.arrayBuffer());
      const verified = await verifyAutomationRequest({
        secret: readWebhookSecret(),
        method: "POST",
        path,
        headers: request.headers,
        rawBody,
        nowMs: Date.now(),
      });
      if (!verified.ok) return errorResponse(verified.code);
      return await handle(ctx, verified.value);
    } catch {
      return errorResponse("INTERNAL_ERROR");
    }
  });
}

function parseCommand(operation: WriteOperation, body: unknown): Result<AutomationCommand> {
  switch (operation) {
    case "reminders.writeback": {
      const parsed = parseReminderWriteback(body);
      return parsed.ok ? ok({ operation, payload: parsed.value }) : parsed;
    }
    case "events.writeback": {
      const parsed = parseEventWriteback(body);
      return parsed.ok ? ok({ operation, payload: parsed.value }) : parsed;
    }
    case "failures": {
      const parsed = parseFailureReport(body);
      return parsed.ok ? ok({ operation, payload: parsed.value }) : parsed;
    }
  }
}

function writeRoute(path: string, operation: WriteOperation) {
  return signedRoute(path, async (ctx, verified) => {
    const command = parseCommand(operation, verified.body);
    if (!command.ok) return errorResponse(command.code);
    const result = await ctx.runMutation(applyCommandRef, {
      canonicalPayloadHash: verified.canonicalPayloadHash,
      command: command.value,
    });
    return result.ok ? jsonResponse(200, { ok: true, outcome: result.outcome }) : errorResponse(result.code);
  });
}

const http = httpRouter();

http.route({
  path: AUTOMATION_PATHS.overdueQuery,
  method: "POST",
  handler: signedRoute(AUTOMATION_PATHS.overdueQuery, async (ctx, verified) => {
    const query = parseOverdueQuery(verified.body);
    if (!query.ok) return errorResponse(query.code);
    // Only the page size and the cursor come from the request. The server time is
    // read here, after the signature check, and passed on: a Convex query must not
    // read the clock (its result may be cached), and the selection reserves loans,
    // so it is a mutation. The date, the overdue status and the selection are the
    // server's. The event id is the body's (verification made it equal to the header)
    // and the hash is that of the canonical body: with them the mutation answers a
    // repeat of this query with the same page and refuses the same event id with
    // another body.
    const result = await ctx.runMutation(reserveOverdueRef, {
      limit: query.value.limit,
      eventId: query.value.eventId,
      canonicalPayloadHash: verified.canonicalPayloadHash,
      nowMs: Date.now(),
      ...(query.value.cursor === undefined ? {} : { cursor: query.value.cursor }),
    });
    if (!result.ok) return errorResponse(result.code);
    return jsonResponse(200, { ok: true, ...result.page });
  }),
});

http.route({
  path: AUTOMATION_PATHS.remindersWriteback,
  method: "POST",
  handler: writeRoute(AUTOMATION_PATHS.remindersWriteback, "reminders.writeback"),
});

http.route({
  path: AUTOMATION_PATHS.eventsWriteback,
  method: "POST",
  handler: writeRoute(AUTOMATION_PATHS.eventsWriteback, "events.writeback"),
});

http.route({
  path: AUTOMATION_PATHS.failures,
  method: "POST",
  handler: writeRoute(AUTOMATION_PATHS.failures, "failures"),
});

export default http;
