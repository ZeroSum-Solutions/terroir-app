// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";

import { EMAIL, fakeAuth, post, stubAppEnvironment, TOKEN_HASH } from "./recovery.fixtures.test-helper";
import { readRecoveryToken } from "./recovery-session";
import { recoveryVerifyRoute } from "./recovery-verify";

beforeEach(() => { stubAppEnvironment(); __resetRateLimitForTests(); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("spending a reset link", () => {
  it("opens a recovery session in its own cookie and never an ordinary one", async () => {
    const { calls, session, auth } = fakeAuth();
    const response = await recoveryVerifyRoute(post("/verify", { tokenHash: TOKEN_HASH }), { auth });
    expect(calls.verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: "recovery", token_hash: TOKEN_HASH });
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ ready: true, email: EMAIL });
    expect(text).not.toContain(session.access_token);
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^terroir-recovery=[A-Za-z0-9._-]+; Path=\/api\/pilot\/session\/recovery; Max-Age=900; HttpOnly; SameSite=Strict$/);
    expect(readRecoveryToken(post("/password", {}, { cookie: cookies[0].split(";")[0] })))
      .toBe(session.access_token);
    expect(cookies[0]).not.toContain(session.refresh_token);
  });

  it("marks the cookie Secure on an HTTPS app", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
    const response = await recoveryVerifyRoute(post("/verify", { tokenHash: TOKEN_HASH }, { origin: "https://app.example.test" }), { auth: fakeAuth().auth });
    expect(response.headers.get("set-cookie")).toMatch(/; Secure$/);
  });

  it.each([
    ["an expired or used link", { status: 403, code: "otp_expired" }, 410, "LINK_INVALID"],
    ["a disabled account", { status: 403, code: "user_banned" }, 410, "LINK_INVALID"],
    ["a removed account", { status: 404, code: "user_not_found" }, 410, "LINK_INVALID"],
    ["a request Auth calls malformed", { status: 400, code: "validation_failed" }, 503, "UNAVAILABLE"],
    ["links switched off in Auth", { status: 422, code: "otp_disabled" }, 503, "UNAVAILABLE"],
    ["a code nobody listed", { status: 403, code: "something_new" }, 503, "UNAVAILABLE"],
    ["a throttled address", { status: 429, code: "over_request_rate_limit" }, 429, "TOO_MANY"],
    ["a refusal that is not Auth's own", { status: 403 }, 503, "UNAVAILABLE"],
    ["an Auth outage", { status: 0, name: "AuthRetryableFetchError" }, 503, "UNAVAILABLE"],
    ["an Auth fault", { status: 500, code: "unexpected_failure" }, 503, "UNAVAILABLE"],
  ])("answers %s in plain words and sets no cookie", async (_name, error, status, code) => {
    const { calls, auth } = fakeAuth();
    calls.verifyOtp.mockResolvedValue({ data: { session: null, user: null }, error });
    const response = await recoveryVerifyRoute(post("/verify", { tokenHash: TOKEN_HASH }), { auth });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("spends nothing for another site or a malformed token", async () => {
    const { calls, auth } = fakeAuth();
    expect((await recoveryVerifyRoute(post("/verify", { tokenHash: TOKEN_HASH }, { origin: "https://elsewhere.example" }), { auth })).status).toBe(403);
    expect((await recoveryVerifyRoute(post("/verify", { tokenHash: "short" }), { auth })).status).toBe(410);
    expect(calls.verifyOtp).not.toHaveBeenCalled();
  });

  it("limits guesses from one address before Auth is asked", async () => {
    const { calls, auth } = fakeAuth();
    for (let attempt = 0; attempt < 5; attempt += 1) await recoveryVerifyRoute(post("/verify", { tokenHash: TOKEN_HASH }), { auth });
    expect((await recoveryVerifyRoute(post("/verify", { tokenHash: TOKEN_HASH }), { auth })).status).toBe(429);
    expect(calls.verifyOtp).toHaveBeenCalledTimes(5);
  });
});
