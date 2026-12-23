import { after } from "next/server";
import { z } from "zod";

import { isSameOrigin, type AuthFailure } from "@/lib/auth/session-http";
import { passwordResetOn } from "@/lib/auth/password-reset-switch";
import { noteFailure } from "@/lib/observability/note-failure";

import { createRecoveryAuth, NO_STORE, overLimit, readRecoveryBody, refuse, type RecoveryAuth } from "./recovery-http";

const requestSchema = z.object({ email: z.string().trim().toLowerCase().max(320).pipe(z.email()) }).strict();

type Deps = { auth: () => RecoveryAuth; later: (work: () => Promise<void>) => void };

/** Only the operator's log learns that a message was not sent, and it never names the address. */
async function sendRecoveryEmail(auth: RecoveryAuth, email: string): Promise<void> {
  let failure: AuthFailure | null;
  try {
    failure = (await auth.resetPasswordForEmail(email)).error;
  } catch {
    failure = { code: "request_failed" };
  }
  if (failure) console.error("A password reset email was not sent.", { status: failure.status ?? null, code: failure.code ?? null });
}

/**
 * Asks Auth to email a reset link. The answer is sent before Auth is asked, so neither its
 * words nor its timing say whether the address has an account.
 */
export async function recoveryRequestRoute(request: Request, deps: Deps = { auth: createRecoveryAuth, later: after }): Promise<Response> {
  try {
    if (!isSameOrigin(request)) return refuse("NOT_ALLOWED");
    if (!passwordResetOn()) return refuse("NOT_OFFERED");
    const body = await readRecoveryBody(request, requestSchema, "EMAIL_INVALID");
    if ("response" in body) return body.response;
    const limited = overLimit(request, "request");
    if (limited) return limited;
    const auth = deps.auth();
    deps.later(() => sendRecoveryEmail(auth, body.data.email));
    return Response.json({ accepted: true }, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return refuse("UNAVAILABLE");
  }
}
