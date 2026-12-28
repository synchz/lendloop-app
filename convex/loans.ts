import { mutationGeneric } from "convex/server";
import type { DataModelFromSchemaDefinition, GenericMutationCtx } from "convex/server";

import { actorFor, authorizeTransition } from "./domain/stateMachine";
import { requireViewer } from "./lib/identity";
import { enqueueOutboxEvent } from "./lib/outbox";
import { requestTransitionArgs, throwDomainError, unwrap } from "./lib/validators";
import type schema from "./schema";

/*
 * Returning a loan.
 *
 * Policy for markReturned: the borrower or the tool owner of an approved
 * request. Admin powers are limited to removing listings, viewing all loans and
 * marking a lender trusted (Decision 0004), so an admin who is not a party gets
 * the same generic REQUEST_NOT_FOUND as any other unrelated user. A request that
 * is missing and one the caller is not a party to are indistinguishable.
 *
 * - Only an approved request can become returned. A pending or declined one
 *   gives INVALID_STATE_TRANSITION.
 * - The return time is the server clock, read once and also given to the outbox
 *   helper. No time, status or party is accepted from the caller.
 * - Replay: a repeated return by a party is idempotent. It returns
 *   { alreadyReturned: true } with the original returnedAt, and changes and
 *   writes nothing, so no second event exists. This was chosen over an error so
 *   that a double click or a retry after a lost response, and the owner and
 *   borrower returning at the same moment, all end in the same successful state.
 *   A non-party never gets this answer: they get REQUEST_NOT_FOUND.
 * - The tool does not need to be active: a loan on a listing that an admin has
 *   since removed can still be returned. After the return the request leaves
 *   the approved set, so the tool is available again unless other approved
 *   ranges apply (availability is computed from those ranges).
 * - The returned event is written in the same mutation. Nothing here calls n8n
 *   or schedules anything.
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type WriteCtx = Pick<GenericMutationCtx<DataModel>, "auth" | "db">;

function writeCtx(ctx: unknown): WriteCtx {
  return ctx as WriteCtx;
}

export type ReturnResult = {
  status: "returned";
  returnedAt: number;
  // True when the loan had already been returned and nothing was changed.
  alreadyReturned: boolean;
};

export const markReturned = mutationGeneric({
  args: requestTransitionArgs,
  handler: async (ctx, args): Promise<ReturnResult> => {
    const c = writeCtx(ctx);
    const viewer = await requireViewer(c);
    const request = await c.db.get(args.requestId);
    if (request === null) return throwDomainError("REQUEST_NOT_FOUND");
    const actor = actorFor(viewer.user._id, request);
    if (!actor.isOwner && !actor.isBorrower) return throwDomainError("REQUEST_NOT_FOUND");

    if (request.status === "returned") {
      return {
        status: "returned",
        returnedAt: request.returnedAt ?? request.updatedAt,
        alreadyReturned: true,
      };
    }
    unwrap(authorizeTransition({ from: request.status, to: "returned", actor }));

    const now = Date.now();
    await c.db.patch(request._id, { status: "returned", returnedAt: now, updatedAt: now });
    await enqueueOutboxEvent(c, { eventType: "borrow_request.returned", requestId: request._id, now });
    return { status: "returned", returnedAt: now, alreadyReturned: false };
  },
});
