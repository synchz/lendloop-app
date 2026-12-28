import { makeFunctionReference } from "convex/server";

/*
 * Marking a loan returned sends only the request id. The server decides who may
 * do it, checks that the loan is approved, and sets the return time itself.
 */
export const markReturnedRef = makeFunctionReference<
  "mutation",
  { requestId: string },
  { alreadyReturned: boolean }
>("loans:markReturned");
