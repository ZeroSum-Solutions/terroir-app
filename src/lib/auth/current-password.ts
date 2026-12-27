import { rateLimit } from "@/lib/api/rate-limit";
import { AUTH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS } from "@/lib/auth/attempt-rate-limit";
import { endOwnSession } from "@/lib/auth/pinned-session";
import { classifyAuthError, type AuthFailure } from "@/lib/auth/session-http";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import { reportFailure } from "@/lib/observability/failure-report";

/** Guesses at one account's current password, from any address. Kept by this server process, like the sign-in limits. */
export const PASSWORD_GUESS_LIMIT = 10;
export const PASSWORD_GUESS_WINDOW_MS = 15 * 60_000;

/**
 * What came of a check. Only `refused: null` says that the password belongs to this exact account. `leftOpen` is why the
 * check's own session wouldn't end: the caller passes it to `recordLeftOpen`, unless it ends the account's sessions itself.
 */
export type PasswordCheck = { leftOpen: AuthFailure | null } & (
  | { refused: null }
  /** The password wasn't tried, or Auth didn't look at it. */
  | { refused: "too_many"; retryAfterSeconds?: number }
  | { refused: "wrong" }
  /** The email and password open another account, so this person's sign-in is over. */
  | { refused: "someone_else" }
  /** Auth didn't say. */
  | { refused: "unavailable"; cause: unknown }
);

/**
 * Checks the current password of the person Auth just named, before a step that a borrowed device must not be enough for.
 * Every such step asks here, so their guesses count together. It never touches the request's cookie.
 */
export async function checkCurrentPassword(user: { id: string; email: string }, password: string): Promise<PasswordCheck> {
  // Counted for the account Auth just named and apart from sign-ins: a stranger's tries from the same network can't use
  // it up, and tries here can't stop anyone signing in.
  const burst = rateLimit(user.id, AUTH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS, Date.now(), "password-burst");
  if (!burst.ok) return { refused: "too_many", retryAfterSeconds: burst.retryAfterSeconds, leftOpen: null };
  const guess = rateLimit(user.id, PASSWORD_GUESS_LIMIT, PASSWORD_GUESS_WINDOW_MS, Date.now(), "password-guess");
  if (!guess.ok) return { refused: "too_many", retryAfterSeconds: guess.retryAfterSeconds, leftOpen: null };

  const { data, error } = await createStatelessAuthClient().auth.signInWithPassword({ email: user.email, password });
  if (error) {
    const kind = classifyAuthError(error);
    if (kind === 429) return { refused: "too_many", leftOpen: null };
    if (kind === 503) return { refused: "unavailable", cause: error, leftOpen: null };
    // Only Auth's own "wrong email or password" says the password is wrong. A 400 is how older servers say it.
    if (error.code === "invalid_credentials" || (error.status === 400 && !error.code)) return { refused: "wrong", leftOpen: null };
    return { refused: "unavailable", cause: error, leftOpen: null };
  }
  const leftOpen = await endOwnSession(data.session.access_token);
  return { refused: data.user.id === user.id ? null : "someone_else", leftOpen };
}

/** Written here, because most answers it can come with leave no failure record. */
export function recordLeftOpen(route: string, cause: AuthFailure): void {
  reportFailure({
    route, operation: "POST", status: 500,
    error: Object.assign(new Error("check session left open", { cause }), { code: "CHECK_SESSION_LEFT_OPEN" }),
  });
}
