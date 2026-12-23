import { readPilotJson, pilotBodyResponse } from "@/lib/pilot/request-body";
import { z } from "zod";

import { consumeSignInAttempt, rememberSignIn } from "@/lib/auth/attempt-rate-limit";
import { clearSessionCookies, endSessions, pinSession } from "@/lib/auth/pinned-session";
import { classifyAuthError, isSameOrigin, isSessionEnded } from "@/lib/auth/session-http";
import { createVerifiedSessionClient } from "@/lib/supabase/server";
import { noteFailure } from "@/lib/observability/note-failure";
import { closeAbandonedRecovery } from "./recovery/recovery-end";

const credentialsSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(1024),
}).strict();

const accountId = z.string().min(1).max(64);
const signOutSchema = z.union([
  z.object({ scope: z.undefined().optional(), account: accountId.optional() }).strict(),
  z.object({ scope: z.literal("everywhere"), account: accountId }).strict(),
]);

const NO_STORE = { "Cache-Control": "no-store" };

function json(message: string, status: number, headers: Record<string, string> = {}): Response {
  return Response.json({ message }, { status, headers: { ...NO_STORE, ...headers } });
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return json("Request not allowed.", 403);

  let input: z.infer<typeof credentialsSchema>;
  try {
    input = credentialsSchema.parse(await readPilotJson(request, 16384));
  } catch (error) {
    return pilotBodyResponse(error) ?? json("Enter a valid email and password.", 400);
  }

  const attempt = consumeSignInAttempt(request.headers, input.email);
  if (!attempt.ok) {
    return Response.json({ message: "Too many sign-in attempts. Try again shortly." }, {
      status: 429,
      headers: { ...NO_STORE, "Retry-After": String(attempt.retryAfterSeconds) },
    });
  }

  try {
    const session = await createVerifiedSessionClient();
    const supabase = session.client;
    const signedIn = await supabase.auth.signInWithPassword(input);
    if (signedIn.error || !signedIn.data.user) {
      const status = classifyAuthError(signedIn.error);
      if (status === 429) return json("Too many sign-in attempts. Try again shortly.", 429);
      if (status === 503) { noteFailure(signedIn.error); return json("Sign-in is temporarily unavailable.", 503); }
      return json("Email or password was not recognized.", 401);
    }
    const verified = await supabase.auth.getUser();
    if (verified.error || verified.data.user?.id !== signedIn.data.user.id) {
      noteFailure(verified.error);
      await supabase.auth.signOut({ scope: "local" });
      const unavailable = verified.error?.status === 0 || (verified.error?.status ?? 0) >= 500;
      return json(unavailable ? "Sign-in is temporarily unavailable." : "Email or password was not recognized.", unavailable ? 503 : 401);
    }
    session.persistSessionCookies();
    rememberSignIn(request.headers, input.email);
    return Response.json(
      { authenticated: true },
      { status: 200, headers: { ...NO_STORE, ...closeAbandonedRecovery(request) } },
    );
  } catch (error) {
    noteFailure(error);
    return json("Sign-in is temporarily unavailable.", 503);
  }
}

/**
 * Signs this device out. `?scope=everywhere` ends every session of the account instead, this one included.
 * `account` is the account the screen is showing: when someone else is signed in by now, nothing is ended. The wider
 * sign-out requires it. Anything else in the query is refused, so a mistyped scope never passes for the wider one.
 */
export async function DELETE(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return json("Request not allowed.", 403);
  const query = signOutSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success || new URL(request.url).searchParams.size !== Object.keys(query.data).length) return json("Check the sign-out request.", 400);
  const { scope, account } = query.data;

  try {
    const session = await pinSession();
    if (!("user" in session)) {
      if (!session.ended) return signOutUnavailable(session.error);
      return scope === "everywhere" ? signInAgain(request) : await signedOutHere(request);
    }
    if (account !== undefined && account !== session.user.id) return json("Someone else is signed in on this device now, so nothing was signed out.", 409);

    const error = await endSessions(session.accessToken, scope === "everywhere" ? "global" : "local");
    if (error && !isSessionEnded(error)) return signOutUnavailable(error);
    // This sign-in ended before the others could be: only this device is known to be out.
    if (error && scope === "everywhere") return signInAgain(request);
    return await signedOutHere(request);
  } catch (error) {
    return signOutUnavailable(error);
  }
}

/** Nobody is signed in here, so the page says "signed out", and no open reset may stay behind that. */
function signInAgain(request: Request): Response {
  return json("Sign in again to continue.", 401, closeAbandonedRecovery(request));
}

/** Only once Auth ended the session, or said it was already over. */
async function signedOutHere(request: Request): Promise<Response> {
  await clearSessionCookies();
  return new Response(null, { status: 204, headers: { ...NO_STORE, ...closeAbandonedRecovery(request) } });
}

function signOutUnavailable(error: unknown): Response {
  noteFailure(error);
  return json("Sign-out is temporarily unavailable.", 503);
}
