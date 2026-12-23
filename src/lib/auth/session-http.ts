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

export type VerifiedUser = { id: string; email?: string };
type UserReader = { auth: { getUser(): Promise<{ data: { user: VerifiedUser | null }; error: AuthFailure | null }> } };

/** The signed-in person as Auth confirms them now, never as a cookie claims. 401: signed out. 503: Auth could not say. */
export async function readVerifiedUser(client: UserReader): Promise<{ user: VerifiedUser } | { status: 401 | 503; error: AuthFailure | null }> {
  const { data, error } = await client.auth.getUser();
  if (!error && data.user) return { user: data.user };
  return { status: classifyAuthError(error) === 401 ? 401 : 503, error };
}
