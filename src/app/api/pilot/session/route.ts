import { readPilotJson, pilotBodyResponse } from "@/lib/pilot/request-body";
import { z } from "zod";

import { consumeAuthAttempt } from "@/lib/auth/attempt-rate-limit";
import { classifyAuthError, isSameOrigin, readVerifiedUser } from "@/lib/auth/session-http";
import { createClient, createVerifiedSessionClient } from "@/lib/supabase/server";
import { noteFailure } from "@/lib/observability/note-failure";

const credentialsSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(1024),
}).strict();

const NO_STORE = { "Cache-Control": "no-store" };

function json(message: string, status: number): Response {
  return Response.json({ message }, { status, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return json("Request not allowed.", 403);

  let input: z.infer<typeof credentialsSchema>;
  try {
    input = credentialsSchema.parse(await readPilotJson(request, 16384));
  } catch (error) {
    return pilotBodyResponse(error) ?? json("Enter a valid email and password.", 400);
  }

  const attempt = consumeAuthAttempt(request.headers);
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
    return Response.json(
      { authenticated: true },
      { status: 200, headers: NO_STORE },
    );
  } catch (error) {
    noteFailure(error);
    return json("Sign-in is temporarily unavailable.", 503);
  }
}

/**
 * Signs this device out. `?scope=everywhere` ends every session of the account instead, this one included. Anything
 * else in the query is refused, so a mistyped scope never passes for the wider sign-out.
 */
export async function DELETE(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return json("Request not allowed.", 403);
  const params = new URL(request.url).searchParams;
  const everywhere = params.size === 1 && params.get("scope") === "everywhere";
  if (params.size > 0 && !everywhere) return json("Check the sign-out request.", 400);

  try {
    const supabase = await createClient();
    if (everywhere) {
      // Auth's sign-out reports success for a session that has already ended, without ending the others.
      const verified = await readVerifiedUser(supabase);
      if ("status" in verified) {
        if (verified.status === 401) return json("Sign in again to continue.", 401);
        noteFailure(verified.error);
        return json("Sign-out is temporarily unavailable.", 503);
      }
    }
    const { error } = await supabase.auth.signOut({ scope: everywhere ? "global" : "local" });
    if (error) { noteFailure(error); return json("Sign-out is temporarily unavailable.", 503); }
    return new Response(null, { status: 204, headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return json("Sign-out is temporarily unavailable.", 503);
  }
}
