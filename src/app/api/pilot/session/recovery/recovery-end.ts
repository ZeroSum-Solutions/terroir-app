import { after } from "next/server";

import { endSessions } from "@/lib/auth/pinned-session";
import { isSameOrigin, isSessionEnded, type AuthFailure } from "@/lib/auth/session-http";
import { noteFailure } from "@/lib/observability/note-failure";

import { NO_STORE, refuse } from "./recovery-http";
import { clearedRecoveryCookie, readRecoveryToken, readsAsToken } from "./recovery-session";

const WAIT_MS = 5000;

/** Whatever the cookie holds, however old: Auth accepts the token for longer than the password route does. */
function openRecovery(request: Request): string | null {
  const token = readRecoveryToken(request);
  return token && readsAsToken(token) ? token : null;
}

/**
 * Ends the session that Continue opened. Null when it is over. "bad_jwt" counts as over, because no refresh token was
 * ever kept to renew it with. It never throws, and gives up on an Auth that does not answer.
 */
async function endRecovery(token: string): Promise<AuthFailure | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<AuthFailure>((resolve) => { timer = setTimeout(() => resolve({ code: "request_timeout" }), WAIT_MS); });
  const error = await Promise.race([endSessions(token, "local").catch((error: AuthFailure) => error), silence]);
  clearTimeout(timer);
  return error && error.code !== "bad_jwt" && !isSessionEnded(error) ? error : null;
}

/** Leaves the reset without a new password. The cookie goes whatever Auth answers, and the answer says which it was. */
export async function recoveryEndRoute(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return refuse("NOT_ALLOWED");
  const cleared = { "Set-Cookie": clearedRecoveryCookie() };
  const token = openRecovery(request);
  const error = token && await endRecovery(token);
  if (!error) return Response.json({ closed: true }, { headers: { ...NO_STORE, ...cleared } });
  noteFailure(error);
  return refuse("RESET_NOT_ENDED", cleared);
}

/**
 * For an answer that leaves nobody, or somebody new, signed in here: a reset someone left open on this device goes with
 * it. Returns the header that takes the cookie away. Auth is asked after the answer was sent, so it cannot hold up or
 * spoil what succeeded; the operator's log has the rest.
 */
export function closeAbandonedRecovery(request: Request): { "Set-Cookie": string } {
  const token = openRecovery(request);
  if (token) after(async () => {
    const failure = await endRecovery(token);
    if (failure) console.error("A password reset left open on this device was not ended.", { status: failure.status ?? null, code: failure.code ?? null });
  });
  return { "Set-Cookie": clearedRecoveryCookie() };
}
