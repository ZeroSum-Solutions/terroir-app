import { rateLimit } from "@/lib/api/rate-limit";
import {
  ACCOUNT_CHANGED, CURRENT_PASSWORD_WRONG, PASSWORD_OUTCOME_UNKNOWN, changePasswordRequestSchema, passwordProblem, type ChangePasswordRequest,
} from "@/lib/pilot/account-contract";
import { AUTH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS } from "@/lib/auth/attempt-rate-limit";
import { endSessions, pinSession, setPassword, type PinnedSession } from "@/lib/auth/pinned-session";
import { classifyAuthError, isSameOrigin, isSessionEnded, type AuthFailure } from "@/lib/auth/session-http";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import { reportFailure } from "@/lib/observability/failure-report";
import { noteFailure } from "@/lib/observability/note-failure";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";

const PASSWORD_BODY_LIMIT = 16384;
/** Guesses at one account's current password, from any address. Kept by this server process, like the sign-in limits. */
export const PASSWORD_GUESS_LIMIT = 10;
export const PASSWORD_GUESS_WINDOW_MS = 15 * 60_000;

const refuse = (code: string, message: string, status: number, headers: Record<string, string> = {}) =>
  Response.json({ code, message }, { status, headers: { ...NO_STORE, ...headers } });

const signedOut = () => refuse("SIGNED_OUT", "Your sign-in has ended, so nothing was changed. Sign in again.", 401);
const someoneElse = () => refuse(ACCOUNT_CHANGED, "Someone else is signed in on this device now, so nothing was changed.", 409);
const currentPasswordWrong = () => refuse(CURRENT_PASSWORD_WRONG, "Your current password isn't right, so nothing was changed. Try again.", 400);
/** A 503 names its cause for the failure record, before any clean-up call can hide it. */
function nothingChanged(cause: unknown): Response {
  noteFailure(cause);
  return refuse("PASSWORD_UNAVAILABLE", "We couldn't check your password right now. Nothing was changed. Try again in a moment.", 503);
}
function outcomeUnknown(cause: unknown): Response {
  noteFailure(cause);
  return refuse("PASSWORD_OUTCOME_UNKNOWN", PASSWORD_OUTCOME_UNKNOWN, 503);
}
function tooMany(retryAfterSeconds?: number): Response {
  const minutes = Math.ceil((retryAfterSeconds ?? 60) / 60);
  return refuse(
    "TOO_MANY_ATTEMPTS", `Too many attempts, so nothing was changed. Wait ${minutes === 1 ? "a minute" : `${minutes} minutes`}, then try again.`, 429,
    retryAfterSeconds === undefined ? {} : { "Retry-After": String(retryAfterSeconds) },
  );
}

/**
 * GET /api/pilot/account: the signed-in account's id and email, and nothing else about it. Every pilot page asks this,
 * so a failed renewal must not cost the person their sign-in: the pinned read leaves the cookie alone.
 */
export async function accountResponse(): Promise<Response> {
  try {
    const session = await pinSession();
    if (!("user" in session)) {
      if (session.ended) return pilotJson("Sign in again to continue.", 401);
      noteFailure(session.error);
      return pilotJson("We can't show who is signed in right now.", 503);
    }
    return Response.json({ accountId: session.user.id, email: session.user.email || null }, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("We can't show who is signed in right now.", 503);
  }
}

/**
 * POST /api/pilot/account/password: replaces the signed-in person's own password, then signs out their other devices.
 * The account comes from the session, which is read once: the person Auth names for that token is the person whose
 * password is checked, changed and signed out elsewhere, all with that same token. The form's account id can only stop
 * the change, never choose who it is for. No answer repeats what was typed or what Auth said.
 */
export async function changePasswordResponse(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return refuse("NOT_ALLOWED", "Request not allowed.", 403);
  try {
    const input = await readInput(request);
    if (input instanceof Response) return input;

    const session = await pinSession();
    if (!("user" in session)) return session.ended ? signedOut() : nothingChanged(session.error);
    const { user } = session;
    if (user.id !== input.accountId) return someoneElse();
    if (!user.email) return refuse("NO_EMAIL", "This account has no email address, so its password can't be changed here.", 409);

    // Counted for the account Auth just named and apart from sign-ins: a stranger's tries from the same network can't use
    // it up, and changes here can't stop anyone signing in.
    const burst = rateLimit(user.id, AUTH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS, Date.now(), "password-burst");
    if (!burst.ok) return tooMany(burst.retryAfterSeconds);
    const guess = rateLimit(user.id, PASSWORD_GUESS_LIMIT, PASSWORD_GUESS_WINDOW_MS, Date.now(), "password-guess");
    if (!guess.ok) return tooMany(guess.retryAfterSeconds);

    const check = await checkCurrentPassword({ id: user.id, email: user.email }, input.currentPassword);
    const { answer, othersEnded } = check.refused ? { answer: check.refused, othersEnded: false } : await replacePassword(session, input);
    if (check.leftOpen && !othersEnded) recordLeftOpen(check.leftOpen);
    return answer;
  } catch (error) {
    return nothingChanged(error);
  }
}

async function readInput(request: Request): Promise<ChangePasswordRequest | Response> {
  let body: unknown;
  try {
    body = await readPilotJson(request, PASSWORD_BODY_LIMIT);
  } catch (error) {
    if (error instanceof PilotBodyError && error.reason === "timeout") {
      return refuse("REQUEST_TIMEOUT", "The request didn't finish sending, so nothing was changed. Try again.", 408);
    }
    if (error instanceof PilotBodyError && error.reason === "too_large") {
      return refuse("REQUEST_TOO_LARGE", "That is too long, so nothing was changed. Use a shorter password.", 413);
    }
    return refuse("REQUEST_INVALID", "Fill in all three passwords, then try again.", 400);
  }
  const parsed = changePasswordRequestSchema.safeParse(body);
  if (!parsed.success) return refuse("REQUEST_INVALID", "Fill in all three passwords, then try again.", 400);
  const problem = passwordProblem(parsed.data);
  return problem ? refuse("NEW_PASSWORD_REFUSED", problem, 400) : parsed.data;
}

/** `refused` is null when the password belongs to this exact account. `leftOpen` is why the check's own session wouldn't end. */
type Check = { refused: Response | null; leftOpen: AuthFailure | null };

async function checkCurrentPassword(user: { id: string; email: string }, password: string): Promise<Check> {
  const { data, error } = await createStatelessAuthClient().auth.signInWithPassword({ email: user.email, password });
  if (error) {
    const refuseWith = (refused: Response): Check => ({ refused, leftOpen: null });
    if (classifyAuthError(error) === 429) return refuseWith(tooMany());
    // Only Auth's own "wrong email or password" says the password is wrong. A 400 is how older servers say it.
    if (error.code === "invalid_credentials" || (error.status === 400 && !error.code)) {
      return refuseWith(currentPasswordWrong());
    }
    return refuseWith(nothingChanged(error));
  }
  const leftOpen = await endCheckSession(data.session.access_token);
  return { refused: data.user.id === user.id ? null : signedOut(), leftOpen };
}

/**
 * The check opened a session of its own, which nobody holds once this request is over. It is asked to end twice at
 * most. If both fail it stays open at Auth, unless signing out the other devices, after a change that worked, ends it.
 */
async function endCheckSession(accessToken: string): Promise<AuthFailure | null> {
  let error: AuthFailure | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    error = await endSessions(accessToken, "local").catch((thrown: AuthFailure) => thrown);
    if (error === null || isSessionEnded(error)) return null;
  }
  return error;
}

/** Written here, because most answers it can come with leave no failure record. */
function recordLeftOpen(cause: AuthFailure): void {
  reportFailure({
    route: "/api/pilot/account/password", operation: "POST", status: 500,
    error: Object.assign(new Error("check session left open", { cause }), { code: "CHECK_SESSION_LEFT_OPEN" }),
  });
}

async function replacePassword({ accessToken }: PinnedSession, input: ChangePasswordRequest): Promise<{ answer: Response; othersEnded: boolean }> {
  let error: AuthFailure | null;
  try {
    error = await setPassword(accessToken, input.currentPassword, input.newPassword);
  } catch (thrown) {
    return { answer: outcomeUnknown(thrown), othersEnded: false };
  }
  if (error) return { answer: updateRefusal(error), othersEnded: false };
  // The password did change, so a failure here is told and does not undo that.
  const otherDevicesSignedOut = await endSessions(accessToken, "others").then((failure) => failure === null, () => false);
  return { answer: Response.json({ changed: true, otherDevicesSignedOut }, { headers: NO_STORE }), othersEnded: otherDevicesSignedOut };
}

function updateRefusal(error: AuthFailure): Response {
  const kind = classifyAuthError(error);
  if (kind === 429) return tooMany();
  if (kind === 503) return outcomeUnknown(error);
  if (error.code === "same_password") return refuse("NEW_PASSWORD_REFUSED", "Choose a new password that is different from your current one.", 400);
  if (error.code === "weak_password") return refuse("NEW_PASSWORD_REFUSED", "That new password is too easy to guess. Choose a longer or less common one.", 400);
  // The password was right a moment ago, so it changed in between.
  if (error.code === "current_password_invalid" || error.code === "current_password_required") return currentPasswordWrong();
  if (error.code === "reauthentication_needed") return refuse("SIGN_IN_AGAIN", "You signed in too long ago to change your password, so nothing was changed. Sign out, sign in again, then try once more.", 409);
  if (isSessionEnded(error)) return signedOut();
  // Without a code it isn't Auth's own refusal: something in between answered, and Auth may have made the change.
  if (error.code === undefined) return outcomeUnknown(error);
  // Auth refused the person or the request, not the new password.
  if (error.status !== 400 && error.status !== 422) return nothingChanged(error);
  return refuse("NEW_PASSWORD_REFUSED", "That new password wasn't accepted, so nothing was changed. Choose a different one.", 400);
}
