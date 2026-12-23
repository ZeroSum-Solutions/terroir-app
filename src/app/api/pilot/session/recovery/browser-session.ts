import { getAppOrigin } from "@/lib/auth/redirects";
import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import { createVerifiedSessionClient } from "@/lib/supabase/server";

import { requestCookies } from "./recovery-session";

/** The Auth client's own default when no name is configured. */
function sessionCookieName(): string {
  const { url, cookieName } = requireSupabasePublicConfig();
  return cookieName ?? `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;
}

/**
 * Removes this browser's ordinary session cookies, whole or in numbered parts, whatever Auth
 * answers. The session may belong to someone else who used the same tablet.
 */
export function expiredSessionCookies(request: Request): string[] {
  const base = sessionCookieName();
  const secure = getAppOrigin().startsWith("https:") ? "; Secure" : "";
  const names = requestCookies(request).map(({ name }) => name)
    .filter((name) => name === base || (name.startsWith(`${base}.`) && /^\d+$/.test(name.slice(base.length + 1))));
  return [...new Set(names)].map((name) => `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`);
}

/** Asks Auth to end that session too. This client keeps its cookie writes to itself, so it cannot put the session back. */
export async function endBrowserSession(): Promise<void> {
  await (await createVerifiedSessionClient()).client.auth.signOut({ scope: "local" });
}
