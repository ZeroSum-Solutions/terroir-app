// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { AUTH_ATTEMPT_LIMIT, consumeAuthAttempt } from "@/lib/auth/attempt-rate-limit";

import { overLimit } from "./recovery-http";
import { recoveryStatusRoute } from "./recovery-status";
import { accessToken, APP, EMAIL, post, recoveryCookieHeader, stubAppEnvironment } from "./recovery.fixtures.test-helper";

beforeEach(() => { stubAppEnvironment(); __resetRateLimitForTests(); });
afterEach(() => { vi.unstubAllEnvs(); });

const ask = async (cookie?: string) => {
  const response = recoveryStatusRoute(new Request(`${APP}/api/pilot/session/recovery`, { headers: cookie ? { Cookie: cookie } : {} }));
  return { cache: response.headers.get("cache-control"), cookies: response.headers.getSetCookie(), body: await response.json() };
};

describe("whether a reset is open in this browser", () => {
  it("says so, with the address the password is for and no token", async () => {
    expect(await ask(recoveryCookieHeader(accessToken("otp")))).toEqual({ cache: "no-store", cookies: [], body: { ready: true, email: EMAIL } });
  });

  it.each([
    ["no cookie", undefined], ["an ordinary session", "sb-127-auth-token=x"],
    ["an old reset", recoveryCookieHeader(accessToken("otp", 20 * 60))], ["an expired token", recoveryCookieHeader(accessToken("otp", 5, -1))],
    ["a password session", recoveryCookieHeader(accessToken("password"))], ["an unreadable cookie", "terroir-recovery=%%%"],
  ])("says no for %s", async (_name, cookie) => {
    expect((await ask(cookie)).body).toEqual({ ready: false, email: null });
  });
});

describe("the limits around a reset", () => {
  it("gives sign-in and each step its own allowance", () => {
    const request = post("", {});
    for (let attempt = 0; attempt < AUTH_ATTEMPT_LIMIT; attempt += 1) expect(consumeAuthAttempt(request.headers).ok).toBe(true);
    expect(consumeAuthAttempt(request.headers).ok).toBe(false);
    for (const step of ["request", "verify", "password"] as const) {
      for (let attempt = 0; attempt < AUTH_ATTEMPT_LIMIT; attempt += 1) expect(overLimit(request, step)).toBeNull();
      expect(overLimit(request, step)?.status).toBe(429);
    }
  });
});
