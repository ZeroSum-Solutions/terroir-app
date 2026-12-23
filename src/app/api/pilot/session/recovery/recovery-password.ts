import { z } from "zod";

import { clearSessionCookies, endSessions, pinSession, setPassword } from "@/lib/auth/pinned-session";
import { classifyAuthError, isSameOrigin, isSessionEnded, type AuthFailure } from "@/lib/auth/session-http";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import { noteFailure } from "@/lib/observability/note-failure";

import { NO_STORE, overLimit, readRecoveryBody, refuse } from "./recovery-http";
import { newPasswordProblem, type RecoveryRefusal } from "./recovery-messages";
import { clearedRecoveryCookie, isFreshRecoveryToken, readRecoveryToken } from "./recovery-session";

const passwordSchema = z.object({ password: z.string().max(1024), confirm: z.string().max(1024) }).strict();

/** Beside the codes for an ended session: this token, or this account, will not work again. */
const DEAD_RESET: ReadonlySet<string | undefined> = new Set(["bad_jwt", "user_banned"]);

/**
 * `unclear` is the answer when Auth gave none of its own: a refusal without a code came from something in between. A
 * code that is not listed is Auth's answer, so nothing changed, but it is a fault to look into and not a dead link.
 */
function refusalFor(error: AuthFailure, unclear: RecoveryRefusal): RecoveryRefusal {
  const kind = classifyAuthError(error);
  if (kind === 429) return "TOO_MANY";
  if (kind === 503) return unclear;
  if (error.code === "same_password") return "PASSWORD_SAME";
  if (error.code === "weak_password") return "PASSWORD_WEAK";
  if (DEAD_RESET.has(error.code) || isSessionEnded(error)) return "LINK_INVALID";
  return error.code === undefined ? unclear : "UNAVAILABLE";
}

/** A link that no longer works takes its cookie with it; every other refusal leaves the person able to try again. */
function refuseChange(code: RecoveryRefusal): Response {
  return refuse(code, code === "LINK_INVALID" || code === "LINK_REQUIRED" ? { "Set-Cookie": clearedRecoveryCookie() } : {});
}

/**
 * Signs this browser out as sign-out does, except that the cookies go whatever Auth answers. The
 * session may belong to someone else who used the same tablet.
 */
async function signOutHere(): Promise<void> {
  try {
    const session = await pinSession();
    if ("user" in session) await endSessions(session.accessToken, "local");
  } catch { /* The password is changed already; what is left is to forget this session here. */ }
  await clearSessionCookies();
}

/**
 * Sets a new password without the old one. The only way in is the recovery cookie written by
 * the verify route; the ordinary session cookies on the request are never read for it. Every
 * step sends that one token, and nothing here can renew it or trade it for another session.
 */
export async function recoveryPasswordRoute(request: Request): Promise<Response> {
  let sent = false;
  try {
    if (!isSameOrigin(request)) return refuse("NOT_ALLOWED");
    const token = readRecoveryToken(request);
    if (!token || !isFreshRecoveryToken(token)) return refuseChange("LINK_REQUIRED");
    const body = await readRecoveryBody(request, passwordSchema, "REQUEST_INVALID");
    if ("response" in body) return body.response;
    const problem = newPasswordProblem(body.data.password, body.data.confirm);
    if (problem) return refuse(problem);
    const limited = overLimit(request, "password");
    if (limited) return limited;

    // Auth checks this exact token here, before anything is sent that could change the password.
    const owner = await createStatelessAuthClient().auth.getUser(token);
    if (owner.error) {
      noteFailure(owner.error);
      return refuseChange(refusalFor(owner.error, "UNAVAILABLE"));
    }
    sent = true;
    const failure = await setPassword(token, null, body.data.password);
    if (failure) {
      noteFailure(failure);
      return refuseChange(refusalFor(failure, "PASSWORD_UNCONFIRMED"));
    }

    // The password is changed from here on, so nothing below may answer that it was not.
    const signedOut = await endSessions(token, "global").then((error) => error === null, () => false);
    await signOutHere().catch(() => undefined);
    return Response.json({ changed: true, signedOut }, { headers: { ...NO_STORE, "Set-Cookie": clearedRecoveryCookie() } });
  } catch (error) {
    noteFailure(error);
    return refuse(sent ? "PASSWORD_UNCONFIRMED" : "UNAVAILABLE");
  }
}
