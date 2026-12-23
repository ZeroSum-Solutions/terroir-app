// @vitest-environment node
// The one request that spends the link and saves the password, with the real Auth client over a fake Auth: which token every request carried, and what became of the browser's own sign-in.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { alice, calls, COOKIE, jar, recognise, refusal, replies, resetFakeAuth, sent, signedInCookie, signInAs, victim } from "@/lib/auth/fake-auth.test-helper";

import { fakeAuth, post, stubAppEnvironment, TOKEN_HASH } from "./recovery.fixtures.test-helper";
import { recoveryPasswordRoute } from "./recovery-password";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const PASSWORD = "synthetic-new-password";
const good = { tokenHash: TOKEN_HASH, password: PASSWORD, confirm: PASSWORD };
const TOKEN = "synthetic-link-session";
const GLOBAL = "POST logout?scope=global";
const LOCAL = "POST logout?scope=local";
let fake: ReturnType<typeof fakeAuth>;

beforeEach(() => {
  stubAppEnvironment();
  resetFakeAuth();
  __resetRateLimitForTests();
  recognise(TOKEN, alice);
  fake = fakeAuth();
  fake.session.access_token = TOKEN;
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const save = (body: unknown = good, options: Parameters<typeof post>[2] = {}) => recoveryPasswordRoute(post("/password", body, options), { auth: fake.auth });
const changes = () => calls.filter(({ what }) => what === "PUT user");

describe("saving the new password", () => {
  it("spends the link, changes the password and signs out every session, all with the link's own token", async () => {
    const response = await save();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changed: true, signedOut: true });
    expect(fake.calls.verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: "recovery", token_hash: TOKEN_HASH });
    expect(sent()).toEqual([["PUT user", TOKEN], [GLOBAL, TOKEN]]);
    expect(changes()[0].body).toEqual({ password: PASSWORD });
    expect(response.headers.has("set-cookie")).toBe(false);
  });

  it.each([
    ["different passwords", { ...good, confirm: "another-password" }, "PASSWORD_MISMATCH"],
    ["seven characters", { ...good, password: "seven77", confirm: "seven77" }, "PASSWORD_SHORT"],
    ["more bytes than Auth hashes", { ...good, password: "é".repeat(37), confirm: "é".repeat(37) }, "PASSWORD_LONG"],
    ["a field it does not know", { ...good, extra: 1 }, "REQUEST_INVALID"],
    ["a token that is not a link's", { ...good, tokenHash: "short" }, "REQUEST_INVALID"],
  ])("refuses %s before the link is spent, so the same link still works after", async (_name, body, code) => {
    // More tries than the limit allows: a typing slip must not use it up.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const refused = await save(body);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ code });
    }
    expect(fake.calls.verifyOtp).not.toHaveBeenCalled();
    expect((await save()).status).toBe(200);
  });

  it.each([
    ["Auth's own limit", { status: 429, code: "over_request_rate_limit" }, "TOO_MANY"],
    ["a link already used", { status: 403, code: "otp_expired" }, "LINK_INVALID"],
    ["a blocked account", { status: 403, code: "user_banned" }, "ACCOUNT_BLOCKED"],
    ["an outage", { status: 503 }, "UNAVAILABLE"],
    ["a code that says nothing about the link", { code: "otp_disabled", status: 422 }, "UNAVAILABLE"],
  ])("says what happened when Auth answers %s for the link, and changes nothing", async (_name, error, code) => {
    fake.calls.verifyOtp.mockResolvedValue({ data: { session: null, user: null }, error });
    const response = await save();
    expect(await response.json()).toMatchObject({ code });
    expect(calls).toEqual([]);
  });

  it.each([
    ["the old password again", refusal(422, "same_password"), 422, "PASSWORD_SAME"],
    ["a weak password", refusal(422, "weak_password"), 422, "PASSWORD_WEAK"],
    ["a blocked account", refusal(403, "user_banned"), 403, "ACCOUNT_BLOCKED"],
    ["an outage", refusal(503), 503, "PASSWORD_UNCONFIRMED"],
    ["a refusal that is not Auth's own", refusal(403), 503, "PASSWORD_UNCONFIRMED"],
    ["no answer", () => Promise.reject(new Error("offline")), 503, "PASSWORD_UNCONFIRMED"],
    ["a demand for the current password", refusal(400, "current_password_required"), 503, "PASSWORD_UNCONFIRMED"],
  ])("after the link is spent, answers %s with a refusal that needs a new link, ends the link's session and signs nobody out", async (_name, reply, status, code) => {
    await signInAs(victim);
    replies.set("PUT user", reply);
    const response = await save();
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    expect(calls.filter(({ what }) => what.startsWith("POST logout")).map(({ what, token }) => [what, token])).toEqual([[LOCAL, TOKEN]]);
    expect(signedInCookie()).toBe(true);
  });

  it.each([refusal(503), refusal(403, "session_not_found"), refusal(404), () => Promise.reject(new Error("offline"))])("says the password changed but not that the other devices are out, unless Auth says so (%#)", async (reply) => {
    replies.set(GLOBAL, reply);
    const response = await save();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changed: true, signedOut: false });
  });

  it("refuses another site, and stops at the limit before Auth is asked", async () => {
    expect((await save(good, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect(fake.calls.verifyOtp).not.toHaveBeenCalled();
    for (let attempt = 0; attempt < 5; attempt += 1) await save();
    fake.calls.verifyOtp.mockClear();
    const limited = await save();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(fake.calls.verifyOtp).not.toHaveBeenCalled();
  });
});

describe("the ordinary session in this browser", () => {
  it("is ended at Auth and forgotten here, also when it is someone else's", async () => {
    const other = await signInAs(victim);
    jar.set(`${COOKIE}-code-verifier`, "left-over");
    jar.set("unrelated", "1");
    await save();
    expect(sent().slice(2)).toEqual([["GET user", other.access], [LOCAL, other.access]]);
    expect(jar.getAll()).toEqual([{ name: "unrelated", value: "1" }]);
  });

  it("does not say every device is signed out when this browser could not forget its own sign-in", async () => {
    await signInAs(victim);
    vi.spyOn(jar, "set").mockImplementation(() => { throw new Error("no cookies here"); });
    expect(await (await save()).json()).toEqual({ changed: true, signedOut: false });
  });

  it("is forgotten here even when Auth cannot end it", async () => {
    await signInAs(victim);
    replies.set(LOCAL, refusal(503));
    expect(await (await save()).json()).toEqual({ changed: true, signedOut: true });
    expect(signedInCookie()).toBe(false);
  });
});
