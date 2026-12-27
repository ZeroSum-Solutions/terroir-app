// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COOKIE, PUBLIC_KEY, alice, calls, cookieBreakers, jar, refusal, replies, resetFakeAuth, rewriteCookie, secondsFromNow, sent, signInAs, signedInCookie, victim, written,
} from "@/lib/auth/fake-auth.test-helper";

const noteFailure = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure }));
import { DELETE } from "./route";

const origin = "http://127.0.0.1:3100";
const HERE = "POST logout?scope=local";
const EVERYWHERE = "POST logout?scope=global";
const RENEW = "POST token?grant_type=refresh_token";
const unreachable = () => { throw new TypeError("transport detail"); };
async function leave(query = "", from = origin) {
  noteFailure.mockClear();
  const response = await DELETE(new Request(`${origin}/api/pilot/session${query}`, { method: "DELETE", headers: { Origin: from } }));
  // A 503 leaves its cause for the failure record.
  expect(noteFailure.mock.calls.length > 0).toBe(response.status === 503);
  return response;
}
const everywhere = (account = alice.id) => leave(`?scope=everywhere&account=${account}`);

beforeEach(() => {
  resetFakeAuth();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("DELETE /api/pilot/session", () => {
  it("ends this device's session once, with its own token and the public key, then clears its cookies only", async () => {
    const { access } = await signInAs(alice);
    jar.set(`${COOKIE}.0`, "piece"); jar.set(`${COOKIE}-other`, "kept"); jar.set("unrelated", "kept"); written.length = 0;
    const response = await leave(`?account=${alice.id}`);
    expect(response.status).toBe(204); expect(response.headers.get("cache-control")).toBe("no-store");
    expect(sent()).toEqual([["GET user", access], [HERE, access]]);
    expect(new Set(calls.map((call) => call.apikey))).toEqual(new Set([PUBLIC_KEY]));
    expect(written.map(({ name, maxAge }) => [name, maxAge])).toEqual([[COOKIE, 0], [`${COOKIE}.0`, 0]]);
  });

  it("ends every session only for the explicit scope and a named account", async () => {
    const { access } = await signInAs(alice);
    for (const query of ["?scope=everywhere", "?scope=all", "?scope=", "?account=", `?scope=everywhere&scope=everywhere&account=${alice.id}`, `?account=${alice.id}&account=${alice.id}`, `?scope=everywhere&account=${alice.id}&x=1`, "?x=1"]) {
      expect((await leave(query)).status, query).toBe(400);
    }
    expect((await leave(`?scope=everywhere&account=${alice.id}`, "https://example.test")).status).toBe(403);
    expect(calls).toEqual([]);
    expect((await everywhere()).status).toBe(204);
    expect(sent()).toEqual([["GET user", access], [EVERYWHERE, access]]); expect(signedInCookie()).toBe(false);
  });

  it("refuses with 409 and ends nothing when someone else is signed in than the screen showed", async () => {
    await signInAs(victim);
    for (const answer of [await everywhere(), await leave(`?account=${alice.id}`)]) expect(answer.status).toBe(409);
    expect(sent().map(([what]) => what)).toEqual(["GET user", "GET user"]); expect(written).toEqual([]);
  });

  it("refuses with 403 when either origin is null or unusable, and never throws", async () => {
    for (const from of ["null", "not an origin", ""]) expect((await leave("", from)).status).toBe(403);
    for (const app of ["foo://localhost/", "not a url", "http://app.example.test", `${origin}/path`]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", app);
      for (const from of ["null", app, origin]) expect((await leave("", from)).status, `${app} ${from}`).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("never reports every device signed out unless Auth said so", async () => {
    for (const [reply, status] of [[refusal(403, "session_not_found"), 401], [refusal(404, "user_not_found"), 401], [refusal(401), 503], [refusal(403, "bad_jwt"), 503], [refusal(403), 503], [refusal(404), 503], [refusal(503), 503], [refusal(429), 503], [unreachable, 503]] as const) {
      await signInAs(alice); replies.set(EVERYWHERE, reply);
      const response = await everywhere();
      expect(response.status).toBe(status); expect(await response.text()).not.toContain("transport detail");
      expect(written).toEqual([]);
    }
  });

  it("asks for a new sign-in before every device when this one has already ended", async () => {
    expect((await everywhere()).status).toBe(401);
    await signInAs(alice); replies.set("GET user", refusal(403, "session_not_found"));
    expect((await everywhere()).status).toBe(401); expect(sent().map(([what]) => what)).toEqual(["GET user"]);
  });

  it("counts a sign-in that is already over as signed out here, once its cookies are gone", async () => {
    expect((await leave()).status).toBe(204);
    for (const [what, reply] of [["GET user", refusal(403, "session_not_found")], [HERE, refusal(403, "session_not_found")], [HERE, refusal(404, "user_not_found")]] as const) {
      replies.clear(); await signInAs(alice); replies.set(what, reply);
      expect((await leave()).status).toBe(204); expect(signedInCookie()).toBe(false);
    }
    // Due for renewal, and Auth no longer accepts its refresh token.
    replies.clear(); await signInAs(alice); rewriteCookie({ refresh_token: "ended", expires_at: secondsFromNow(30) });
    expect((await leave()).status).toBe(204); expect(signedInCookie()).toBe(false);
  });

  it("lets a person leave when their cookie can't be read or renewed from", async () => {
    for (const broken of cookieBreakers()) {
      await signInAs(alice); broken();
      expect((await everywhere()).status).toBe(401); expect(signedInCookie()).toBe(true);
      expect((await leave()).status).toBe(204); expect(signedInCookie()).toBe(false);
    }
  });

  it("says any other failure and keeps the cookies, so \"still signed in\" is true", async () => {
    for (const [what, reply] of [["GET user", refusal(401)], ["GET user", refusal(403)], ["GET user", refusal(502)], ["GET user", () => Response.json({})], ["GET user", refusal(500, "bad_jwt")], [HERE, refusal(401)], [HERE, refusal(403, "bad_jwt")], [HERE, refusal(403)], [HERE, refusal(404)], [HERE, refusal(503)], [HERE, unreachable]] as const) {
      replies.clear(); await signInAs(alice); replies.set(what, reply);
      expect((await leave()).status).toBe(503); expect(signedInCookie()).toBe(true); expect(written).toEqual([]);
    }
    // The Auth client drops its session when a renewal is throttled. That must not reach the browser.
    for (const reply of [refusal(429), refusal(400), refusal(401), () => new Response("<html>blocked</html>", { status: 400 })]) {
      replies.clear(); await signInAs(alice); rewriteCookie({ expires_at: secondsFromNow(30) }); replies.set(RENEW, reply);
      expect((await leave()).status).toBe(503); expect(signedInCookie()).toBe(true); expect(written).toEqual([]);
    }
  });

  it("ends the session behind an expired token that the cookie calls fresh", async () => {
    await signInAs(alice); rewriteCookie({ access_token: "expired" });
    expect((await leave(`?account=${alice.id}`)).status).toBe(204);
    expect(sent()).toEqual([["GET user", "expired"], [RENEW, null], ["GET user", "renewed-access-2"], [HERE, "renewed-access-2"]]); expect(signedInCookie()).toBe(false);
  });
});
