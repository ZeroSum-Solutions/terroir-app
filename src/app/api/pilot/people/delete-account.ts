import { AccountMayRemain, leaveTerroir } from "@/adapters/pilot/people/leave";
import { PEOPLE_REFUSALS, type PeopleCommand } from "@/domains/pilot/people/port";
import { checkCurrentPassword, recordLeftOpen, type PasswordCheck } from "@/lib/auth/current-password";
import { clearSessionCookies, pinSession, type PinnedSession } from "@/lib/auth/pinned-session";
import { reportFailure } from "@/lib/observability/failure-report";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { NO_STORE } from "@/lib/pilot/scope-context";
import { refuse, unavailable, words } from "./people-answers";

const ROUTE = "/api/pilot/people";
/** True of this try alone: an earlier one whose answer was lost may have worked. */
export const NOT_TRIED = "Terroir can't answer right now, so this try did nothing. Try again in a moment.";
export const MAYBE_DELETED = "We don't know if anything was deleted. Send it again in a moment. Doing it twice does no harm.";
const ACCOUNT_MAY_REMAIN = "We couldn't confirm that your account is deleted. If you had a profile, it is closed now. Send it again in a moment. Doing it twice does no harm.";

/** An earlier try may have closed it, so nobody is asked to finish joining here. */
const NO_PROFILE = "This account has no profile, so there is nothing to close.";

/** Every sign-in ends with the account, so this is also the answer to a try after one that worked. */
export const signedOut = () => words(
  "SETUP_AUTH_REQUIRED", "You aren't signed in any more. If you sent this before, your account may be deleted already. Sign in to find out.", PEOPLE_REFUSALS.SETUP_AUTH_REQUIRED.status,
);

/** Why the password check stops the deletion. */
async function stoppedBy(check: Exclude<PasswordCheck, { refused: null }>): Promise<Response> {
  switch (check.refused) {
    case "too_many": {
      const minutes = Math.ceil((check.retryAfterSeconds ?? 60) / 60);
      return words(
        "PEOPLE_TOO_MANY_ATTEMPTS", `Too many attempts, so this one wasn't tried. Wait ${minutes === 1 ? "a minute" : `${minutes} minutes`}, then try again.`, 429,
        check.retryAfterSeconds === undefined ? {} : { "Retry-After": String(check.retryAfterSeconds) },
      );
    }
    case "wrong": {
      // The password of an account that another try has just deleted is wrong too.
      const now = await pinSession();
      return "user" in now ? refuse("PEOPLE_PASSWORD_WRONG") : now.ended ? signedOut() : unavailable(now.error, NOT_TRIED);
    }
    case "someone_else": return signedOut();
    case "unavailable": return unavailable(check.cause, NOT_TRIED);
  }
}

/**
 * Deletes the signed-in person's account, or closes the profile of one that stays. The session was read once: the person Auth
 * names for its token is the one whose password is checked, whose profile closes and who is deleted. The form's account id
 * can only stop this. The password goes to Auth and nowhere else.
 */
export async function deleteAccount(command: Extract<PeopleCommand, { kind: "delete_account" }>, session: PinnedSession): Promise<Response> {
  const { id, email } = session.user;
  if (command.accountId !== id) return words(ACCOUNT_CHANGED, "Someone else is signed in on this device now, so this wasn't done.", 409);
  if (!email) return words("NO_EMAIL", "This account has no email address, so we can't check its password. This try did nothing.", 409);
  const check = await checkCurrentPassword({ id, email }, command.currentPassword).catch((cause: unknown) => ({ refused: "unavailable" as const, cause, leftOpen: null }));
  let gone = false;
  try {
    if (check.refused) return await stoppedBy(check);
    const left = await leaveTerroir(session, command.operationKey);
    if (!left.ok) return left.code === "SETUP_AUTH_REQUIRED" ? signedOut() : left.code === "PEOPLE_NOT_JOINED" ? words(left.code, NO_PROFILE, PEOPLE_REFUSALS[left.code].status) : refuse(left.code);
    gone = left.value.outcome === "account_deleted";
    // Auth ended the sign-in. A cookie that stays behind only gets the next page a refusal, so it doesn't change the answer.
    if (gone) await clearSessionCookies().catch((error: unknown) => { reportFailure({ route: ROUTE, operation: "POST", status: 500, error }); });
    return Response.json(left.value, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof AccountMayRemain) return unavailable(error, ACCOUNT_MAY_REMAIN);
    throw error;
  } finally {
    // An account that is deleted has no session left.
    if (check.leftOpen && !gone) recordLeftOpen(ROUTE, check.leftOpen);
  }
}
