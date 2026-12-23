// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { AUTH_ATTEMPT_LIMIT, consumeAuthAttempt } from "@/lib/auth/attempt-rate-limit";

import { overLimit } from "./recovery-http";
import { recoveryStatusRoute } from "./recovery-status";
import { recoveryPasswordRoute } from "./recovery-password";
import { recoveryRequestRoute } from "./recovery-request";
import { recoveryVerifyRoute } from "./recovery-verify";
import { accessToken, APP, EMAIL, fakeAuth, post, recoveryCookieHeader, stubAppEnvironment, TOKEN_HASH } from "./recovery.fixtures.test-helper";

beforeEach(() => { stubAppEnvironment(); __resetRateLimitForTests(); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const ask = async (cookie?: string) => {
  const response = recoveryStatusRoute(new Request(`${APP}/api/pilot/session/recovery`, { headers: cookie ? { Cookie: cookie } : {} }));
  return { cache: response.headers.get("cache-control"), cookies: response.headers.getSetCookie(), body: await response.json() };
};

describe("whether a reset is open in this browser", () => {
  it("says so, with the address the password is for and no token", async () => {
    expect(await ask(recoveryCookieHeader(accessToken("otp")))).toEqual({ cache: "no-store", cookies: [], body: { ready: true, email: EMAIL, secondsLeft: expect.toSatisfy((seconds: number) => seconds > 293 && seconds <= 295) } });
  });

  it.each([
    ["no cookie", undefined], ["an ordinary session", "sb-127-auth-token=x"],
    ["a reset older than five minutes and the clock allowance", recoveryCookieHeader(accessToken("otp", 6 * 60 + 5))], ["an expired token", recoveryCookieHeader(accessToken("otp", 5, -1))],
    ["a password session", recoveryCookieHeader(accessToken("password"))], ["an unreadable cookie", "terroir-recovery=%%%"],
  ])("says no for %s", async (_name, cookie) => {
    expect((await ask(cookie)).body).toEqual({ ready: false, email: null, secondsLeft: 0 });
  });
});

/** Each step as its route answers it, with a body or a cookie good enough to reach the limit. */
const steps: [string, (from: Parameters<typeof post>[2]) => Promise<Response>][] = [
  ["asking", (from) => recoveryRequestRoute(post("", { email: EMAIL }, from), { auth: fakeAuth().auth, later: () => undefined })],
  ["opening", (from) => recoveryVerifyRoute(post("/verify", { tokenHash: TOKEN_HASH }, from), { auth: fakeAuth().auth })],
  ["saving", (from) => recoveryPasswordRoute(post("/password", { password: "synthetic-new", confirm: "synthetic-new" }, { cookie: recoveryCookieHeader(accessToken("otp")), ...from }))],
];

describe("the limits around a reset", () => {
  it.each(steps)("counts %s by the address the edge wrote, and by nothing the caller can add", async (_name, step) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "bad_jwt" }, { status: 403 })));
    for (let attempt = 0; attempt < AUTH_ATTEMPT_LIMIT; attempt += 1) expect((await step({ address: "192.0.2.10" })).status).not.toBe(429);
    expect((await step({ address: "192.0.2.10" })).status).toBe(429);
    expect((await step({ address: "198.51.100.7, 192.0.2.10", headers: { "x-real-ip": "198.51.100.8", "cf-connecting-ip": "198.51.100.9" } })).status).toBe(429);
    expect((await step({ address: "192.0.2.11" })).status).not.toBe(429);
  });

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
