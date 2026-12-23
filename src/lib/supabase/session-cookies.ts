import type { CookieOptionsWithName } from "@supabase/ssr";
import { getAppOrigin } from "@/lib/auth/redirects";

/** With no usable origin, production still asks for HTTPS and a local run does not. */
function isHttpsOrigin(): boolean {
  try {
    return getAppOrigin().startsWith("https:");
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

/**
 * How every session cookie is written. @supabase/ssr lets page scripts read its
 * cookies unless told otherwise, because its browser client needs that. Terroir
 * has no browser client: every session read happens on the server.
 *
 * These attributes only affect writes. A cookie from before this policy is read
 * as usual and takes them on when its session is next renewed.
 */
export function sessionCookieOptions(name?: string): CookieOptionsWithName {
  return { ...(name ? { name } : {}), httpOnly: true, sameSite: "lax", path: "/", secure: isHttpsOrigin() };
}
