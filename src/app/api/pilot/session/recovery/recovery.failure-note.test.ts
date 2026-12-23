// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";

import { accessToken, EMAIL, post, recoveryCookieHeader, stubAppEnvironment, TOKEN_HASH } from "./recovery.fixtures.test-helper";
import { recoveryPasswordRoute } from "./recovery-password";
import { recoveryRequestRoute } from "./recovery-request";
import { recoveryVerifyRoute } from "./recovery-verify";

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => undefined }) }));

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
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", upstream.origin);
});
afterEach(async () => { stop(); await upstream.close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const broken = () => { throw Object.assign(new Error(`${EMAIL} ${PASSWORD}`), { name: "AuthUnknownError" }); };
const down = () => new Response("private", { status: 502 });
const cookie = recoveryCookieHeader(accessToken("otp"));
const verify = () => post("/verify", { tokenHash: TOKEN_HASH });
const save = () => post("/password", { password: PASSWORD, confirm: PASSWORD }, { cookie });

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
  ])("names the error it caught while %s, and nothing private", async (_name, step, handler) => {
    expect(await run(step, handler)).toBe(503);
    expect(sink.records).toMatchObject([{ operation: "POST", errorName: "AuthUnknownError" }]);
    expect(JSON.stringify(sink.records)).not.toMatch(/guest@|synthetic/);
  });

  it.each([
    ["the link check", "POST /auth/v1/verify", "AuthRetryableFetchError", "/verify", () => recoveryVerifyRoute(verify())],
    ["the session check", "GET /auth/v1/user", "AuthRetryableFetchError", "/password", () => recoveryPasswordRoute(save())],
    ["the password change", "PUT /auth/v1/user", "AuthApiError", "/password", () => recoveryPasswordRoute(save())],
  ])("names %s that Auth failed to answer", async (_name, call, errorName, step, handler) => {
    answers.set(call, down);
    expect(await run(step, handler)).toBe(503);
    expect(sink.records).toMatchObject([{ errorName, errorCode: "HTTP_502" }]);
  });
});

it.each([
  ["opening the link", "POST /auth/v1/verify", "otp_disabled", "/verify", () => recoveryVerifyRoute(verify())],
  ["saving the password", "PUT /auth/v1/user", "current_password_required", "/password", () => recoveryPasswordRoute(save())],
])("records Auth's unexpected refusal, by its code, when %s", async (_name, call, code, step, handler) => {
  answers.set(call, () => Response.json({ code: 422, error_code: code, msg: "synthetic" }, { status: 422 }));
  expect(await run(step, handler)).toBe(503);
  expect(sink.records).toMatchObject([{ errorName: "AuthApiError", errorCode: code.toUpperCase() }]);
  expect(JSON.stringify(sink.records)).not.toContain("synthetic");
});

it("records nothing for a link that was already used", async () => {
  answers.set("POST /auth/v1/verify", () => Response.json({ code: 403, error_code: "otp_expired", msg: "synthetic" }, { status: 403 }));
  expect(await run("/verify", () => recoveryVerifyRoute(verify()))).toBe(410);
  expect(sink.records).toEqual([]);
});
