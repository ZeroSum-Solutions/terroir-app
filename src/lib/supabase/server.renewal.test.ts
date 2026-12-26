// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  alice, calls, jar, refusal, replies, resetFakeAuth, rewriteCookie, secondsFromNow, signInAs, signedInCookie, written,
} from "@/lib/auth/fake-auth.test-helper";

vi.mock("next/headers", () => ({ cookies: async () => jar }));
import { createClient, createClientWithTransport } from "./server";

const RENEW = "POST token?grant_type=refresh_token";
const clients = { createClient, createClientWithTransport: () => createClientWithTransport((input, init) => fetch(input, init)) };

beforeEach(() => { resetFakeAuth(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.each(Object.entries(clients))("a sign-in that is due for renewal, read with %s", (_name, create) => {
  async function read(reply?: ReturnType<typeof refusal>) {
    await signInAs(alice); rewriteCookie({ expires_at: secondsFromNow(30) });
    if (reply) replies.set(RENEW, reply);
    const { data, error } = await (await create()).auth.getUser();
    // The client also announces what it dropped, on its own time.
    await new Promise((settled) => setTimeout(settled));
    expect(calls.some(({ what }) => what === RENEW)).toBe(true);
    return { user: data.user, status: error?.status };
  }

  it("keeps the cookie when Auth throttles or fails, and still says nobody could be confirmed", async () => {
    for (const status of [429, 500, 408]) {
      expect(await read(refusal(status))).toEqual({ user: null, status });
      expect(written).toEqual([]); expect(signedInCookie()).toBe(true);
    }
  });

  it("keeps the cookie for any refusal that is not Auth's own word that the sign-in is over", async () => {
    const page = (status: number) => () => new Response("<html>blocked</html>", { status });
    for (const reply of [
      refusal(400), refusal(401), refusal(403), refusal(404), page(400), page(401), page(403), page(404), refusal(400, "request_timeout"), refusal(400, "over_request_rate_limit"),
      refusal(400, "user_banned"), refusal(400, "validation_failed"), refusal(403, "bad_jwt"), refusal(429, "refresh_token_not_found"), refusal(500, "session_not_found"),
    ]) {
      expect((await read(reply)).user).toBeNull();
      expect(written).toEqual([]); expect(signedInCookie()).toBe(true);
    }
  });

  it.each([["an empty object", {}], ["null", null], ["a string", "invalid"]] as const)(
    "keeps the cookie when a successful renewal returns %s",
    async (_what, body) => {
      expect(await read(() => Response.json(body))).toEqual({ user: null, status: 500 });
      expect(written).toEqual([]);
      expect(signedInCookie()).toBe(true);
    },
  );

  it("still removes the cookie when Auth says the sign-in is over", async () => {
    const older = () => Response.json({ code: 400, error_code: "refresh_token_not_found", msg: "refused" }, { status: 400 });
    for (const reply of [older, ...["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired"].map((code) => refusal(400, code))]) {
      expect((await read(reply)).user).toBeNull();
      expect(signedInCookie()).toBe(false);
    }
  });

  it("still writes a renewed sign-in", async () => {
    expect((await read()).user?.id).toBe(alice.id);
    expect(written).toHaveLength(1); expect(signedInCookie()).toBe(true);
  });
});
