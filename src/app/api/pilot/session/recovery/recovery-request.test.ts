// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";

import { EMAIL, fakeAuth, post, stubAppEnvironment } from "./recovery.fixtures.test-helper";
import { recoveryRequestRoute } from "./recovery-request";

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => { stubAppEnvironment(); __resetRateLimitForTests(); log = vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

function setUp() {
  const fake = fakeAuth();
  const later: (() => Promise<void>)[] = [];
  return { ...fake, later, deps: { auth: fake.auth, later: (work: () => Promise<void>) => { later.push(work); } } };
}

async function seen(response: Response) {
  return { status: response.status, headers: [...response.headers], body: await response.text() };
}

describe("asking for a reset link", () => {
  it("answers before Auth is asked, then asks for exactly one email", async () => {
    const { calls, later, deps } = setUp();
    const response = await recoveryRequestRoute(post("", { email: `  ${EMAIL.toUpperCase()} ` }), deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: true });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(calls.resetPasswordForEmail).not.toHaveBeenCalled();
    await later[0]();
    expect(calls.resetPasswordForEmail).toHaveBeenCalledExactlyOnceWith(EMAIL);
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ["an address Auth does not know", { data: null, error: { status: 400, code: "user_not_found" } }],
    ["an address Auth just mailed", { data: null, error: { status: 429, code: "over_email_send_rate_limit" } }],
    ["a mail outage", { data: null, error: { status: 500, code: "unexpected_failure" } }],
  ])("gives %s the same answer as a known one, and logs no address", async (_name, result) => {
    const known = setUp();
    const other = setUp();
    other.calls.resetPasswordForEmail.mockResolvedValue(result);
    const first = await seen(await recoveryRequestRoute(post("", { email: EMAIL }), known.deps));
    const second = await seen(await recoveryRequestRoute(post("", { email: "nobody@example.test" }), other.deps));
    expect(second).toEqual(first);
    await other.later[0]();
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain("example.test");
    expect(JSON.stringify(log.mock.calls)).toContain(result.error.code);
  });

  it("survives a request to Auth that throws after the answer", async () => {
    const { calls, later, deps } = setUp();
    calls.resetPasswordForEmail.mockRejectedValue(new Error(`no route for ${EMAIL}`));
    await recoveryRequestRoute(post("", { email: EMAIL }), deps);
    await expect(later[0]()).resolves.toBeUndefined();
    expect(JSON.stringify(log.mock.calls)).not.toContain(EMAIL);
  });

  it.each([["another site", "https://elsewhere.example"], ["no origin", null]])("refuses a request from %s", async (_name, origin) => {
    const { later, deps } = setUp();
    const response = await recoveryRequestRoute(post("", { email: EMAIL }, { origin }), deps);
    expect(response.status).toBe(403);
    expect(later).toHaveLength(0);
  });

  it.each([{ email: "not an address" }, { email: EMAIL, redirectTo: "https://elsewhere.example" }, {}, "not json"])("refuses a body it does not know: %j", async (body) => {
    const { later, deps } = setUp();
    expect((await recoveryRequestRoute(post("", body), deps)).status).toBe(400);
    expect(later).toHaveLength(0);
  });

  it("limits requests from one address and says when to come back", async () => {
    const { later, deps } = setUp();
    for (let attempt = 0; attempt < 5; attempt += 1) expect((await recoveryRequestRoute(post("", { email: EMAIL }), deps)).status).toBe(200);
    const limited = await recoveryRequestRoute(post("", { email: EMAIL }), deps);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(later).toHaveLength(5);
  });

  it("says reset isn't available when the app has no Auth settings", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const later = vi.fn();
    const { createRecoveryAuth } = await import("./recovery-http");
    const response = await recoveryRequestRoute(post("", { email: EMAIL }), { auth: createRecoveryAuth, later });
    expect(response.status).toBe(503);
    expect(later).not.toHaveBeenCalled();
  });
});
