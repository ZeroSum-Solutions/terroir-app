import { z } from "zod";

import { clearSessionCookies, endOwnSession, endSessions, pinSession, setPassword } from "@/lib/auth/pinned-session";
import { passwordResetOn } from "@/lib/auth/password-reset-switch";
import { classifyAuthError, isSameOrigin, isSessionEnded, type AuthFailure } from "@/lib/auth/session-http";
import type { FailureCode } from "@/lib/observability/failure-codes";
import { reportFailure } from "@/lib/observability/failure-report";
import { noteFailure } from "@/lib/observability/note-failure";

import { createRecoveryAuth, NO_STORE, overLimit, readRecoveryBody, refuse, type RecoveryAuth } from "./recovery-http";
import { newPasswordProblem, type RecoveryRefusal } from "./recovery-messages";

const passwordSchema = z.object({
  tokenHash: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/),
  password: z.string().max(1024),
  confirm: z.string().max(1024),
}).strict();

/** Auth's own word for a link that will not work again. Any other code is a fault to look into. */
const DEAD_LINK = "otp_expired";

/** Once the link is spent, the person needs a new one whatever went wrong, so only these are told apart. */
function refusalAfterLink(error: AuthFailure): RecoveryRefusal {
  if (error.code === "same_password") return "PASSWORD_SAME";
  if (error.code === "user_banned") return "ACCOUNT_BLOCKED";
  return error.code === "weak_password" ? "PASSWORD_WEAK" : "PASSWORD_UNCONFIRMED";
}

/** Written here, because the answer it comes with may be a success, which leaves no failure record. */
function recordLeftOpen(code: FailureCode, cause: AuthFailure): void {
  reportFailure({
    route: "/api/pilot/session/recovery/password", operation: "POST", status: 500,
    error: Object.assign(new Error("sessions left open", { cause }), { code }),
  });
}

/** Ends the link's own session after a save that did not work. */
async function closeLinkSession(token: string): Promise<void> {
  const leftOpen = await endOwnSession(token);
  if (leftOpen) recordLeftOpen("RECOVERY_SESSION_LEFT_OPEN", leftOpen);
}

/** Ends every session of the account. When Auth won't, the link's own is still ended by itself. */
async function signOutEverywhere(token: string): Promise<boolean> {
  const failure = await endSessions(token, "global").catch((thrown: AuthFailure) => thrown);
  if (failure === null) return true;
  const leftOpen = isSessionEnded(failure) ? null : await endOwnSession(token);
  recordLeftOpen(leftOpen ? "RECOVERY_SESSION_LEFT_OPEN" : "OTHER_SESSIONS_LEFT_OPEN", leftOpen ?? failure);
  return false;
}

/**
 * Sign out whoever else was signed in on this browser: the person at the keyboard may be a different one from the person
 * who was signed in on this tablet.
 */
async function signOutHere(): Promise<void> {
  try {
    const session = await pinSession();
    if ("user" in session) await endSessions(session.accessToken, "local");
  } catch { /* The password is changed already; what is left is to forget this session here. */ }
  await clearSessionCookies();
}

/**
 * Sets a new password from an emailed link, in one request. Opening the link's page calls nothing and the server keeps
 * nothing between steps: the link is spent here, the session it opens lives for this request alone and no cookie is set,
 * so a reset that is left has nothing to come back to.
 */
export async function recoveryPasswordRoute(request: Request, deps: { auth: () => RecoveryAuth } = { auth: createRecoveryAuth }): Promise<Response> {
  let token: string | undefined;
  try {
    if (!isSameOrigin(request)) return refuse("NOT_ALLOWED");
    // The switch closes both steps, so a link that was sent before it went off stops working too.
    if (!passwordResetOn()) return refuse("NOT_OFFERED");
    const body = await readRecoveryBody(request, passwordSchema, "REQUEST_INVALID");
    if ("response" in body) return body.response;
    const problem = newPasswordProblem(body.data.password, body.data.confirm);
    if (problem) return refuse(problem);
    const limited = overLimit(request, "password");
    if (limited) return limited;

    const { data, error } = await deps.auth().verifyOtp({ type: "recovery", token_hash: body.data.tokenHash });
    if (error) {
      noteFailure(error);
      const kind = classifyAuthError(error);
      if (kind === 429) return refuse("TOO_MANY");
      if (error.code === "user_banned") return refuse("ACCOUNT_BLOCKED");
      return refuse(kind !== 503 && (error.code === DEAD_LINK || isSessionEnded(error)) ? "LINK_INVALID" : "UNAVAILABLE");
    }
    if (!data.session) return refuse("LINK_INVALID");
    token = data.session.access_token;

    const failure = await setPassword(token, null, body.data.password);
    if (failure) {
      noteFailure(failure);
      await closeLinkSession(token);
      return refuse(refusalAfterLink(failure));
    }

    // The password is changed from here on, so nothing below may answer that it was not.
    const signedOut = await signOutEverywhere(token);
    const clearedHere = await signOutHere().then(() => true, (error: unknown) => { noteFailure(error); return false; });
    return Response.json({ changed: true, signedOut: signedOut && clearedHere }, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    if (token) await closeLinkSession(token);
    return refuse(token ? "PASSWORD_UNCONFIRMED" : "UNAVAILABLE");
  }
}
