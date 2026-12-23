import { z } from "zod";

import { noteFailure } from "@/lib/observability/note-failure";

import { endBrowserSession, expiredSessionCookies } from "./browser-session";
import { createRecoveryAuth, isAuthOutage, isAuthThrottle, isSameOrigin, NO_STORE, overLimit, readRecoveryBody, refuse, type AuthFailure, type RecoveryAuth } from "./recovery-http";
import { newPasswordProblem, type RecoveryRefusal } from "./recovery-messages";
import { clearedRecoveryCookie, isFreshRecoveryToken, readRecoveryToken } from "./recovery-session";

const passwordSchema = z.object({ password: z.string().max(1024), confirm: z.string().max(1024) }).strict();

type Deps = { auth: () => RecoveryAuth; signOutHere: () => Promise<void> };

function changeRefusal(error: AuthFailure): RecoveryRefusal {
  if (isAuthThrottle(error)) return "TOO_MANY";
  if (isAuthOutage(error)) return "PASSWORD_UNCONFIRMED";
  if (error.code === "same_password") return "PASSWORD_SAME";
  if (error.code === "weak_password" || error.name === "AuthWeakPasswordError") return "PASSWORD_WEAK";
  return "LINK_INVALID";
}

/** A link that no longer works takes its cookie with it; every other refusal leaves the person able to try again. */
function refuseChange(code: RecoveryRefusal): Response {
  return refuse(code, code === "LINK_INVALID" || code === "LINK_REQUIRED" ? { "Set-Cookie": clearedRecoveryCookie() } : {});
}

/** Handed to the Auth client where it wants a refresh token. It is not one, so no renewal can ever succeed. */
const NO_REFRESH_TOKEN = "none";

/**
 * Sets a new password without the old one. The only way in is the recovery cookie written by
 * the verify route; the ordinary session cookies on the request are never read for it.
 */
export async function recoveryPasswordRoute(request: Request, deps: Deps = { auth: createRecoveryAuth, signOutHere: endBrowserSession }): Promise<Response> {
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

    // Auth checks this exact token here. Any other session, however it came about, is refused.
    const auth = deps.auth();
    const opened = await auth.setSession({ access_token: token, refresh_token: NO_REFRESH_TOKEN });
    if (opened.error) {
      noteFailure(opened.error);
      return refuseChange(isAuthOutage(opened.error) ? "UNAVAILABLE" : changeRefusal(opened.error));
    }
    if (opened.data.session?.access_token !== token) return refuseChange("LINK_INVALID");
    sent = true;
    const changed = await auth.updateUser({ password: body.data.password });
    if (changed.error) {
      noteFailure(changed.error);
      return refuseChange(changeRefusal(changed.error));
    }

    // The password is changed from here on, so nothing below may answer that it was not.
    const signedOut = await auth.signOut({ scope: "global" }).then(({ error }) => !error, () => false);
    await deps.signOutHere().catch(() => undefined);
    const response = Response.json({ changed: true, signedOut }, { headers: NO_STORE });
    for (const cookie of [clearedRecoveryCookie(), ...expiredSessionCookies(request)]) response.headers.append("Set-Cookie", cookie);
    return response;
  } catch (error) {
    noteFailure(error);
    return refuse(sent ? "PASSWORD_UNCONFIRMED" : "UNAVAILABLE");
  }
}
