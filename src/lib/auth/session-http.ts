import { getAppOrigin } from "@/lib/auth/redirects";

/** What Auth calls report. Their own words never reach a person or a response. */
export type AuthFailure = { status?: number; code?: string; name?: string };

/**
 * False, never an exception, when either origin is missing or unusable. "null" is what a sandboxed page sends, and
 * also the origin of an app address with an odd scheme, so it never counts as a match.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null || origin === "null") return false;
  try {
    return origin === getAppOrigin();
  } catch {
    return false;
  }
}

/** 429: Auth is throttling. 503: Auth gave no usable answer. 401: Auth answered and refused. */
export function classifyAuthError(error: AuthFailure | null): 429 | 503 | 401 {
  if (!error) return 401;
  if (error.status === 429 || error.code === "over_request_rate_limit") return 429;
  if (
    error.status === 0 ||
    (error.status !== undefined && error.status >= 500) ||
    error.status === 408 ||
    error.name === "AuthRetryableFetchError" ||
    error.name === "AuthUnknownError" ||
    error.code === "request_timeout" ||
    error.code === "hook_timeout" ||
    error.code === "hook_timeout_after_retry" ||
    error.code === "unexpected_failure"
  ) {
    return 503;
  }
  return 401;
}

const ENDED_CODES = new Set([
  "session_not_found", "session_expired", "user_not_found", "refresh_token_not_found", "refresh_token_already_used",
]);

/**
 * Auth's own word that a sign-in is over, and the only thing that may remove its cookie or count as signed out. A status
 * alone proves nothing, because anything in between can send one, and a refused access token may only have expired.
 */
export function isSessionEnded(error: AuthFailure): boolean {
  if (error.name === "AuthSessionMissingError") return true;
  const { status = 400, code } = error;
  return code !== undefined && ENDED_CODES.has(code) && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/** The code in an answer read without the Auth client. Older servers call it `error_code`, beside a number in `code`. */
export async function authAnswerCode(response: Response): Promise<string | undefined> {
  const answer = await response.json().catch(() => null) as { code?: unknown; error_code?: unknown } | null;
  return [answer?.code, answer?.error_code].find((value) => typeof value === "string") as string | undefined;
}

/** The signed-in person as Auth confirms them now, never as a cookie claims. */
export type VerifiedUser = { id: string; email?: string };
