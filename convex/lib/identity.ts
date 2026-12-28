import { ConvexError } from "convex/values";
import type {
  DataModelFromSchemaDefinition,
  DocumentByName,
  GenericMutationCtx,
  GenericQueryCtx,
  UserIdentity,
} from "convex/server";

import { parseAdminAllowlist, roleForSubject, type Role } from "../domain/authorization";
import { ERROR_CODES, errorData, type ErrorCode } from "../domain/errors";
import type schema from "../schema";

/*
 * Server-side identity.
 *
 * The caller is whoever `ctx.auth.getUserIdentity()` says it is. Nothing here
 * takes a user id, owner id or role from arguments. The role is derived from
 * the authenticated subject and LENDLOOP_ADMIN_CLERK_IDS on every call.
 *
 * Policy for callers:
 * - requireIdentity: any authenticated caller.
 * - requireViewer: an authenticated caller who already has a user row (reads).
 * - ensureViewer: an authenticated caller; creates their own row if missing.
 * - requireAdmin: an authenticated caller whose subject is on the allowlist.
 * - requireAdminAccess: the same, but a non-admin is refused (FORBIDDEN) before
 *   any row lookup. Used by the admin functions.
 */

type DataModel = DataModelFromSchemaDefinition<typeof schema>;
type UserDoc = DocumentByName<DataModel, "users">;
type ReadCtx = Pick<GenericQueryCtx<DataModel>, "auth" | "db">;
type WriteCtx = Pick<GenericMutationCtx<DataModel>, "auth" | "db">;

export type Viewer = { user: UserDoc; role: Role };

function reject(code: ErrorCode): never {
  throw new ConvexError(errorData(code));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

export async function requireIdentity(ctx: Pick<ReadCtx, "auth">): Promise<UserIdentity> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null || !isNonEmptyString(identity.subject) || !isNonEmptyString(identity.issuer)) {
    return reject(ERROR_CODES.UNAUTHENTICATED);
  }
  return identity;
}

function roleFor(identity: UserIdentity): Role {
  return roleForSubject(
    identity.subject,
    parseAdminAllowlist(process.env.LENDLOOP_ADMIN_CLERK_IDS),
  );
}

async function findUser(ctx: ReadCtx, identity: UserIdentity): Promise<UserDoc | null> {
  return ctx.db
    .query("users")
    .withIndex("by_issuer_subject", (q) =>
      q.eq("issuer", identity.issuer).eq("subject", identity.subject),
    )
    .unique();
}

export async function requireViewer(ctx: ReadCtx): Promise<Viewer> {
  const identity = await requireIdentity(ctx);
  const user = await findUser(ctx, identity);
  if (user === null) return reject(ERROR_CODES.USER_NOT_FOUND);
  return { user, role: roleFor(identity) };
}

export async function ensureViewer(ctx: WriteCtx): Promise<Viewer> {
  const identity = await requireIdentity(ctx);
  const existing = await findUser(ctx, identity);
  if (existing !== null) return { user: existing, role: roleFor(identity) };

  const id = await ctx.db.insert("users", {
    issuer: identity.issuer,
    subject: identity.subject,
    createdAt: Date.now(),
  });
  const user = await ctx.db.get(id);
  if (user === null) return reject(ERROR_CODES.USER_NOT_FOUND);
  return { user, role: roleFor(identity) };
}

export async function requireAdmin(ctx: ReadCtx): Promise<Viewer> {
  const viewer = await requireViewer(ctx);
  if (viewer.role !== "admin") return reject(ERROR_CODES.FORBIDDEN);
  return viewer;
}

/*
 * The guard the admin functions use. Same rule as requireAdmin, but the role is
 * checked before any user row is looked up, so a signed-in caller who is not on
 * the allowlist always gets FORBIDDEN, whether or not they have a row yet. An
 * allowlisted admin still needs a row (USER_NOT_FOUND otherwise).
 */
export async function requireAdminAccess(ctx: ReadCtx): Promise<Viewer> {
  const identity = await requireIdentity(ctx);
  if (roleFor(identity) !== "admin") return reject(ERROR_CODES.FORBIDDEN);
  const user = await findUser(ctx, identity);
  if (user === null) return reject(ERROR_CODES.USER_NOT_FOUND);
  return { user, role: "admin" };
}

/*
 * True only for an authenticated caller who is on the admin allowlist and has no
 * user row yet. It answers about the caller themselves and nothing else, reads only,
 * and grants nothing: every admin function still needs the row (requireAdminAccess
 * gives USER_NOT_FOUND). The admin page uses it to show a clear setup message
 * instead of a generic load error. Anyone else, and any anonymous caller, gets false
 * or UNAUTHENTICATED exactly as before.
 */
export async function isAdminWithoutProfile(ctx: ReadCtx): Promise<boolean> {
  const identity = await requireIdentity(ctx);
  if (roleFor(identity) !== "admin") return false;
  return (await findUser(ctx, identity)) === null;
}
