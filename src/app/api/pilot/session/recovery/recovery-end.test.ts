// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { alice, calls, COOKIE, jar, recognise, refusal, replies, resetFakeAuth, sent, signInAs, signedInCookie, victim, written } from "@/lib/auth/fake-auth.test-helper";

const noteFailure = vi.hoisted(() => vi.fn());
/** What a route left to do after its answer was sent. */
const later = vi.hoisted(() => [] as (() => Promise<void>)[]);
vi.mock("next/server", async (original) => ({ ...await original<object>(), after: (work: () => Promise<void>) => { later.push(work); } }));
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure }));
import { DELETE, POST } from "../route";
import { DELETE as END, GET } from "./route";
import { accessToken, APP, recoveryCookieHeader, stubAppEnvironment } from "./recovery.fixtures.test-helper";

const LOCAL = "POST logout?scope=local";
const CLEARED = "terroir-recovery=; Path=/api/pilot/session; Max-Age=0; HttpOnly; SameSite=Strict; Expires=Thu, 01 Jan 1970 00:00:00 GMT";
const unreachable = () => { throw new TypeError("transport detail"); };
const silent = () => new Promise<Response>(() => {});
const afterwards = () => Promise.all(later.splice(0).map((work) => work()));
let token: string;
let log: ReturnType<typeof vi.spyOn>;

const ask = (method: string, path = "", { origin = APP, cookie = recoveryCookieHeader(token), body }: { origin?: string | null; cookie?: string | null; body?: object } = {}) =>
  new Request(`${APP}/api/pilot/session${path}`, { method, headers: { ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
const LEFT_OPEN = "A password reset left open on this device was not ended.";
const lines = () => log.mock.calls.filter((call: unknown[]) => call[0] === LEFT_OPEN);
const end = (options?: Parameters<typeof ask>[2]) => END(ask("DELETE", "/recovery", options));
const signIn = (person = victim, password = person.password) => POST(ask("POST", "", { body: { email: person.email, password } }));

beforeEach(() => {
  stubAppEnvironment(); resetFakeAuth(); __resetRateLimitForTests(); noteFailure.mockClear(); later.length = 0;
  log = vi.spyOn(console, "error").mockImplementation(() => {});
  token = accessToken("otp");
  recognise(token, alice);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("ending an open reset", () => {
  it("ends that one session at Auth, takes the cookie away and leaves an ordinary sign-in alone", async () => {
    await signInAs(victim);
    const response = await end();
    expect([response.status, await response.json(), response.headers.get("cache-control")]).toEqual([200, { closed: true }, "no-store"]);
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    expect(sent()).toEqual([[LOCAL, token]]);
    expect([signedInCookie(), written]).toEqual([true, []]);
    expect(noteFailure).not.toHaveBeenCalled();
  });

  it("ends one that is too old to save a password with, because Auth still accepts it", async () => {
    token = accessToken("otp", 30 * 60);
    recognise(token, alice);
    expect((await end()).status).toBe(200);
    expect(sent()).toEqual([[LOCAL, token]]);
  });

  it.each([["is over", 403, "session_not_found"], ["belongs to a removed account", 403, "user_not_found"], ["has a token that no longer works", 403, "bad_jwt"]])("counts one that %s as ended", async (_name, status, code) => {
    replies.set(LOCAL, refusal(status, code));
    const response = await end();
    expect([response.status, response.headers.getSetCookie()]).toEqual([200, [CLEARED]]);
  });

  it.each([["no cookie", null], ["a cookie that holds no token", "terroir-recovery=%%%"]])("asks Auth nothing for %s, and still clears", async (_name, cookie) => {
    const response = await end({ cookie });
    expect([response.status, await response.json(), response.headers.getSetCookie()]).toEqual([200, { closed: true }, [CLEARED]]);
    expect(calls).toEqual([]);
  });

  it.each([["is down", refusal(502)], ["refuses without its own code", refusal(403)], ["answers with a code nobody expected", refusal(400, "validation_failed")], ["is throttled", refusal(429, "over_request_rate_limit")], ["cannot be reached", unreachable]])("says it could not confirm the end when Auth %s, and clears the cookie all the same", async (_name, reply) => {
    replies.set(LOCAL, reply);
    const response = await end();
    const body = await response.json();
    expect([response.status, body.code, response.headers.getSetCookie()]).toEqual([503, "RESET_NOT_ENDED", [CLEARED]]);
    expect(JSON.stringify(body)).not.toContain("transport detail");
    expect(noteFailure).toHaveBeenCalledOnce();
  });

  it("gives up on an Auth that never answers", async () => {
    vi.useFakeTimers();
    replies.set(LOCAL, silent);
    const answer = end();
    await vi.advanceTimersByTimeAsync(5000);
    const response = await answer;
    expect([response.status, response.headers.getSetCookie()]).toEqual([503, [CLEARED]]);
  });

  it.each([["another site", "https://example.test"], ["no origin", null]])("refuses %s, and changes nothing", async (_name, origin) => {
    const response = await end({ origin });
    expect([response.status, response.headers.getSetCookie(), calls]).toEqual([403, [], []]);
  });
});

describe("a reset that someone left open", () => {
  it("ends when another person signs in, who is then signed in as usual", async () => {
    const response = await signIn();
    expect([response.status, await response.json(), response.headers.getSetCookie()]).toEqual([200, { authenticated: true }, [CLEARED]]);
    expect(sent().filter(([what]) => what === LOCAL)).toEqual([]);
    await afterwards();
    expect(sent().filter(([what]) => what === LOCAL)).toEqual([[LOCAL, token]]);
    expect(signedInCookie()).toBe(true);
    expect((await (await GET(ask("GET", "/recovery", { cookie: null }))).json()).ready).toBe(false);
  });

  it("ends when the person who is signed in signs out, beside their own session", async () => {
    const { access } = await signInAs(victim);
    const response = await DELETE(ask("DELETE", `?account=${victim.id}`));
    expect([response.status, response.headers.getSetCookie()]).toEqual([204, [CLEARED]]);
    expect(sent()).toEqual([["GET user", access], [LOCAL, access]]);
    await afterwards();
    expect(sent().slice(2)).toEqual([[LOCAL, token]]);
    expect(signedInCookie()).toBe(false);
  });

  it("ends when nobody was signed in and sign-out is pressed", async () => {
    expect((await DELETE(ask("DELETE"))).headers.getSetCookie()).toEqual([CLEARED]);
    await afterwards();
    expect(sent()).toEqual([[LOCAL, token]]);
  });

  it.each([["nobody is signed in", null], ["the sign-in has ended", refusal(403, "session_not_found")]])("ends when “every device” is pressed but %s, which is a 401", async (_name, reply) => {
    if (reply) { await signInAs(victim); replies.set("POST logout?scope=global", reply); }
    const response = await DELETE(ask("DELETE", `?scope=everywhere&account=${victim.id}`));
    expect([response.status, response.headers.getSetCookie(), written]).toEqual([401, [CLEARED], []]);
    await afterwards();
    expect(sent().filter(([what]) => what === LOCAL)).toEqual([[LOCAL, token]]);
  });

  it("does not hold up a sign-in or a sign-out when Auth never answers for it", async () => {
    replies.set(LOCAL, silent);
    const signedIn = await signIn();
    expect([signedIn.status, signedIn.headers.getSetCookie(), signedInCookie()]).toEqual([200, [CLEARED], true]);
    replies.set(LOCAL, [() => new Response(null, { status: 204 }), silent]);
    const out = await DELETE(ask("DELETE", `?account=${victim.id}`));
    expect([out.status, out.headers.getSetCookie(), signedInCookie()]).toEqual([204, [CLEARED], false]);
    replies.set(LOCAL, silent);
    vi.useFakeTimers();
    const work = afterwards();
    await vi.advanceTimersByTimeAsync(5000);
    await work;
    expect(lines()).toHaveLength(2);
  });

  it("leaves nothing to do afterwards when no reset is open", async () => {
    expect((await POST(ask("POST", "", { cookie: null, body: { email: victim.email, password: victim.password } }))).status).toBe(200);
    expect(later).toEqual([]);
  });

  it.each([["down", refusal(502)], ["unreachable", unreachable]])("never stops a sign-in or a sign-out while Auth is %s for it, and tells the operator", async (_name, reply) => {
    replies.set(LOCAL, reply);
    const signedIn = await signIn();
    expect([signedIn.status, signedIn.headers.getSetCookie(), signedInCookie()]).toEqual([200, [CLEARED], true]);
    await afterwards();
    expect(lines()).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(LEFT_OPEN, { status: expect.toSatisfy((status) => status === null || typeof status === "number"), code: expect.toSatisfy((code) => code === null || typeof code === "string") });
    expect(JSON.stringify(log.mock.calls)).not.toContain(token);
    replies.set(LOCAL, [() => new Response(null, { status: 204 }), reply as () => Response]);
    const out = await DELETE(ask("DELETE", `?account=${victim.id}`));
    expect([out.status, out.headers.getSetCookie(), signedInCookie()]).toEqual([204, [CLEARED], false]);
    await afterwards();
    expect(lines()).toHaveLength(2);
  });

  it("stays when the sign-in or the sign-out was refused", async () => {
    expect((await signIn(victim, "wrong")).headers.getSetCookie()).toEqual([]);
    await signInAs(victim);
    replies.set(LOCAL, refusal(503));
    const response = await DELETE(ask("DELETE", `?account=${victim.id}`));
    expect([response.status, response.headers.getSetCookie()]).toEqual([503, []]);
  });

  it("still loses its cookie when Next adds the session cookies to the same answer", async () => {
    const response = await signIn();
    const merged = new NextResponse(null, response);
    merged.cookies.set(COOKIE, "session");
    const reset = merged.headers.getSetCookie().find((line) => line.startsWith("terroir-recovery="));
    expect(reset).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(reset).toContain("Path=/api/pilot/session");
  });
});
