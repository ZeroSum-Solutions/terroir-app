import { readPilotJson, pilotBodyResponse } from "@/lib/pilot/request-body";
import { z } from "zod";

import { getAppOrigin } from "@/lib/auth/redirects";
import { consumeSignInAttempt, rememberSignIn } from "@/lib/auth/attempt-rate-limit";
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

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  try { return origin !== null && origin === getAppOrigin(); } catch { return false; /* No usable app origin: refuse. */ }
}

function classifySignInError(
  error: { status?: number; code?: string; name?: string } | null,
): 429 | 503 | 401 {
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
      const status = classifySignInError(signedIn.error);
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
      { status: 200, headers: NO_STORE },
    );
  } catch (error) {
    noteFailure(error);
    return json("Sign-in is temporarily unavailable.", 503);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return json("Request not allowed.", 403);

  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) { noteFailure(error); return json("Sign-out is temporarily unavailable.", 503); }
    return new Response(null, { status: 204, headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return json("Sign-out is temporarily unavailable.", 503);
  }
}
