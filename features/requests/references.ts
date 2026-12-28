import { makeFunctionReference } from "convex/server";

import type { IncomingRequestRow } from "./incoming-requests-view";
import type { MyRequestRow } from "./my-requests-view";

/*
 * References to the Convex functions the request views call. Arguments are only
 * ids and the form's own dates: the server derives the caller, the owner, the
 * status and every timestamp, and checks each call itself.
 */
export const listMyRequestsRef = makeFunctionReference<"query", Record<string, never>, MyRequestRow[]>(
  "requests:listMine",
);

export const listIncomingRequestsRef = makeFunctionReference<
  "query",
  Record<string, never>,
  IncomingRequestRow[]
>("requests:listIncoming");

export const createRequestRef = makeFunctionReference<
  "mutation",
  { toolId: string; startDate: string; endDate: string },
  string
>("requests:create");

export const approveRequestRef = makeFunctionReference<"mutation", { requestId: string }, null>(
  "requests:approve",
);

export const declineRequestRef = makeFunctionReference<"mutation", { requestId: string }, null>(
  "requests:decline",
);
