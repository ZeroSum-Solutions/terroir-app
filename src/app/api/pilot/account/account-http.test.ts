// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_BUCKETS, __resetRateLimitForTests, rateLimit } from "@/lib/api/rate-limit";
import { safeErrorName } from "@/lib/observability/failure-report";
import {
  PUBLIC_KEY, alice, calls, clock, cookieBreakers, jar, refusal, replies, resetFakeAuth, rewriteCookie, secondsFromNow, sent, signInAs, signedInCookie, victim, written,
} from "@/lib/auth/fake-auth.test-helper";

const noteFailure = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure }));
import { POST as signInRoute } from "@/app/api/pilot/session/route";
import { AUTH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS, __forgetSignInsForTests } from "@/lib/auth/attempt-rate-limit";
import { PASSWORD_GUESS_LIMIT, accountResponse, changePasswordResponse } from "./account-http";

const origin = "http://127.0.0.1:3100";
const typed = { accountId: alice.id, currentPassword: alice.password, newPassword: "brand-new-Secret-2", confirmation: "brand-new-Secret-2" };
const CHECK = "POST token?grant_type=password";
const RENEW = "POST token?grant_type=refresh_token";
/** What a gateway in between answers: no word of Auth's own. */
const page = (status: number) => () => new Response("<html>blocked</html>", { status });
/** Answers to "whose token is this" that name no account. */
const nobody = [{}, [], { id: "" }, { id: 7 }, { user: { email: alice.email } }].map((body) => () => Response.json(body));
/** An answer with no object in it, which says nothing about the sign-in. */
const nothing = (status: number) => () => Response.json(null, { status });
/** A failure that breaks off while its words are read. */
const cutOff = (status: number) => () => new Response(new ReadableStream({ start: (body) => body.error(new TypeError("cut off")) }), { status });
const unreachable = () => { throw new TypeError("transport detail"); };

function request(body: unknown = typed, requestOrigin: string | null = origin, address = "192.0.2.1") {
  return new Request(`${origin}/api/pilot/account/password`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-real-ip": address, ...(requestOrigin ? { Origin: requestOrigin } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
/** Checks what every answer must hold: never stored, no typed password or word of Auth's in it, and a 503 leaves its cause. */
async function change(...args: Parameters<typeof request>) {
  noteFailure.mockClear();
  const response = await changePasswordResponse(request(...args));
  const text = await response.text();
  for (const secret of [typed.currentPassword, typed.newPassword, "transport detail", "refused\""]) expect(text).not.toContain(secret);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(noteFailure.mock.calls.length > 0).toBe(response.status === 503);
  return { status: response.status, body: JSON.parse(text) as Record<string, unknown>, headers: response.headers };
}
/** Failure records written to stderr. */
const records = () => vi.mocked(console.error).mock.calls.filter(([line]) => String(line).startsWith("{")).map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
const asked = (what: string) => calls.filter((call) => call.what === what).length;

beforeEach(() => {
  resetFakeAuth();
  __resetRateLimitForTests(); __forgetSignInsForTests();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  // The one header whose address counts, once the server is told to trust it.
  vi.stubEnv("TERROIR_CLIENT_ADDRESS_HEADER", "x-real-ip");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("who is signed in", () => {
  it("returns only the verified id and email, never stored", async () => {
    await signInAs(alice);
    const response = await accountResponse();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ accountId: alice.id, email: alice.email });
  });

  it("names an account without an email as having none", async () => {
    await signInAs(alice); replies.set("GET user", () => Response.json({ id: alice.id, email: "" }));
    expect(await (await accountResponse()).json()).toEqual({ accountId: alice.id, email: null });
  });

  it("separates signed out from an Auth that cannot say", async () => {
    expect((await accountResponse()).status).toBe(401);
    for (const [reply, status] of [[refusal(403, "session_not_found"), 401], [refusal(401), 503], [page(401), 503], [nothing(200), 503], [nothing(401), 503], [refusal(502), 503], [refusal(429), 503], [unreachable, 503]] as const) {
      await signInAs(alice); replies.set("GET user", reply);
      const response = await accountResponse();
      expect(response.status).toBe(status); expect(await response.text()).not.toContain("transport detail");
    }
  });

  it("never answers with an account that Auth did not name", async () => {
    for (const reply of nobody) {
      noteFailure.mockClear(); await signInAs(alice); replies.set("GET user", reply);
      expect((await accountResponse()).status).toBe(503); expect(noteFailure).toHaveBeenCalledOnce(); expect(signedInCookie()).toBe(true);
    }
  });

  it("takes a refused token as refused only in a refusal, so a fault never ends a sign-in", async () => {
    for (const status of [408, 429, 500]) {
      replies.clear(); await signInAs(alice); replies.set("GET user", refusal(status, "bad_jwt")); replies.set(RENEW, refusal(400, "refresh_token_already_used"));
      expect((await accountResponse()).status, String(status)).toBe(503); expect(asked(RENEW)).toBe(0); expect(signedInCookie()).toBe(true);
    }
  });

  it("keeps the person signed in when Auth throttles or fails a renewal, and names the failure", async () => {
    for (const reply of [refusal(429), refusal(500), refusal(400), page(400), page(401), refusal(403), page(404), refusal(400, "request_timeout"), refusal(400, "user_banned"), nothing(200), nothing(400), cutOff(400)]) {
      noteFailure.mockClear(); await signInAs(alice); rewriteCookie({ expires_at: secondsFromNow(30) }); replies.set(RENEW, reply);
      expect((await accountResponse()).status).toBe(503);
      expect(signedInCookie()).toBe(true); expect(written).toEqual([]); expect(noteFailure).toHaveBeenCalledOnce();
    }
    replies.clear();
    expect((await accountResponse()).status).toBe(200); expect(written).toHaveLength(1);
  });

  it("says signed out for a renewal only in Auth's own words for it", async () => {
    for (const code of ["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired"]) {
      await signInAs(alice); rewriteCookie({ expires_at: secondsFromNow(30) }); replies.set(RENEW, refusal(400, code));
      expect((await accountResponse()).status, code).toBe(401); expect(written).toEqual([]);
    }
  });

  it("renews once when Auth no longer accepts a token the cookie calls fresh, and lets that answer decide", async () => {
    await signInAs(alice); rewriteCookie({ access_token: "expired" });
    expect(await (await accountResponse()).json()).toEqual({ accountId: alice.id, email: alice.email });
    expect(sent().map(([what]) => what)).toEqual(["GET user", RENEW, "GET user"]); expect(written).toHaveLength(1);
    for (const [reply, status] of [[refusal(400, "refresh_token_not_found"), 401], [refusal(500), 503], [refusal(400), 503], [nothing(200), 503]] as const) {
      await signInAs(alice); rewriteCookie({ access_token: "expired" }); replies.set(RENEW, reply);
      expect((await accountResponse()).status).toBe(status); expect(signedInCookie()).toBe(true); expect(written).toEqual([]);
    }
    // A renewed token refused in turn says something is wrong with Auth, not that the sign-in is over.
    replies.clear(); await signInAs(alice); replies.set("GET user", refusal(403, "bad_jwt"));
    expect((await accountResponse()).status).toBe(503); expect(asked("GET user")).toBe(2);
    // A renewal refused that way is not tried again: the client has let the session go by then, and would call it missing.
    replies.clear(); await signInAs(alice); rewriteCookie({ expires_at: secondsFromNow(30) }); replies.set(RENEW, refusal(403, "bad_jwt"));
    expect((await accountResponse()).status).toBe(503); expect(asked(RENEW)).toBe(1); expect(signedInCookie()).toBe(true);
  });
});

describe("one token for the whole change", () => {
  it("checks, changes and signs out the others with the token whose owner Auth named, and writes no cookie", async () => {
    const { access } = await signInAs(alice);
    expect(await change()).toMatchObject({ status: 200, body: { changed: true, otherDevicesSignedOut: true } });
    expect(sent()).toEqual([["GET user", access], [CHECK, null], ["POST logout?scope=local", "check-access-2"], ["PUT user", access], ["POST logout?scope=others", access]]);
    expect(calls[1].body).toMatchObject({ email: alice.email, password: alice.password });
    expect(calls[3].body).toEqual({ password: typed.newPassword, current_password: alice.password });
    // The person's own token and the public key do all of it.
    expect(new Set(calls.map((call) => call.apikey))).toEqual(new Set([PUBLIC_KEY]));
    expect(written).toEqual([]);
  });

  it("never swaps to another person's token when a mixed cookie crosses its expiry between the check and the change", async () => {
    const { refresh } = await signInAs(victim);
    const { access } = await signInAs(alice);
    // Alice's token and the victim's refresh token, one second outside the client's 90 second margin.
    rewriteCookie({ refresh_token: refresh, expires_at: secondsFromNow(91) });
    replies.set(CHECK, [() => { clock.now += 10_000; replies.delete(CHECK); return Response.json({ access_token: "check", refresh_token: "check", token_type: "bearer", expires_in: 3600, user: { id: alice.id } }); }]);
    expect((await change()).status).toBe(200);
    expect(asked(RENEW)).toBe(0);
    for (const what of ["GET user", "PUT user", "POST logout?scope=others"]) expect(sent()).toContainEqual([what, access]);
    expect(asked("PUT user")).toBe(1); expect(written).toEqual([]);
  });

  it("treats a mixed cookie that is already due as the person it renews into, and asks for that person's password", async () => {
    const { refresh } = await signInAs(victim);
    await signInAs(alice);
    rewriteCookie({ refresh_token: refresh, expires_at: secondsFromNow(30) });
    expect(await change()).toMatchObject({ status: 409, body: { code: "ACCOUNT_CHANGED" } });
    expect((await change({ ...typed, accountId: victim.id })).body.code).toBe("CURRENT_PASSWORD_WRONG");
    expect(asked("PUT user")).toBe(0);
  });

  it("renews once when due, keeps the renewed sign-in in the browser and uses its token throughout", async () => {
    await signInAs(alice); rewriteCookie({ expires_at: secondsFromNow(30) });
    expect((await change()).status).toBe(200);
    expect(asked(RENEW)).toBe(1);
    const renewed = "renewed-access-2";
    for (const what of ["GET user", "PUT user", "POST logout?scope=others"]) expect(sent()).toContainEqual([what, renewed]);
    // Written once, by the renewal; the change itself adds nothing.
    expect(written).toHaveLength(1); expect(written[0].maxAge).not.toBe(0);
  });

  it("reads the typed passwords before it reads the session, so a slow body can't age the session", async () => {
    await signInAs(alice);
    expect((await change("not json")).status).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe("whose password", () => {
  it("refuses with 409 when the form was showing someone else, before any password is checked", async () => {
    await signInAs(victim);
    expect(await change()).toMatchObject({ status: 409, body: { code: "ACCOUNT_CHANGED", message: expect.stringContaining("nothing was changed") } });
    expect(sent().map(([what]) => what)).toEqual(["GET user"]);
    expect(signedInCookie()).toBe(true); expect(written).toEqual([]);
  });

  it("changes nothing when the checked password belongs to another account, and ends that check too", async () => {
    await signInAs(alice);
    replies.set(CHECK, () => Response.json({ access_token: "other", refresh_token: "other", token_type: "bearer", expires_in: 3600, user: { id: victim.id } }));
    expect((await change()).status).toBe(401);
    expect(asked("PUT user")).toBe(0); expect(sent()).toContainEqual(["POST logout?scope=local", "other"]);
  });

  it("refuses a missing or foreign origin before Auth", async () => {
    expect((await change(typed, null)).status).toBe(403);
    expect((await change(typed, "https://example.test")).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("refuses with 403 when either origin is null or unusable, and never throws", async () => {
    for (const from of ["null", "not an origin", ""]) expect((await change(typed, from)).status).toBe(403);
    for (const app of ["foo://localhost/", "not a url", "http://app.example.test", `${origin}/path`]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", app);
      for (const from of ["null", app, origin]) expect((await change(typed, from)).status, `${app} ${from}`).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("answers 401 when signed out and 503 when Auth cannot say, changing nothing and leaving the cookie", async () => {
    expect((await change()).status).toBe(401);
    for (const [reply, status] of [[refusal(403, "session_not_found"), 401], [refusal(403), 503], [refusal(502), 503], [nobody[0], 503], [unreachable, 503]] as const) {
      __resetRateLimitForTests(); await signInAs(alice); replies.set("GET user", reply);
      expect((await change()).status).toBe(status);
      expect(sent().map(([what]) => what)).toEqual(["GET user"]); expect(signedInCookie()).toBe(true);
    }
  });

  it("treats a cookie that can't be read or renewed from as signed out, not as a failure", async () => {
    for (const broken of cookieBreakers()) {
      await signInAs(alice); broken();
      expect(await change()).toMatchObject({ status: 401, body: { code: "SIGNED_OUT" } }); expect((await accountResponse()).status).toBe(401);
      expect(calls).toEqual([]);
    }
  });

  it("points an account without an email away from this form", async () => {
    await signInAs(alice); replies.set("GET user", () => Response.json({ id: alice.id }));
    expect(await change()).toMatchObject({ status: 409, body: { code: "NO_EMAIL" } });
    expect(asked(CHECK)).toBe(0);
  });
});

describe("checking the current password", () => {
  it("gives one plain message for a wrong one and changes nothing", async () => {
    for (const reply of [refusal(400, "invalid_credentials"), refusal(400)]) {
      await signInAs(alice); replies.set(CHECK, reply);
      expect(await change()).toMatchObject({ status: 400, body: { code: "CURRENT_PASSWORD_WRONG", message: "Your current password isn't right, so nothing was changed. Try again." } });
      expect(sent().map(([what]) => what)).toEqual(["GET user", CHECK]); replies.clear();
    }
  });

  it("never calls a password wrong when the check itself failed", async () => {
    for (const [reply, status, code] of [
      [refusal(503), 503, "PASSWORD_UNAVAILABLE"], [unreachable, 503, "PASSWORD_UNAVAILABLE"], [refusal(400, "captcha_failed"), 503, "PASSWORD_UNAVAILABLE"],
      [refusal(403, "user_banned"), 503, "PASSWORD_UNAVAILABLE"], [refusal(429), 429, "TOO_MANY_ATTEMPTS"],
    ] as const) {
      __resetRateLimitForTests(); replies.clear(); await signInAs(alice); replies.set(CHECK, reply);
      expect(await change()).toMatchObject({ status, body: { code } });
      expect(asked("PUT user")).toBe(0);
    }
  });

  it("tries once more to end the check's own session when Auth answers with an error, and no further", async () => {
    const END = "POST logout?scope=local";
    for (const first of [refusal(500), refusal(404), unreachable]) {
      __resetRateLimitForTests(); replies.clear(); await signInAs(alice); replies.set(END, [first]);
      expect((await change()).status).toBe(200);
      expect(asked(END)).toBe(2); expect(records()).toEqual([]);
    }
    __resetRateLimitForTests(); replies.clear(); await signInAs(alice); replies.set(END, refusal(500));
    expect((await change()).status).toBe(200); expect(asked(END)).toBe(2);
    // Signing out the other devices ended it after all.
    expect(records()).toEqual([]);
    __resetRateLimitForTests(); replies.clear(); await signInAs(alice); replies.set(END, refusal(403, "session_not_found"));
    expect((await change()).status).toBe(200); expect(asked(END)).toBe(1); expect(records()).toEqual([]);
  });

  it("records a check session that stays open, once, whatever the answer is", async () => {
    const other = () => Response.json({ access_token: "other", refresh_token: "other", token_type: "bearer", expires_in: 3600, user: { id: victim.id } });
    for (const [what, reply, status] of [["PUT user", refusal(422, "weak_password"), 400], ["PUT user", unreachable, 503], ["POST logout?scope=others", refusal(503), 200], [CHECK, other, 401]] as const) {
      __resetRateLimitForTests(); replies.clear(); vi.mocked(console.error).mockClear(); await signInAs(alice);
      replies.set("POST logout?scope=local", refusal(500)); replies.set(what, reply);
      expect((await change()).status).toBe(status);
      // With nothing about whose it is.
      expect(records()).toEqual([expect.objectContaining({ route: "/api/pilot/account/password", operation: "POST", errorCode: "CHECK_SESSION_LEFT_OPEN" })]);
      expect(JSON.stringify(records())).not.toContain(alice.id);
    }
  });

  it("refuses unusable input in plain words before any password is checked", async () => {
    await signInAs(alice);
    const cases: [unknown, string][] = [
      ["not json", "Fill in all three"], [{ ...typed, email: "other@example.test" }, "Fill in all three"], [{ currentPassword: "x" }, "Fill in all three"], [{ ...typed, accountId: undefined }, "Fill in all three"],
      [{ ...typed, currentPassword: "" }, "Enter your current password"], [{ ...typed, newPassword: "seven77", confirmation: "seven77" }, "at least 8 characters"],
      [{ ...typed, newPassword: "é".repeat(37), confirmation: "é".repeat(37) }, "new password is too long"],
      [{ ...typed, confirmation: "brand-new-Secret-3" }, "don't match"],
      [{ ...typed, newPassword: typed.currentPassword, confirmation: typed.currentPassword }, "different from your current one"],
    ];
    for (const [body, words] of cases) {
      const result = await change(body);
      expect(result.status).toBe(400); expect(result.body.message).toContain(words);
    }
    expect((await change({ ...typed, currentPassword: "x".repeat(20000) })).status).toBe(413);
    expect(calls).toEqual([]);
  });
});

describe("limits on guessing", () => {
  const guess = { ...typed, currentPassword: "a-wrong-guess" };

  it("lets one account try five times a minute, from whichever addresses", async () => {
    await signInAs(alice);
    for (let n = 0; n < 5; n++) expect((await change(guess, origin, `192.0.2.${n + 1}`)).status).toBe(400);
    const limited = await change(guess, origin, "192.0.2.9");
    expect(limited).toMatchObject({ status: 429, body: { code: "TOO_MANY_ATTEMPTS", message: expect.stringContaining("Wait a minute") } });
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(asked(CHECK)).toBe(5);
    clock.now += 60_000;
    expect((await change()).status).toBe(200);
  });

  it("never lets sign-in tries from the same address use up a change, or changes use up sign-ins", async () => {
    const tryToSignIn = async (email: string, password: string) => (await signInRoute(new Request(`${origin}/api/pilot/session`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "x-real-ip": "192.0.2.1" }, body: JSON.stringify({ email, password }),
    }))).status;
    await signInAs(alice);
    for (let n = 0; n < 5; n++) expect(await tryToSignIn("nobody@example.test", "a-wrong-guess")).toBe(401);
    expect(await tryToSignIn(victim.email, victim.password)).toBe(429);
    expect((await change()).status).toBe(200);
    __resetRateLimitForTests();
    for (let n = 0; n < 5; n++) expect((await change(guess)).status).toBe(400);
    expect((await change(guess)).status).toBe(429);
    expect(await tryToSignIn(victim.email, victim.password)).toBe(200);
  });

  it("still lets a signed-in person change theirs when strangers have filled the sign-in limiter", async () => {
    await signInAs(alice);
    for (let n = 0; n < MAX_BUCKETS + AUTH_ATTEMPT_LIMIT; n++) rateLimit(`stranger-${n}`, AUTH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS, clock.now, "auth-attempt");
    expect((await change()).status).toBe(200);
  });

  it("limits guesses at one account across addresses, and leaves other accounts alone", async () => {
    await signInAs(alice);
    for (let n = 0; n < PASSWORD_GUESS_LIMIT; n++) {
      if (n === 5) clock.now += 60_000;
      expect((await change(guess, origin, `192.0.2.${n + 1}`)).status).toBe(400);
    }
    clock.now += 60_000;
    const limited = await change(typed, origin, "198.51.100.1");
    expect(limited).toMatchObject({ status: 429, body: { code: "TOO_MANY_ATTEMPTS", message: expect.stringContaining("Wait 13 minutes") } });
    expect(limited.headers.get("Retry-After")).toBe("780");
    expect(asked(CHECK)).toBe(PASSWORD_GUESS_LIMIT); expect(asked("PUT user")).toBe(0);
    await signInAs(victim);
    expect((await change({ ...typed, accountId: victim.id, currentPassword: victim.password }, origin, "198.51.100.2")).status).toBe(200);
  });
});

describe("what the change answers", () => {
  it("says why a new password was refused, and signs out nobody", async () => {
    for (const [reply, status, words] of [
      [refusal(422, "same_password"), 400, "different from your current one"], [refusal(422, "weak_password"), 400, "too easy to guess"],
      [() => Response.json({ code: 422, error_code: "weak_password", msg: "refused" }, { status: 422 }), 400, "too easy to guess"],
      [refusal(422, "validation_failed"), 400, "wasn't accepted"], [refusal(400, "reauthentication_needed"), 409, "sign in again"],
      [refusal(403, "session_not_found"), 401, "Sign in again"], [refusal(429), 429, "nothing was changed"],
    ] as const) {
      __resetRateLimitForTests(); replies.clear(); await signInAs(alice); replies.set("PUT user", reply);
      const result = await change();
      expect(result.status).toBe(status); expect(result.body.message).toContain(words);
      expect(asked("POST logout?scope=others")).toBe(0);
    }
  });

  it("gives the wrong-password message when Auth itself refuses the current password at the change", async () => {
    for (const code of ["current_password_invalid", "current_password_required"]) {
      __resetRateLimitForTests(); replies.clear(); await signInAs(alice); replies.set("PUT user", refusal(400, code));
      expect(await change()).toMatchObject({ status: 400, body: { code: "CURRENT_PASSWORD_WRONG", message: "Your current password isn't right, so nothing was changed. Try again." } });
      expect(asked("POST logout?scope=others")).toBe(0); expect(signedInCookie()).toBe(true);
    }
  });

  it("keeps a refusal of the person apart from an ended sign-in and from a bad password", async () => {
    for (const reply of [refusal(403, "user_banned"), refusal(404, "some_new_code")]) {
      replies.clear(); await signInAs(alice); replies.set("PUT user", reply);
      expect(await change()).toMatchObject({ status: 503, body: { code: "PASSWORD_UNAVAILABLE", message: expect.stringContaining("Nothing was changed") } });
    }
  });

  it("claims neither outcome when the change was sent and no usable answer came back", async () => {
    for (const reply of [refusal(504), refusal(500), page(400), page(403), page(404), page(422), unreachable]) {
      __resetRateLimitForTests(); replies.clear(); await signInAs(alice); replies.set("PUT user", reply);
      expect(await change()).toMatchObject({ status: 503, body: { code: "PASSWORD_OUTCOME_UNKNOWN", message: expect.stringContaining("may or may not") } });
      expect(safeErrorName(noteFailure.mock.calls[0][0])).toBe(reply === unreachable ? "TypeError" : "AuthApiError");
    }
  });

  it("says the other devices are signed out only when Auth said so", async () => {
    for (const reply of [refusal(401), refusal(403), refusal(404), refusal(403, "session_not_found"), refusal(503), unreachable]) {
      __resetRateLimitForTests(); replies.clear(); await signInAs(alice); replies.set("POST logout?scope=others", reply);
      expect(await change()).toMatchObject({ status: 200, body: { changed: true, otherDevicesSignedOut: false } });
    }
  });
});
