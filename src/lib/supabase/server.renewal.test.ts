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

  it("still removes the cookie when Auth says the sign-in is over", async () => {
    expect((await read(refusal(400, "refresh_token_not_found"))).user).toBeNull();
    expect(signedInCookie()).toBe(false);
  });

  it("still writes a renewed sign-in", async () => {
    expect((await read()).user?.id).toBe(alice.id);
    expect(written).toHaveLength(1); expect(signedInCookie()).toBe(true);
  });
});
