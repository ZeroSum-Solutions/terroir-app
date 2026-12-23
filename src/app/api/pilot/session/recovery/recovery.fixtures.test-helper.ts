// Shared by the recovery route tests. Synthetic tokens and addresses only.
import { vi } from "vitest";

import type { RecoveryAuth } from "./recovery-http";

export const APP = "http://127.0.0.1:3140";
export const EMAIL = "guest@example.test";
export const TOKEN_HASH = "synthetic_hash_0123456789";

/** The edge writes the caller's address where the limiter is told to look; without this every address shares one allowance. */
export function stubAppEnvironment() {
  vi.stubEnv("TERROIR_CLIENT_ADDRESS_HEADER", "x-forwarded-for");
  vi.stubEnv("TERROIR_PASSWORD_RESET", "on");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:58321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "synthetic-publishable-key");
}

export function post(step: string, body: unknown, { origin = APP, address = "192.0.2.10", headers: extra = {} }: { origin?: string | null; address?: string; headers?: Record<string, string> } = {}): Request {
  const headers = new Headers({ "Content-Type": "application/json", ...extra, "x-forwarded-for": address });
  if (origin) headers.set("Origin", origin);
  return new Request(`${APP}/api/pilot/session/recovery${step}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

/** An Auth client whose every call succeeds unless the test says otherwise. */
export function fakeAuth() {
  const session = { access_token: "synthetic-access-token", refresh_token: "synthetic-refresh" };
  const calls = {
    resetPasswordForEmail: vi.fn().mockResolvedValue({ data: {}, error: null }),
    verifyOtp: vi.fn().mockResolvedValue({ data: { session, user: { email: EMAIL } }, error: null }),
  };
  return { calls, session, auth: () => calls as unknown as RecoveryAuth };
}
