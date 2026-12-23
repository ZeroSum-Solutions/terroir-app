import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import { consumeAuthAttempt } from "@/lib/auth/attempt-rate-limit";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";

import { RECOVERY_REFUSALS, type RecoveryRefusal } from "./recovery-messages";

export const NO_STORE = { "Cache-Control": "no-store" };
const BODY_LIMIT = 4096;

export type RecoveryAuth = Pick<SupabaseClient["auth"], "resetPasswordForEmail" | "verifyOtp">;

/**
 * The shared Auth client that keeps nothing. It never sees the browser's ordinary session, and
 * asking for a link leaves no verifier behind, so the link works on another device than the one
 * that asked.
 */
export function createRecoveryAuth(): RecoveryAuth {
  return createStatelessAuthClient().auth;
}

export function refuse(code: RecoveryRefusal, headers: Record<string, string> = {}): Response {
  const { status, message } = RECOVERY_REFUSALS[code];
  return Response.json({ code, message }, { status, headers: { ...NO_STORE, ...headers } });
}

/** The parsed body, or the refusal to send. `invalid` names the answer for a body that does not parse. */
export async function readRecoveryBody<T>(request: Request, schema: z.ZodType<T>, invalid: RecoveryRefusal): Promise<{ data: T } | { response: Response }> {
  try {
    const parsed = schema.safeParse(await readPilotJson(request, BODY_LIMIT));
    return parsed.success ? { data: parsed.data } : { response: refuse(invalid) };
  } catch (error) {
    if (error instanceof PilotBodyError) return { response: refuse("REQUEST_INVALID") };
    throw error;
  }
}

/** The sign-in limiter with one allowance for each step, so one ordinary reset cannot use up another step or sign-in. */
export function overLimit(request: Request, step: "request" | "verify" | "password"): Response | null {
  const attempt = consumeAuthAttempt(request.headers, `recovery-${step}`);
  return attempt.ok ? null : refuse("TOO_MANY", { "Retry-After": String(attempt.retryAfterSeconds) });
}
