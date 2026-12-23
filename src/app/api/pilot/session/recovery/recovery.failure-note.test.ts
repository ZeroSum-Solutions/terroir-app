// @vitest-environment node
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";

import { accessToken, EMAIL, post, recoveryCookieHeader, stubAppEnvironment, TOKEN_HASH } from "./recovery.fixtures.test-helper";
import { recoveryPasswordRoute } from "./recovery-password";
import { recoveryRequestRoute } from "./recovery-request";
import { recoveryVerifyRoute } from "./recovery-verify";

const PASSWORD = "synthetic-new-password";
const PATH = "/api/pilot/session/recovery";
const sink = memorySink();
const answers = new Map<string, () => Response>();
let upstream: Awaited<ReturnType<typeof serve>>;
let stop: () => void;

beforeEach(async () => {
  stubAppEnvironment();
  __resetRateLimitForTests();
  sink.records.length = 0;
  answers.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  stop = observePilotFailures(sink);
  upstream = await serve((incoming) => {
    const key = `${incoming.method} ${(incoming.url ?? "").split("?")[0]}`;
    const answer = answers.get(key);
    return typeof answer === "function" ? answer() : Response.json({ id: "synthetic", aud: "authenticated", email: EMAIL });
  });
});
afterEach(async () => { stop(); await upstream.close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const auth = () => createClient(upstream.origin, "synthetic-key", { auth: { persistSession: false, autoRefreshToken: false } }).auth;
const broken = () => { throw Object.assign(new Error(`${EMAIL} ${PASSWORD}`), { name: "AuthUnknownError" }); };
const down = () => new Response("private", { status: 502 });
const cookie = recoveryCookieHeader(accessToken("otp"));
const verify = () => post("/verify", { tokenHash: TOKEN_HASH });
const save = () => post("/password", { password: PASSWORD, confirm: PASSWORD }, { cookie });
const signOutHere = async () => undefined;

/** Runs one handler behind the real failure observer and returns its status. */
async function run(step: string, handler: () => Promise<Response>): Promise<number> {
  const server = await serve(handler);
  try {
    return (await fetch(`${server.origin}${PATH}${step}`, { method: "POST" })).status;
  } finally {
    await server.close();
  }
}

describe("a reset step that answers 503", () => {
  it.each([
    ["asking for a link", "", () => recoveryRequestRoute(post("", { email: EMAIL }), { auth: broken, later: () => undefined })],
    ["opening the link", "/verify", () => recoveryVerifyRoute(verify(), { auth: broken })],
    ["saving the password", "/password", () => recoveryPasswordRoute(save(), { auth: broken, signOutHere })],
  ])("names the error it caught while %s, and nothing private", async (_name, step, handler) => {
    expect(await run(step, handler)).toBe(503);
    expect(sink.records).toMatchObject([{ operation: "POST", errorName: "AuthUnknownError" }]);
    expect(JSON.stringify(sink.records)).not.toMatch(/guest@|synthetic/);
  });

  it.each([
    ["the link check", "POST /auth/v1/verify", "/verify", () => recoveryVerifyRoute(verify(), { auth })],
    ["the session check", "GET /auth/v1/user", "/password", () => recoveryPasswordRoute(save(), { auth, signOutHere })],
    ["the password change", "PUT /auth/v1/user", "/password", () => recoveryPasswordRoute(save(), { auth, signOutHere })],
  ])("names %s that Auth failed to answer", async (_name, call, step, handler) => {
    answers.set(call, down);
    expect(await run(step, handler)).toBe(503);
    expect(sink.records).toMatchObject([{ errorName: "AuthRetryableFetchError", errorCode: "HTTP_502" }]);
  });
});

it("records nothing for a link that was already used", async () => {
  answers.set("POST /auth/v1/verify", () => Response.json({ code: "otp_expired", msg: "synthetic" }, { status: 403 }));
  expect(await run("/verify", () => recoveryVerifyRoute(verify(), { auth }))).toBe(410);
  expect(sink.records).toEqual([]);
});
