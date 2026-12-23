// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";

import { accessToken, fakeAuth, post, recoveryCookieHeader, stubAppEnvironment } from "./recovery.fixtures.test-helper";
import { recoveryPasswordRoute } from "./recovery-password";

const PASSWORD = "synthetic-new-password";
const good = { password: PASSWORD, confirm: PASSWORD };

beforeEach(() => { stubAppEnvironment(); __resetRateLimitForTests(); });
afterEach(() => { vi.unstubAllEnvs(); });

function setUp() {
  const fake = fakeAuth();
  const signOutHere = vi.fn().mockResolvedValue(undefined);
  return { ...fake, signOutHere, deps: { auth: fake.auth, signOutHere } };
}
const recovery = (method = "otp", age = 5) => recoveryCookieHeader(accessToken(method, age));

describe("setting the new password", () => {
  it("changes it, signs out every session and clears the recovery cookie", async () => {
    const { calls, signOutHere, deps } = setUp();
    const cookie = recovery();
    const response = await recoveryPasswordRoute(post("/password", good, { cookie }), deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changed: true, signedOut: true });
    expect(calls.setSession).toHaveBeenCalledOnce();
    expect(calls.updateUser).toHaveBeenCalledExactlyOnceWith({ password: PASSWORD });
    expect(calls.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "global" });
    expect(calls.updateUser.mock.invocationCallOrder[0]).toBeLessThan(calls.signOut.mock.invocationCallOrder[0]);
    expect(signOutHere).toHaveBeenCalledOnce();
    expect(response.headers.get("set-cookie")).toMatch(/^terroir-recovery=; .*Max-Age=0/);
  });

  it.each([
    ["an ordinary signed-in session", "sb-terroir-auth-token=base64-synthetic"],
    ["a password session copied into the recovery cookie", recovery("password")],
    ["a recovery session older than its time", recovery("otp", 20 * 60)],
    ["a token that has expired", recoveryCookieHeader(accessToken("otp", 5, -1))],
    ["a token about to expire", recoveryCookieHeader(accessToken("otp", 5, 60))],
    ["a token with no expiry", recoveryCookieHeader(accessToken("otp", 5, null))],
    ["a token with no sign-in record", recoveryCookieHeader("a.e30.c")],
    ["an unreadable recovery cookie", "terroir-recovery=%%%"],
    ["no cookie", undefined],
  ])("refuses %s and asks Auth nothing", async (_name, cookie) => {
    const { calls, deps } = setUp();
    const response = await recoveryPasswordRoute(post("/password", good, { cookie }), deps);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "LINK_REQUIRED" });
    expect(calls.setSession).not.toHaveBeenCalled();
    expect(calls.updateUser).not.toHaveBeenCalled();
  });

  it.each([
    ["different passwords", { password: PASSWORD, confirm: "another-password" }, "PASSWORD_MISMATCH"],
    ["a short password", { password: "abc", confirm: "abc" }, "PASSWORD_SHORT"],
    ["more bytes than Auth hashes", { password: "é".repeat(37), confirm: "é".repeat(37) }, "PASSWORD_LONG"],
  ])("refuses %s, and the same session still works after", async (_name, body, code) => {
    const { calls, deps } = setUp();
    const cookie = recovery();
    // More tries than the sign-in limit allows: a typing slip must not use it up.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const refused = await recoveryPasswordRoute(post("/password", body, { cookie }), deps);
      expect(refused.status).toBe(400);
      expect(refused.headers.get("set-cookie")).toBeNull();
      expect(await refused.json()).toMatchObject({ code });
    }
    expect(calls.setSession).not.toHaveBeenCalled();
    expect((await recoveryPasswordRoute(post("/password", good, { cookie }), deps)).status).toBe(200);
  });

  it.each([
    ["the old password again", { status: 422, code: "same_password" }, 422, "PASSWORD_SAME", false],
    ["a weak password", { status: 422, code: "weak_password", name: "AuthWeakPasswordError" }, 422, "PASSWORD_WEAK", false],
    ["an outage", { status: 503 }, 503, "PASSWORD_UNCONFIRMED", false],
    ["a session Auth has ended", { status: 403, code: "session_not_found" }, 410, "LINK_INVALID", true],
  ])("explains %s", async (_name, error, status, code, cleared) => {
    const { calls, deps } = setUp();
    calls.updateUser.mockResolvedValue({ data: { user: null }, error });
    const response = await recoveryPasswordRoute(post("/password", good, { cookie: recovery() }), deps);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    expect(response.headers.has("set-cookie")).toBe(cleared);
    expect(calls.signOut).not.toHaveBeenCalled();
  });

  it("changes nothing when Auth refuses the session itself", async () => {
    const { calls, deps } = setUp();
    calls.setSession.mockResolvedValue({ data: { session: null, user: null }, error: { status: 403, code: "bad_jwt" } });
    expect((await recoveryPasswordRoute(post("/password", good, { cookie: recovery() }), deps)).status).toBe(410);
    expect(calls.updateUser).not.toHaveBeenCalled();
  });

  it("changes nothing when the session that opens is not the one in the cookie", async () => {
    const { calls, deps } = setUp();
    calls.setSession.mockResolvedValue({ data: { session: { access_token: accessToken("otp", 1) }, user: {} }, error: null });
    expect((await recoveryPasswordRoute(post("/password", good, { cookie: recovery() }), deps)).status).toBe(410);
    expect(calls.updateUser).not.toHaveBeenCalled();
  });

  it("says the reset isn't available, not that it may have worked, when nothing was sent", async () => {
    for (const fail of ["answers", "throws"]) {
      const { calls, deps } = setUp();
      if (fail === "answers") calls.setSession.mockResolvedValue({ data: { session: null, user: null }, error: { status: 503 } });
      else calls.setSession.mockRejectedValue(new Error("offline"));
      const response = await recoveryPasswordRoute(post("/password", good, { cookie: recovery() }), deps);
      expect(await response.json()).toMatchObject({ code: "UNAVAILABLE" });
      expect(response.headers.has("set-cookie")).toBe(false);
    }
    const { calls, deps } = setUp();
    calls.updateUser.mockRejectedValue(new Error("offline"));
    expect(await (await recoveryPasswordRoute(post("/password", good, { cookie: recovery() }), deps)).json()).toMatchObject({ code: "PASSWORD_UNCONFIRMED" });
  });

  it.each([
    ["the default name", undefined, "sb-127-auth-token"],
    ["a configured name", "sb-terroir-auth-token", "sb-terroir-auth-token"],
  ])("removes this browser's own session under %s even when Auth cannot end it", async (_name, configured, name) => {
    if (configured) vi.stubEnv("NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME", configured);
    const { signOutHere, deps } = setUp();
    signOutHere.mockRejectedValue(new Error("offline"));
    const cookie = [recovery(), `${name}=x`, `${name}.0=x`, `${name}.1=x`, `${name}.x=1`, "other=1"].join("; ");
    const response = await recoveryPasswordRoute(post("/password", good, { cookie }), deps);
    expect(await response.json()).toEqual({ changed: true, signedOut: true });
    expect(response.headers.getSetCookie().slice(1)).toEqual([name, `${name}.0`, `${name}.1`].map((part) => `${part}=; Path=/; Max-Age=0; SameSite=Lax`));
  });

  it("never says the change failed once Auth made it", async () => {
    const { calls, signOutHere, deps } = setUp();
    calls.signOut.mockRejectedValue(new Error("offline"));
    signOutHere.mockRejectedValue(new Error("offline"));
    const response = await recoveryPasswordRoute(post("/password", good, { cookie: recovery() }), deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changed: true, signedOut: false });
  });

  it("refuses another site", async () => {
    const { calls, deps } = setUp();
    expect((await recoveryPasswordRoute(post("/password", good, { cookie: recovery(), origin: "https://elsewhere.example" }), deps)).status).toBe(403);
    expect(calls.setSession).not.toHaveBeenCalled();
  });
});
