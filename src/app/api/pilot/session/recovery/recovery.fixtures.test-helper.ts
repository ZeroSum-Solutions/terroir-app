// Shared by the recovery route tests. Synthetic tokens and addresses only.
import { vi } from "vitest";

import type { RecoveryAuth } from "./recovery-http";
import { RECOVERY_COOKIE } from "./recovery-session";

export const APP = "http://127.0.0.1:3140";
export const EMAIL = "guest@example.test";
export const TOKEN_HASH = "synthetic_hash_0123456789";

/** The edge writes the caller's address where the limiter is told to look; without this every address shares one allowance. */
export function stubAppEnvironment() {
  vi.stubEnv("TERROIR_CLIENT_ADDRESS_HEADER", "x-forwarded-for");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:58321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "synthetic-publishable-key");
}

export function post(step: string, body: unknown, { origin = APP, cookie, address = "192.0.2.10", headers: extra = {} }: { origin?: string | null; cookie?: string; address?: string; headers?: Record<string, string> } = {}): Request {
  const headers = new Headers({ "Content-Type": "application/json", ...extra, "x-forwarded-for": address });
  if (origin) headers.set("Origin", origin);
  if (cookie) headers.set("Cookie", cookie);
  return new Request(`${APP}/api/pilot/session/recovery${step}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

/** An unsigned stand-in for Auth's access token: how and when its session began, and the seconds it has left. */
export function accessToken(method: string, ageSeconds = 5, lifeSeconds: number | null = 3600): string {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part({ email: EMAIL, ...(lifeSeconds === null ? {} : { exp: now + lifeSeconds }), amr: [{ method, timestamp: now - ageSeconds }] })}.c2ln`;
}

export function recoveryCookieHeader(token: string): string {
  return `${RECOVERY_COOKIE}=${token}`;
}

/** The steps before the password: an Auth client whose every call succeeds unless the test says otherwise. */
export function fakeAuth() {
  const session = { access_token: accessToken("otp"), refresh_token: "synthetic-refresh" };
  const calls = {
    resetPasswordForEmail: vi.fn().mockResolvedValue({ data: {}, error: null }),
    verifyOtp: vi.fn().mockResolvedValue({ data: { session, user: { email: EMAIL } }, error: null }),
  };
  return { calls, session, auth: () => calls as unknown as RecoveryAuth };
}
