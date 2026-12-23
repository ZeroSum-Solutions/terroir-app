import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import { consumeAuthAttempt } from "@/lib/auth/attempt-rate-limit";
import { getAppOrigin } from "@/lib/auth/redirects";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { requireSupabasePublicConfig } from "@/lib/supabase/config";

import { RECOVERY_REFUSALS, type RecoveryRefusal } from "./recovery-messages";

export const NO_STORE = { "Cache-Control": "no-store" };
const BODY_LIMIT = 4096;

export type RecoveryAuth = Pick<SupabaseClient["auth"], "resetPasswordForEmail" | "verifyOtp" | "setSession" | "updateUser" | "signOut">;

/**
 * An Auth client that keeps nothing: no cookie, no stored session. It never sees the
 * browser's ordinary session. The implicit flow leaves no verifier behind, so the emailed
 * link works on a device other than the one that asked.
 */
export function createRecoveryAuth(): RecoveryAuth {
  const config = requireSupabasePublicConfig();
  return createClient(config.url, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: "implicit" },
  }).auth;
}

export function refuse(code: RecoveryRefusal, headers: Record<string, string> = {}): Response {
  const { status, message } = RECOVERY_REFUSALS[code];
  return Response.json({ code, message }, { status, headers: { ...NO_STORE, ...headers } });
}

/** The proxy checks this first; the route checks again so that it never depends on the proxy. */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && origin === getAppOrigin();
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

export type AuthFailure = { status?: number; code?: string; name?: string };

/** Auth could not be reached or could not say: nothing is known about the link or the password. */
export function isAuthOutage(error: AuthFailure): boolean {
  return error.status === 0 || error.status === 408 || (error.status ?? 0) >= 500
    || error.name === "AuthRetryableFetchError" || error.name === "AuthUnknownError"
    || error.code === "request_timeout" || error.code === "unexpected_failure";
}

export function isAuthThrottle(error: AuthFailure): boolean {
  return error.status === 429 || error.code === "over_request_rate_limit";
}
