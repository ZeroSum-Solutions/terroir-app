import { createClient } from "@supabase/supabase-js";

import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import type { Database } from "@/types/database";

/**
 * An Auth client with the public key and no storage. It never sees the request's cookies and cannot write one, so
 * what it is asked about is only ever the token or the password it is handed. The flow is named because the other one
 * (PKCE) ties an emailed link to the browser that asked for it, and here nothing is kept that could open it again.
 * `send` stands in for `fetch`, for a caller that must see Auth's own answer.
 */
export function createStatelessAuthClient(send?: typeof fetch) {
  const config = requireSupabasePublicConfig();
  return createClient<Database>(config.url, config.publishableKey, {
    ...(send ? { global: { fetch: send } } : {}),
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: "implicit" },
  });
}
