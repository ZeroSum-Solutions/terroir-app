// Shared by the recovery route tests. Synthetic tokens and addresses only.
import { vi } from "vitest";

import type { RecoveryAuth } from "./recovery-http";
import { RECOVERY_COOKIE } from "./recovery-session";

export const APP = "http://127.0.0.1:3140";
export const EMAIL = "guest@example.test";
export const TOKEN_HASH = "synthetic_hash_0123456789";

export function stubAppEnvironment() {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:58321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "synthetic-publishable-key");
}

export function post(step: string, body: unknown, { origin = APP, cookie, address = "192.0.2.10" }: { origin?: string | null; cookie?: string; address?: string } = {}): Request {
  const headers = new Headers({ "Content-Type": "application/json", "x-forwarded-for": address });
  if (origin) headers.set("Origin", origin);
  if (cookie) headers.set("Cookie", cookie);
  return new Request(`${APP}/api/pilot/session/recovery${step}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

/** An unsigned stand-in for Auth's access token, with how and when its session began. */
export function accessToken(method: string, ageSeconds = 5): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part({ amr: [{ method, timestamp: Math.floor(Date.now() / 1000) - ageSeconds }] })}.synthetic`;
}

export function recoveryCookieHeader(token: string): string {
  return `${RECOVERY_COOKIE}=${Buffer.from(JSON.stringify([token, "synthetic-refresh"])).toString("base64url")}`;
}

/** An Auth client whose every call succeeds unless the test says otherwise. */
export function fakeAuth() {
  const session = { access_token: accessToken("otp"), refresh_token: "synthetic-refresh" };
  const calls = {
    resetPasswordForEmail: vi.fn().mockResolvedValue({ data: {}, error: null }),
    verifyOtp: vi.fn().mockResolvedValue({ data: { session, user: { email: EMAIL } }, error: null }),
    setSession: vi.fn().mockResolvedValue({ data: { session, user: {} }, error: null }),
    updateUser: vi.fn().mockResolvedValue({ data: { user: {} }, error: null }),
    signOut: vi.fn().mockResolvedValue({ error: null }),
  };
  return { calls, session, auth: () => calls as unknown as RecoveryAuth };
}
