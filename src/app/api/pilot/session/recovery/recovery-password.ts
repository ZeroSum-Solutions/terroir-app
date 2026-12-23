import { z } from "zod";

import { createClient } from "@/lib/supabase/server";

import { createRecoveryAuth, isAuthOutage, isAuthThrottle, isSameOrigin, NO_STORE, overLimit, readRecoveryBody, refuse, type AuthFailure, type RecoveryAuth } from "./recovery-http";
import { newPasswordProblem, type RecoveryRefusal } from "./recovery-messages";
import { clearedRecoveryCookie, isFreshRecoveryToken, readRecoverySession } from "./recovery-session";

const passwordSchema = z.object({ password: z.string().max(1024), confirm: z.string().max(1024) }).strict();

type Deps = { auth: () => RecoveryAuth; signOutHere: () => Promise<void> };

/** Drops whatever ordinary session this browser holds; the person signs in again with the new password. */
async function signOutThisBrowser(): Promise<void> {
  await (await createClient()).auth.signOut({ scope: "local" });
}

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

/**
 * Sets a new password without the old one. The only way in is the recovery cookie written by
 * the verify route; the ordinary session cookies on the request are never read for it.
 */
export async function recoveryPasswordRoute(request: Request, deps: Deps = { auth: createRecoveryAuth, signOutHere: signOutThisBrowser }): Promise<Response> {
  try {
    if (!isSameOrigin(request)) return refuse("NOT_ALLOWED");
    const recovery = readRecoverySession(request);
    if (!recovery || !isFreshRecoveryToken(recovery.accessToken)) return refuseChange("LINK_REQUIRED");
    const body = await readRecoveryBody(request, passwordSchema, "REQUEST_INVALID");
    if ("response" in body) return body.response;
    const problem = newPasswordProblem(body.data.password, body.data.confirm);
    if (problem) return refuse(problem);
    const limited = overLimit(request);
    if (limited) return limited;

    const auth = deps.auth();
    const opened = await auth.setSession({ access_token: recovery.accessToken, refresh_token: recovery.refreshToken });
    if (opened.error || !opened.data.session) return refuseChange(opened.error ? changeRefusal(opened.error) : "LINK_INVALID");
    const changed = await auth.updateUser({ password: body.data.password });
    if (changed.error) return refuseChange(changeRefusal(changed.error));

    // The password is changed from here on, so nothing below may answer that it was not.
    const signedOut = await auth.signOut({ scope: "global" }).then(({ error }) => !error, () => false);
    // Best effort: a session left in this browser is replaced by the sign-in that follows.
    await deps.signOutHere().catch(() => undefined);
    return Response.json({ changed: true, signedOut }, { headers: { ...NO_STORE, "Set-Cookie": clearedRecoveryCookie() } });
  } catch {
    return refuse("PASSWORD_UNCONFIRMED");
  }
}
