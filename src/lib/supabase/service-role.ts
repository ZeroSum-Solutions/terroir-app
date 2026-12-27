import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

/** `fetch` replaces the platform's own, for a caller that must know how long a request can last. */
export function createServiceRoleClient(options: { fetch?: typeof fetch } = {}) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) {
    console.error("Supabase service-role client is not configured.");
    return null;
  }
  try {
    return createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false }, ...(options.fetch && { global: { fetch: options.fetch } }) });
  } catch {
    console.error("Supabase service-role client configuration is invalid.");
    return null;
  }
}
