import { after } from "next/server";
import { z } from "zod";

import { mayMailRecovery } from "@/lib/auth/attempt-rate-limit";
import { isSameOrigin } from "@/lib/auth/session-http";
import { passwordResetOn } from "@/lib/auth/password-reset-switch";
import { reportFailure } from "@/lib/observability/failure-report";
import { noteFailure } from "@/lib/observability/note-failure";

import { createRecoveryAuth, NO_STORE, overLimit, readRecoveryBody, refuse, type RecoveryAuth } from "./recovery-http";

const requestSchema = z.object({ email: z.string().trim().toLowerCase().max(320).pipe(z.email()) }).strict();

type Deps = { auth: () => RecoveryAuth; later: (work: () => Promise<void>) => void };

/** Only the failure record learns that a message was not sent, and it never names the address. */
async function sendRecoveryEmail(auth: RecoveryAuth, email: string): Promise<void> {
  const error = await auth.resetPasswordForEmail(email).then((answer) => answer.error, (thrown: unknown) => thrown ?? new Error("no answer"));
  if (!error) return;
  const { status } = error as { status?: unknown };
  // The person has their answer already, so no response will carry this failure.
  reportFailure({ route: "/api/pilot/session/recovery", operation: "POST", status: 500, error, fallbackCode: `HTTP_${status}` });
}

/**
 * Asks Auth to email a reset link. The answer is sent before Auth is asked, so neither its
 * words nor its timing say whether the address has an account. An address that was mailed
 * enough lately gets the same answer and no email.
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
    if (mayMailRecovery(body.data.email)) deps.later(() => sendRecoveryEmail(auth, body.data.email));
    return Response.json({ accepted: true }, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return refuse("UNAVAILABLE");
  }
}
