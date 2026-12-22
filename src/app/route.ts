import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * The root entrance. A signed-out visitor goes to sign-in; a signed-in person
 * goes to the workspace home, which picks their workspace. Any failure to read
 * the session is treated as signed out: sign-in is always a safe place to land.
 *
 * This is a Route Handler, not a page, because reading the session can rotate
 * the refresh token and only a Route Handler can send the new cookies back.
 */
export async function GET(): Promise<Response> {
  let signedIn = false;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    signedIn = !error && Boolean(data.user);
  } catch {
    signedIn = false;
  }
  return new Response(null, {
    status: 307,
    headers: { Location: signedIn ? "/pilot" : "/login", "Cache-Control": "no-store" },
  });
}
