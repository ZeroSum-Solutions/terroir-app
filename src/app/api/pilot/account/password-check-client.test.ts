// @vitest-environment node
import { expect, it, vi } from "vitest";

const createClient = vi.hoisted(() => vi.fn());
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "synthetic-public-key", cookieName: "session" }) }));
import { createPasswordCheckClient } from "./password-check-client";

it("checks with the public key and keeps no session, so the person's own cookie cannot be replaced", () => {
  createPasswordCheckClient();
  expect(createClient).toHaveBeenCalledExactlyOnceWith("http://127.0.0.1:58321", "synthetic-public-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
});
