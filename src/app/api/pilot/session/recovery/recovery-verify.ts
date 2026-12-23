import { z } from "zod";

import { classifyAuthError, isSameOrigin } from "@/lib/auth/session-http";
import { noteFailure } from "@/lib/observability/note-failure";

import { createRecoveryAuth, NO_STORE, overLimit, readRecoveryBody, refuse, type RecoveryAuth } from "./recovery-http";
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
      const kind = classifyAuthError(error);
      // Without a code it isn't Auth's own refusal, so the link may still be good.
      return refuse(kind === 429 ? "TOO_MANY" : kind === 503 || error.code === undefined ? "UNAVAILABLE" : "LINK_INVALID");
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
