import {
  CURRENT_PASSWORD_WRONG, PASSWORD_OUTCOME_UNKNOWN, changePasswordRequestSchema, passwordProblem, type ChangePasswordRequest,
} from "@/lib/pilot/account-contract";
import { consumeAuthAttempt } from "@/lib/auth/attempt-rate-limit";
import { classifyAuthError, isSameOrigin, readVerifiedUser, type AuthFailure } from "@/lib/auth/session-http";
import { PilotBodyError, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";
import { createClient } from "@/lib/supabase/server";
import { createPasswordCheckClient } from "./password-check-client";

const PASSWORD_BODY_LIMIT = 16384;

const refuse = (code: string, message: string, status: number, headers: Record<string, string> = {}) =>
  Response.json({ code, message }, { status, headers: { ...NO_STORE, ...headers } });

const signedOut = () => refuse("SIGNED_OUT", "Your sign-in has ended, so nothing was changed. Sign in again.", 401);
const nothingChanged = () => refuse("PASSWORD_UNAVAILABLE", "We couldn't check your password right now. Nothing was changed. Try again in a moment.", 503);
const outcomeUnknown = () => refuse("PASSWORD_OUTCOME_UNKNOWN", PASSWORD_OUTCOME_UNKNOWN, 503);
const tooMany = (retryAfterSeconds?: number) => refuse(
  "TOO_MANY_ATTEMPTS", "Too many attempts, so nothing was changed. Wait a minute, then try again.", 429,
  retryAfterSeconds === undefined ? {} : { "Retry-After": String(retryAfterSeconds) },
);

/** GET /api/pilot/account: the signed-in account's id and email, and nothing else about it. */
export async function accountResponse(): Promise<Response> {
  try {
    const verified = await readVerifiedUser(await createClient());
    if ("status" in verified) {
      return verified.status === 401
        ? pilotJson("Sign in again to continue.", 401)
        : pilotJson("We can't show who is signed in right now.", 503);
    }
    return Response.json({ accountId: verified.user.id, email: verified.user.email || null }, { headers: NO_STORE });
  } catch {
    return pilotJson("We can't show who is signed in right now.", 503);
  }
}

/**
 * POST /api/pilot/account/password: replaces the signed-in person's own password, then signs out their other devices.
 * The account comes from the verified session, never from the body, and the current password is checked for that
 * account before anything changes. No answer repeats what was typed or what Auth said.
 */
export async function changePasswordResponse(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return refuse("NOT_ALLOWED", "Request not allowed.", 403);
  try {
    const session = await createClient();
    const verified = await readVerifiedUser(session);
    if ("status" in verified) return verified.status === 401 ? signedOut() : nothingChanged();
    const { user } = verified;
    if (!user.email) return refuse("NO_EMAIL", "This account has no email address, so its password can't be changed here.", 409);

    const input = await readInput(request);
    if (input instanceof Response) return input;

    const attempt = consumeAuthAttempt(request.headers);
    if (!attempt.ok) return tooMany(attempt.retryAfterSeconds);

    const refused = await checkCurrentPassword({ id: user.id, email: user.email }, input.currentPassword);
    if (refused) return refused;

    return await replacePassword(session, input.newPassword);
  } catch {
    return nothingChanged();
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

/** Null when the password belongs to this exact account. */
async function checkCurrentPassword(user: { id: string; email: string }, password: string): Promise<Response | null> {
  const checker = createPasswordCheckClient();
  const { data, error } = await checker.auth.signInWithPassword({ email: user.email, password });
  if (error) {
    if (classifyAuthError(error) === 429) return tooMany();
    // Only Auth's own "wrong email or password" says the password is wrong. A 400 is how older servers say it.
    if (error.code === "invalid_credentials" || (error.status === 400 && !error.code)) {
      return refuse(CURRENT_PASSWORD_WRONG, "Your current password isn't right, so nothing was changed. Try again.", 400);
    }
    return nothingChanged();
  }
  // The check opened a session of its own. If ending it fails here, signing out the other devices ends it too.
  await checker.auth.signOut({ scope: "local" }).catch(() => undefined);
  return data.user?.id === user.id ? null : signedOut();
}

type PasswordSession = {
  auth: {
    updateUser(attributes: { password: string }): Promise<{ error: AuthFailure | null }>;
    signOut(options: { scope: "others" }): Promise<{ error: AuthFailure | null }>;
  };
};

async function replacePassword(session: PasswordSession, password: string): Promise<Response> {
  let error: AuthFailure | null;
  try {
    ({ error } = await session.auth.updateUser({ password }));
  } catch {
    return outcomeUnknown();
  }
  if (error) return updateRefusal(error);

  let otherDevicesSignedOut = false;
  try {
    otherDevicesSignedOut = (await session.auth.signOut({ scope: "others" })).error === null;
  } catch { /* The password did change; the answer says the other devices may still be signed in. */ }
  return Response.json({ changed: true, otherDevicesSignedOut }, { headers: NO_STORE });
}

function updateRefusal(error: AuthFailure): Response {
  const kind = classifyAuthError(error);
  if (kind === 429) return tooMany();
  if (kind === 503) return outcomeUnknown();
  if (error.code === "same_password") return refuse("NEW_PASSWORD_REFUSED", "Choose a new password that is different from your current one.", 400);
  if (error.code === "weak_password") return refuse("NEW_PASSWORD_REFUSED", "That new password is too easy to guess. Choose a longer or less common one.", 400);
  if (error.code === "reauthentication_needed") return refuse("SIGN_IN_AGAIN", "You signed in too long ago to change your password, so nothing was changed. Sign out, sign in again, then try once more.", 409);
  if (error.status === 401 || error.status === 403 || error.status === 404 || error.name === "AuthSessionMissingError") return signedOut();
  return refuse("NEW_PASSWORD_REFUSED", "That new password wasn't accepted, so nothing was changed. Choose a different one.", 400);
}
