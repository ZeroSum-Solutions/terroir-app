// @vitest-environment node
// The password step with the real Auth client over a fake network: an ordinary session must never reach the change.
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";

import { accessToken, EMAIL, post, stubAppEnvironment } from "./recovery.fixtures.test-helper";
import { recoveryPasswordRoute } from "./recovery-password";

const PASSWORD = "synthetic-new-password";
const ordinary = accessToken("password", 9_999);

beforeEach(() => { stubAppEnvironment(); __resetRateLimitForTests(); });
afterEach(() => { vi.unstubAllEnvs(); });

/** Auth as it behaves: any live refresh token buys an ordinary session, and only `real` tokens are known. */
async function attempt(cookieValue: string, real: string[]) {
  const calls: string[] = [];
  const network = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    const bearer = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    calls.push(`${init?.method} ${pathname}`);
    const user = { id: "user-1", aud: "authenticated", email: EMAIL };
    if (pathname.endsWith("/token")) return Response.json({ access_token: ordinary, refresh_token: "next", expires_in: 3600, token_type: "bearer", user });
    if (!real.includes(bearer)) return Response.json({ code: "bad_jwt", message: "invalid" }, { status: 403 });
    return pathname.endsWith("/logout") ? new Response(null, { status: 204 }) : Response.json(user);
  }) as typeof fetch;
  const auth = createClient("http://127.0.0.1:58321", "synthetic-publishable-key", {
    global: { fetch: network }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }).auth;
  const response = await recoveryPasswordRoute(post("/password", { password: PASSWORD, confirm: PASSWORD }, { cookie: `terroir-recovery=${cookieValue}` }),
    { auth: () => auth, signOutHere: async () => undefined });
  return { status: response.status, calls };
}
/** The cookie as it was once written: an access token and a refresh token together. */
const pair = (token: string) => Buffer.from(JSON.stringify([token, "ordinary-refresh"])).toString("base64url");

describe("the password step against the real Auth client", () => {
  it("lets a real recovery token through and never renews it", async () => {
    const token = accessToken("otp");
    expect(await attempt(token, [token])).toEqual({ status: 200, calls: ["GET /auth/v1/user", "PUT /auth/v1/user", "POST /auth/v1/logout"] });
  });

  it.each([
    ["a forged expired token beside an ordinary refresh token", pair(accessToken("recovery", 0, -3600))],
    ["a forged live token beside an ordinary refresh token", pair(accessToken("recovery", 0))],
    ["a forged expired token", accessToken("recovery", 0, -3600)],
    ["a forged token inside the client's renewal window", accessToken("recovery", 0, 60)],
    ["the ordinary token itself", ordinary],
    ["a token whose header is not JSON", accessToken("otp").replace(/^[^.]+/, "bm90LWpzb24")],
    ["a token whose header is not text", accessToken("otp").replace(/^[^.]+/, "_____w")],
    ["a token with a part missing", accessToken("otp").replace(/\.[^.]+$/, "")],
    ["a token with a part too many", `${accessToken("otp")}.c2ln`],
  ])("refuses %s and asks Auth nothing", async (_name, cookie) => {
    expect(await attempt(cookie, [ordinary])).toEqual({ status: 403, calls: [] });
  });

  it("refuses a forged live token once Auth does not know it", async () => {
    expect(await attempt(accessToken("recovery", 0), [ordinary])).toEqual({ status: 410, calls: ["GET /auth/v1/user"] });
  });
});
