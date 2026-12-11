import { readPilotJson, pilotBodyResponse } from "@/lib/pilot/request-body";
import { z } from "zod";

import { getAppOrigin } from "@/lib/auth/redirects";
import { consumeAuthAttempt } from "@/lib/auth/attempt-rate-limit";
import { createClient, createVerifiedSessionClient } from "@/lib/supabase/server";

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
  return origin !== null && origin === getAppOrigin();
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
      return json("Email or password was not recognized.", 401);
    }
    const verified = await supabase.auth.getUser();
    if (verified.error || verified.data.user?.id !== signedIn.data.user.id) {
      await supabase.auth.signOut({ scope: "local" });
      const unavailable = verified.error?.status === 0 || (verified.error?.status ?? 0) >= 500;
      return json(unavailable ? "Sign-in is temporarily unavailable." : "Email or password was not recognized.", unavailable ? 503 : 401);
    }
    session.persistSessionCookies();
    return Response.json(
      { authenticated: true },
      { status: 200, headers: NO_STORE },
    );
  } catch {
    return json("Sign-in is temporarily unavailable.", 503);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return json("Request not allowed.", 403);

  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) return json("Sign-out is temporarily unavailable.", 503);
    return new Response(null, { status: 204, headers: NO_STORE });
  } catch {
    return json("Sign-out is temporarily unavailable.", 503);
  }
}
