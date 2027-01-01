import { z } from "zod";

import type { MemberAnswer, PeopleResult } from "@/domains/pilot/people/port";
import type { PinnedSession } from "@/lib/auth/pinned-session";
import { classifyAuthError, type AuthFailure } from "@/lib/auth/session-http";
import { callsAs } from "@/lib/pilot/member-calls";
import { callMember, MemberCallFailed } from "@/lib/pilot/member-rpc";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

/** `deleteAccount`: joining made this account, and no restaurant uses it. */
const closedSchema = z.strictObject({ version: z.literal(1), kind: z.literal("delete_account"), deleteAccount: z.boolean(), replayed: z.boolean() });

/** The profile is closed, and whether the account is gone too is not known. The same command sent again puts that right. */
export class AccountMayRemain extends MemberCallFailed {}

/**
 * Closes the profile of the session's owner and, where joining made the account, deletes that too. The caller has checked
 * their password. The database reads from the person's own token who they are, and decides whether the account goes.
 */
export async function leaveTerroir({ user, accessToken }: PinnedSession, operationKey: string): Promise<PeopleResult<Extract<MemberAnswer, { kind: "delete_account" }>, string>> {
  // Before anything is closed, because without the key the account couldn't follow.
  const server = createServiceRoleClient();
  if (!server) throw new MemberCallFailed("the server's own key is missing", { nothingDone: true });
  const closed = await callMember(callsAs(accessToken), "close_membership", { p_operation_key: operationKey }, closedSchema);
  if (!closed.ok) return closed;
  const { deleteAccount, replayed } = closed.value;
  // Also after a repeat: the first try may have closed the profile and then failed here.
  if (deleteAccount) await deleteAccountOf(user.id, (id) => server.auth.admin.deleteUser(id, true));
  return { ok: true, value: { version: 1, kind: "delete_account", replayed, outcome: deleteAccount ? "account_deleted" : "membership_closed" } };
}

/**
 * A soft delete: the row stays, because past work points at it. Auth ends every session, empties the password and hides the
 * email in its accounts, and its own log keeps that. An account that is gone already is as good. Auth is asked twice at most:
 * its answer can be lost, and a deletion that met another change is undone. Doing it twice does no harm.
 */
async function deleteAccountOf(id: string, askOnce: (id: string) => Promise<{ error: AuthFailure | null }>): Promise<void> {
  // The client throws at an answer without a body, which is no answer either.
  const ask = (one: string) => askOnce(one).catch((cause: unknown) => ({ error: Object.assign(new Error("no answer from Auth", { cause }), { status: 0 }) as AuthFailure }));
  let { error } = await ask(id);
  if (error && classifyAuthError(error) === 503) ({ error } = await ask(id));
  if (error && error.code !== "user_not_found") throw new AccountMayRemain("account was not deleted", { cause: error });
}
