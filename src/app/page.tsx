import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * The root entrance. A signed-out visitor goes to sign-in; a signed-in person
 * goes to the workspace home, which picks their workspace (and, once it
 * exists, sends an account with no business to setup). Any failure to read
 * the session is treated as signed out: sign-in is always a safe place to land.
 */
export default async function Home() {
  let signedIn = false;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getUser();
    signedIn = !error && Boolean(data.user);
  } catch {
    signedIn = false;
  }
  redirect(signedIn ? "/pilot" : "/login");
}
