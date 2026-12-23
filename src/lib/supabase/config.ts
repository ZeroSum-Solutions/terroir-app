export type SupabasePublicConfig = {
  url: string;
  publishableKey: string;
  cookieName?: string;
};

export function getSupabasePublicConfig(): SupabasePublicConfig | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  const cookieName = process.env.NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME?.trim();

  if (!url || !publishableKey) return null;
  if (cookieName && !/^[a-zA-Z0-9_-]{1,128}$/.test(cookieName)) return null;
  return { url, publishableKey, ...(cookieName ? { cookieName } : {}) };
}

export function requireSupabasePublicConfig(): SupabasePublicConfig {
  const config = getSupabasePublicConfig();
  if (!config) {
    // The code names this in the failure record; the message is never logged there.
    throw Object.assign(new Error(
      "NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be set.",
    ), { code: "AUTH_NOT_CONFIGURED" });
  }
  return config;
}

export function isProductionRuntime() {
  return process.env.NODE_ENV === "production";
}
