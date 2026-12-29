import { makeFunctionReference } from "convex/server";

import type { AdminLenderRow, AdminListingRow, AdminLoanRow } from "./admin-view";
import type { DeliveryFailures } from "./delivery-failures-view";

/*
 * References to the Convex functions the admin page calls. Arguments are only an
 * id: the server decides who is an admin from its allowlist and checks every call
 * itself. No role, admin or trusted flag is ever sent.
 */
type List<T> = { rows: T[]; truncated: boolean };

export const isAdminRef = makeFunctionReference<
  "query",
  Record<string, never>,
  // setupRequired is present (true) only for someone on the allowlist with no profile yet.
  { isAdmin: boolean; setupRequired?: true }
>("admin:isAdmin");

export const listListingsRef = makeFunctionReference<"query", Record<string, never>, List<AdminListingRow>>(
  "admin:listListings",
);

export const listLoansRef = makeFunctionReference<"query", Record<string, never>, List<AdminLoanRow>>(
  "admin:listLoans",
);

export const listLendersRef = makeFunctionReference<"query", Record<string, never>, List<AdminLenderRow>>(
  "admin:listLenders",
);

export const listDeliveryFailuresRef = makeFunctionReference<"query", Record<string, never>, DeliveryFailures>(
  "admin:listDeliveryFailures",
);

export const removeListingRef = makeFunctionReference<
  "mutation",
  { toolId: string },
  { alreadyRemoved: boolean }
>("admin:removeListing");

export const markTrustedRef = makeFunctionReference<"mutation", { userId: string }, { trustedLender: boolean }>(
  "admin:markTrusted",
);

export const unmarkTrustedRef = makeFunctionReference<"mutation", { userId: string }, { trustedLender: boolean }>(
  "admin:unmarkTrusted",
);
