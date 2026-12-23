// @vitest-environment node
// The password step with the real Auth client over a fake Auth: which token every request carried, and what became of the cookies.
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { alice, calls, COOKIE, jar, recognise, refusal, replies, resetFakeAuth, rewriteCookie, secondsFromNow, sent, signedInCookie, signInAs, victim, written } from "@/lib/auth/fake-auth.test-helper";

import { accessToken, APP, post, recoveryCookieHeader } from "./recovery.fixtures.test-helper";
import { recoveryPasswordRoute } from "./recovery-password";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const PASSWORD = "synthetic-new-password";
const good = { password: PASSWORD, confirm: PASSWORD };
let token: string;

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
  __resetRateLimitForTests();
  token = accessToken("otp");
  recognise(token, alice);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const save = (body: unknown = good, options: Parameters<typeof post>[2] = {}) =>
  recoveryPasswordRoute(post("/password", body, { cookie: recoveryCookieHeader(token), ...options }));
const changes = () => calls.filter(({ what }) => what === "PUT user");
const GLOBAL = "POST logout?scope=global";
const LOCAL = "POST logout?scope=local";

describe("setting the new password", () => {
  it("changes it, signs out every session and clears the recovery cookie, all with the link's own token", async () => {
    const response = await save();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changed: true, signedOut: true });
    expect(sent()).toEqual([["GET user", token], ["PUT user", token], [GLOBAL, token]]);
    expect(changes()[0].body).toEqual({ password: PASSWORD });
    expect(response.headers.getSetCookie()).toEqual(["terroir-recovery=; Path=/api/pilot/session/recovery; Max-Age=0; HttpOnly; SameSite=Strict; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]);
  });

  it("still removes the recovery cookie after Next has written the headers again beside another cookie", async () => {
    const merged = new NextResponse(null, { headers: (await save()).headers });
    merged.cookies.set("another", "one");
    const line = merged.headers.getSetCookie().find((cookie) => cookie.startsWith("terroir-recovery="));
    expect(line).toContain("Path=/api/pilot/session/recovery");
    expect(Date.parse(/Expires=([^;]+)/.exec(line ?? "")?.[1] ?? "")).toBe(0);
  });

  it.each([
    ["different passwords", { password: PASSWORD, confirm: "another-password" }, "PASSWORD_MISMATCH"],
    ["seven characters", { password: "seven77", confirm: "seven77" }, "PASSWORD_SHORT"],
    ["more bytes than Auth hashes", { password: "é".repeat(37), confirm: "é".repeat(37) }, "PASSWORD_LONG"],
  ])("refuses %s, and the same link still works after", async (_name, body, code) => {
    // More tries than the limit allows: a typing slip must not use it up.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const refused = await save(body);
      expect(refused.status).toBe(400);
      expect(refused.headers.get("set-cookie")).toBeNull();
      expect(await refused.json()).toMatchObject({ code });
    }
    expect(calls).toEqual([]);
    expect((await save()).status).toBe(200);
  });

  it.each([
    ["the old password again", refusal(422, "same_password"), 422, "PASSWORD_SAME", false],
    ["a weak password", refusal(422, "weak_password"), 422, "PASSWORD_WEAK", false],
    ["Auth's own limit", refusal(429, "over_request_rate_limit"), 429, "TOO_MANY", false],
    ["an outage", refusal(503), 503, "PASSWORD_UNCONFIRMED", false],
    ["a refusal that is not Auth's own", refusal(403), 503, "PASSWORD_UNCONFIRMED", false],
    ["no answer", () => Promise.reject(new Error("offline")), 503, "PASSWORD_UNCONFIRMED", false],
    ["a session Auth has ended", refusal(403, "session_not_found"), 410, "LINK_INVALID", true],
    ["a token Auth stopped accepting", refusal(403, "bad_jwt"), 410, "LINK_INVALID", true],
    ["an account disabled meanwhile", refusal(403, "user_banned"), 410, "LINK_INVALID", true],
    // Auth's own answer, so nothing changed; the fault is in its settings or in this request, not in the link.
    ["a demand for the current password", refusal(400, "current_password_required"), 503, "UNAVAILABLE", false],
    ["a demand for a recent sign-in", refusal(400, "reauthentication_needed"), 503, "UNAVAILABLE", false],
    ["a request Auth calls malformed", refusal(422, "validation_failed"), 503, "UNAVAILABLE", false],
  ])("explains %s and signs nobody out", async (_name, reply, status, code, cleared) => {
    await signInAs(victim);
    replies.set("PUT user", reply);
    const response = await save();
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    expect(response.headers.has("set-cookie")).toBe(cleared);
    expect(calls.some(({ what }) => what.startsWith("POST logout"))).toBe(false);
    expect(signedInCookie()).toBe(true);
  });

  it.each([
    ["does not know the token", refusal(403, "bad_jwt"), 410, "LINK_INVALID"],
    ["has ended its session", refusal(403, "session_not_found"), 410, "LINK_INVALID"],
    ["is down", refusal(503), 503, "UNAVAILABLE"],
    ["is behind something that refuses", refusal(403), 503, "UNAVAILABLE"],
    ["gives a code that says nothing about the link", refusal(403, "insufficient_aal"), 503, "UNAVAILABLE"],
    ["does not answer", () => Promise.reject(new Error("offline")), 503, "UNAVAILABLE"],
  ])("sends no change when Auth %s, and never says it may have worked", async (_name, reply, status, code) => {
    replies.set("GET user", reply);
    const response = await save();
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    expect(response.headers.has("set-cookie")).toBe(code === "LINK_INVALID");
    expect(changes()).toEqual([]);
  });

  it.each([refusal(503), refusal(403, "session_not_found"), refusal(404), () => Promise.reject(new Error("offline"))])("says the password changed but not that the other devices are out, unless Auth says so (%#)", async (reply) => {
    replies.set(GLOBAL, reply);
    const response = await save();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changed: true, signedOut: false });
  });

  it("refuses another site, and stops at the limit before Auth is asked", async () => {
    expect((await save(good, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect(calls).toEqual([]);
    for (let attempt = 0; attempt < 5; attempt += 1) await save();
    calls.length = 0;
    const limited = await save();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(calls).toEqual([]);
  });
});

describe("the ordinary session in this browser", () => {
  it("is ended at Auth and forgotten here, also when it is someone else's", async () => {
    const other = await signInAs(victim);
    jar.set(`${COOKIE}-code-verifier`, "left-over");
    jar.set("unrelated", "1");
    await save();
    expect(sent().slice(3)).toEqual([["GET user", other.access], [LOCAL, other.access]]);
    expect(jar.getAll()).toEqual([{ name: "unrelated", value: "1" }]);
  });

  it("is ended and forgotten under the name the Auth client picks when none is set, in pieces too", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_AUTH_COOKIE_NAME", undefined);
    const { access } = await signInAs(victim);
    const [{ name, value }] = jar.getAll();
    expect(name).toBe("sb-127-auth-token");
    jar.set(name, "", { maxAge: 0 });
    jar.set(`${name}.0`, value.slice(0, 100));
    jar.set(`${name}.1`, value.slice(100));
    jar.set("sb-other-auth-token", "kept");
    await save();
    expect(sent().slice(3)).toEqual([["GET user", access], [LOCAL, access]]);
    expect(jar.getAll()).toEqual([{ name: "sb-other-auth-token", value: "kept" }]);
  });

  it.each<[string, () => void]>([
    ["end it", () => { replies.set(LOCAL, refusal(503)); }],
    // The first answer is about the link's own token.
    ["say whose it is", () => { replies.set("GET user", [() => Response.json({ id: alice.id, aud: "authenticated" }), refusal(503)]); }],
  ])("is forgotten here even when Auth cannot %s", async (_name, fail) => {
    await signInAs(victim);
    fail();
    expect(await (await save()).json()).toEqual({ changed: true, signedOut: true });
    expect(signedInCookie()).toBe(false);
  });

  it("is not put back when it had to be renewed to be ended", async () => {
    await signInAs(victim);
    rewriteCookie({ expires_at: secondsFromNow(30) });
    await save();
    expect(calls.map(({ what }) => what)).toContain("POST token?grant_type=refresh_token");
    expect(signedInCookie()).toBe(false);
    expect(written.at(-1)).toMatchObject({ value: "", maxAge: 0 });
  });
});

/** The cookie as it was once written: an access token and a refresh token together. */
const pair = (first: string) => Buffer.from(JSON.stringify([first, "ordinary-refresh"])).toString("base64url");

describe("anything but a fresh link", () => {
  it.each<[string, () => string | undefined]>([
    ["no cookie", () => undefined],
    ["an ordinary signed-in session", () => "sb-synthetic-auth-token=base64-synthetic"],
    ["a password session copied into the recovery cookie", () => recoveryCookieHeader(accessToken("password"))],
    ["a link opened too long ago", () => recoveryCookieHeader(accessToken("otp", 20 * 60))],
    ["a token that has expired", () => recoveryCookieHeader(accessToken("otp", 5, -1))],
    ["a token about to expire", () => recoveryCookieHeader(accessToken("otp", 5, 60))],
    ["a token with no expiry", () => recoveryCookieHeader(accessToken("otp", 5, null))],
    ["a token with no sign-in record", () => recoveryCookieHeader("a.e30.c")],
    ["an unreadable recovery cookie", () => "terroir-recovery=%%%"],
    ["a forged token beside an ordinary refresh token", () => recoveryCookieHeader(pair(accessToken("recovery", 0)))],
    ["a token whose header is not JSON", () => recoveryCookieHeader(accessToken("otp").replace(/^[^.]+/, "bm90LWpzb24"))],
    ["a token whose header is not text", () => recoveryCookieHeader(accessToken("otp").replace(/^[^.]+/, "_____w"))],
    ["a token with a part missing", () => recoveryCookieHeader(accessToken("otp").replace(/\.[^.]+$/, ""))],
    ["a token with a part too many", () => recoveryCookieHeader(`${accessToken("otp")}.c2ln`)],
  ])("refuses %s, asks Auth nothing and leaves the browser signed in", async (_name, cookie) => {
    await signInAs(victim);
    const response = await save(good, { cookie: cookie() });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "LINK_REQUIRED" });
    expect(calls).toEqual([]);
    expect(signedInCookie()).toBe(true);
  });

  it("refuses a forged live token once Auth does not know it", async () => {
    expect((await save(good, { cookie: recoveryCookieHeader(accessToken("recovery", 0)) })).status).toBe(410);
    expect(changes()).toEqual([]);
  });
});
