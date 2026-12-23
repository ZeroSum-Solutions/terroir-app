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

  it.each(["", "off", "true"])("refuses a link while the switch is %j, and never asks Auth about it", async (value) => {
    vi.stubEnv("TERROIR_PASSWORD_RESET", value);
    const refused = await save();
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ code: "NOT_OFFERED" });
    expect(fake.calls.verifyOtp).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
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
    vi.spyOn(console, "error").mockImplementation(() => {});
    replies.set(GLOBAL, reply);
    const response = await save();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changed: true, signedOut: false });
  });

  describe("when Auth will not end sessions", () => {
    const LOCALS = () => calls.filter(({ what, token }) => what === LOCAL && token === TOKEN).length;
    let log: ReturnType<typeof vi.spyOn>;
    /** The Auth client writes a line of its own when no answer comes; a record is a line of JSON. */
    const recorded = () => log.mock.calls.map(([line]: unknown[]) => String(line)).filter((line: string) => line.startsWith("{")).map((line: string) => JSON.parse(line) as Record<string, unknown>);
    beforeEach(() => { log = vi.spyOn(console, "error").mockImplementation(() => {}); });
    afterEach(() => { expect(JSON.stringify(log.mock.calls)).not.toMatch(/synthetic|example\.test|00000000-/); });

    it.each([
      ["ends the link's own session by itself", refusal(503), null, 1, "OTHER_SESSIONS_LEFT_OPEN"],
      ["does not end a session that is over already", refusal(403, "session_not_found"), null, 0, "OTHER_SESSIONS_LEFT_OPEN"],
      ["tries the link's own session twice, then says it is open", refusal(503), refusal(500), 2, "RECOVERY_SESSION_LEFT_OPEN"],
      ["does the same when no answer comes", () => Promise.reject(new Error("offline")), () => Promise.reject(new Error("offline")), 2, "RECOVERY_SESSION_LEFT_OPEN"],
    ] as const)("after a change, %s, and records it once", async (_name, global, local, tries, errorCode) => {
      replies.set(GLOBAL, global);
      if (local) replies.set(LOCAL, local);
      expect(await (await save()).json()).toEqual({ changed: true, signedOut: false });
      expect(LOCALS()).toBe(tries);
      expect(recorded()).toEqual([expect.objectContaining({ route: "/api/pilot/session/recovery/password", operation: "POST", errorCode })]);
    });

    it.each([["refuses", refusal(422, "weak_password")], ["does not answer", () => Promise.reject(new Error("offline"))]])("records a link's session that stays open after Auth %s the password", async (_name, reply) => {
      replies.set("PUT user", reply);
      replies.set(LOCAL, refusal(500));
      expect((await save()).status).toBeGreaterThan(400);
      expect(LOCALS()).toBe(2);
      expect(recorded()).toEqual([expect.objectContaining({ errorCode: "RECOVERY_SESSION_LEFT_OPEN" })]);
    });

    it("records nothing when the second try ends it", async () => {
      replies.set("PUT user", refusal(422, "weak_password"));
      replies.set(LOCAL, [refusal(503)]);
      await save();
      expect(LOCALS()).toBe(2);
      expect(log).not.toHaveBeenCalled();
    });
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
