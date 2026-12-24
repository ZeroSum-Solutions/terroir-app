// @vitest-environment node
// A reset ends when its page is left: the server keeps nothing between the link and the new password, so there is nothing to bring back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { alice, calls, jar, recognise, resetFakeAuth } from "@/lib/auth/fake-auth.test-helper";
import { classifyPilotRoute } from "@/lib/pilot/route-policy";

import { fakeAuth, post, stubAppEnvironment, TOKEN_HASH } from "./recovery.fixtures.test-helper";
import { recoveryPasswordRoute } from "./recovery-password";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const PASSWORD = "synthetic-new-password";
let token: string;

beforeEach(() => {
  stubAppEnvironment();
  resetFakeAuth();
  __resetRateLimitForTests();
  token = "synthetic-link-session";
  recognise(token, alice);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("nothing is left open between the link and the new password", () => {
  it("has no route that reads, reopens or closes a reset", () => {
    for (const [path, method] of [["/api/pilot/session/recovery", "GET"], ["/api/pilot/session/recovery", "DELETE"], ["/api/pilot/session/recovery/verify", "POST"]]) {
      expect(classifyPilotRoute(path, method), `${method} ${path}`).toBe("denied");
    }
  });

  it("spends the link and saves the password in one request, and sets no cookie", async () => {
    const { auth, calls: authCalls, session } = fakeAuth();
    session.access_token = token;
    const response = await recoveryPasswordRoute(post("/password", { tokenHash: TOKEN_HASH, password: PASSWORD, confirm: PASSWORD }), { auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changed: true, signedOut: true });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(authCalls.verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: "recovery", token_hash: TOKEN_HASH });
    expect(calls.map(({ what }) => what)).toContain("PUT user");
  });
});
