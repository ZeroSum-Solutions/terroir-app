import { afterEach, describe, expect, it, vi } from "vitest";
import { getSupabasePublicConfig } from "./config";
afterEach(() => vi.unstubAllEnvs());
describe("Supabase session cookie isolation", () => {
  it("preserves the existing session namespace when no override is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:58521"); vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "synthetic-public-key"); vi.stubEnv("NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME", "");
    expect(getSupabasePublicConfig()).toEqual({ url: "http://127.0.0.1:58521", publishableKey: "synthetic-public-key" });
  });
  it("uses an explicit project-specific name and rejects invalid cookie names", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:58521"); vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "synthetic-public-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME", "sb-terroir-five-plays-20261011-a3-auth-token");
    expect(getSupabasePublicConfig()?.cookieName).toBe("sb-terroir-five-plays-20261011-a3-auth-token");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME", "other;cookie"); expect(getSupabasePublicConfig()).toBeNull();
  });
});
