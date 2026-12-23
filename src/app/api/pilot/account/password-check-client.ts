import { createClient } from "@supabase/supabase-js";

import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import type { Database } from "@/types/database";

/**
 * A client for checking a password, and nothing else. It keeps its session in memory only and never sees the
 * request's cookies, so the check cannot replace the session the person already has.
 */
export function createPasswordCheckClient() {
  const config = requireSupabasePublicConfig();
  return createClient<Database>(config.url, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
