// @vitest-environment node
import { expect, it, vi } from "vitest";

const createClient = vi.hoisted(() => vi.fn());
vi.mock("@supabase/supabase-js", () => ({ createClient }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "synthetic-public-key", cookieName: "session" }) }));
import { createStatelessAuthClient } from "./stateless-client";

it("uses the public key, keeps no session and names the flow whose links work on any device", () => {
  createStatelessAuthClient();
  expect(createClient).toHaveBeenCalledExactlyOnceWith("http://127.0.0.1:58321", "synthetic-public-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: "implicit" },
  });
});
