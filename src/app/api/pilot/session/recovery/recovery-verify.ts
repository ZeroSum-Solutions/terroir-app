import { z } from "zod";

import { noteFailure } from "@/lib/observability/note-failure";

import { createRecoveryAuth, isAuthOutage, isAuthThrottle, isSameOrigin, NO_STORE, overLimit, readRecoveryBody, refuse, type RecoveryAuth } from "./recovery-http";
import { recoveryCookie } from "./recovery-session";

const verifySchema = z.object({ tokenHash: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/) }).strict();

/**
 * Spends the emailed token. Only the person's own Continue press reaches this: opening the
 * link renders a page and calls nothing, so a mail scanner that opens links spends nothing.
 */
export async function recoveryVerifyRoute(request: Request, deps: { auth: () => RecoveryAuth } = { auth: createRecoveryAuth }): Promise<Response> {
  try {
    if (!isSameOrigin(request)) return refuse("NOT_ALLOWED");
    const body = await readRecoveryBody(request, verifySchema, "LINK_INVALID");
    if ("response" in body) return body.response;
    const limited = overLimit(request, "verify");
    if (limited) return limited;
    const { data, error } = await deps.auth().verifyOtp({ type: "recovery", token_hash: body.data.tokenHash });
    if (error) {
      noteFailure(error);
      return refuse(isAuthThrottle(error) ? "TOO_MANY" : isAuthOutage(error) ? "UNAVAILABLE" : "LINK_INVALID");
    }
    if (!data.session || !data.user) return refuse("LINK_INVALID");
    return Response.json({ ready: true, email: data.user.email ?? null }, {
      headers: { ...NO_STORE, "Set-Cookie": recoveryCookie(data.session.access_token) },
    });
  } catch (error) {
    noteFailure(error);
    return refuse("UNAVAILABLE");
  }
}
