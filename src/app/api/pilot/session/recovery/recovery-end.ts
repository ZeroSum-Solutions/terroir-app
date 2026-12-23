import { endSessions } from "@/lib/auth/pinned-session";
import { isSameOrigin, isSessionEnded, type AuthFailure } from "@/lib/auth/session-http";
import { noteFailure } from "@/lib/observability/note-failure";

import { NO_STORE, refuse } from "./recovery-http";
import { clearedRecoveryCookie, readRecoveryToken, readsAsToken } from "./recovery-session";

/**
 * Ends the session that Continue opened, however old it is: Auth accepts its token for longer than the password route
 * does. Null when it is over. "bad_jwt" counts as over, because no refresh token was ever kept to renew it with.
 */
async function endRecovery(request: Request): Promise<AuthFailure | null> {
  const token = readRecoveryToken(request);
  if (!token || !readsAsToken(token)) return null;
  const error = await endSessions(token, "local");
  return error && error.code !== "bad_jwt" && !isSessionEnded(error) ? error : null;
}

/** Leaves the reset without a new password. The cookie goes whatever Auth answers, and the answer says which it was. */
export async function recoveryEndRoute(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return refuse("NOT_ALLOWED");
  const cleared = { "Set-Cookie": clearedRecoveryCookie() };
  try {
    const error = await endRecovery(request);
    if (!error) return Response.json({ closed: true }, { headers: { ...NO_STORE, ...cleared } });
    noteFailure(error);
  } catch (error) {
    noteFailure(error);
  }
  return refuse("RESET_NOT_ENDED", cleared);
}

/**
 * For a sign-in or sign-out that has just succeeded: a reset someone left open on this device ends with it. Returns the
 * header that takes the cookie away. It never throws, so it cannot spoil what succeeded; the operator's log has the rest.
 */
export async function closeAbandonedRecovery(request: Request): Promise<{ "Set-Cookie": string }> {
  let failure: AuthFailure | null;
  try {
    failure = await endRecovery(request);
  } catch {
    failure = { code: "request_failed" };
  }
  if (failure) console.error("A password reset left open on this device was not ended.", { status: failure.status ?? null, code: failure.code ?? null });
  return { "Set-Cookie": clearedRecoveryCookie() };
}
