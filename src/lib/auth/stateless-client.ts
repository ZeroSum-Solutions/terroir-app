import { createClient } from "@supabase/supabase-js";

import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import type { Database } from "@/types/database";

/**
 * An Auth client with the public key and no storage. It never sees the request's cookies and cannot write one, so
 * what it is asked about is only ever the token or the password it is handed.
 */
export function createStatelessAuthClient() {
  const config = requireSupabasePublicConfig();
  return createClient<Database>(config.url, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
