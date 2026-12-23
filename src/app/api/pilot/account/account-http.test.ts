// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetRateLimitForTests } from "@/lib/api/rate-limit";

const mocks = vi.hoisted(() => ({ session: vi.fn(), checker: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.session }));
vi.mock("./password-check-client", () => ({ createPasswordCheckClient: mocks.checker }));
import { accountResponse, changePasswordResponse } from "./account-http";

const origin = "http://127.0.0.1:3100";
const user = { id: "account-1", email: "person@example.test", phone: "555", user_metadata: { secret: "metadata" } };
const typed = { currentPassword: "current-Secret-1", newPassword: "brand-new-Secret-2", confirmation: "brand-new-Secret-2" };

/** Every Auth call in the order it was made. */
let calls: string[];
function sessionClient(overrides: Record<string, unknown> = {}) {
  const auth = {
    getUser: vi.fn(async () => { calls.push("getUser"); return { data: { user }, error: null }; }),
    updateUser: vi.fn(async () => { calls.push("update"); return { data: { user }, error: null }; }),
    signOut: vi.fn(async ({ scope }: { scope: string }) => { calls.push(`signOut:${scope}`); return { error: null }; }),
    ...overrides,
  };
  mocks.session.mockResolvedValue({ auth });
  return auth;
}
function checkClient(overrides: Record<string, unknown> = {}) {
  const auth = {
    signInWithPassword: vi.fn(async () => { calls.push("check"); return { data: { user: { id: user.id } }, error: null }; }),
    signOut: vi.fn(async ({ scope }: { scope: string }) => { calls.push(`checkSignOut:${scope}`); return { error: null }; }),
    ...overrides,
  };
  mocks.checker.mockReturnValue({ auth });
  return auth;
}
const failing = (error: unknown) => vi.fn().mockResolvedValue({ data: { user: null }, error });

function request(body: unknown = typed, requestOrigin: string | null = origin) {
  return new Request(`${origin}/api/pilot/account/password`, {
    method: "POST", headers: { "Content-Type": "application/json", ...(requestOrigin ? { Origin: requestOrigin } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
/** Sends a change and checks the two things every answer must hold: never stored, never repeating a typed password. */
async function change(body?: unknown, requestOrigin?: string | null) {
  const response = await changePasswordResponse(request(body, requestOrigin));
  const text = await response.text();
  for (const secret of Object.values(typed)) expect(text).not.toContain(secret);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, body: JSON.parse(text) as Record<string, unknown>, headers: response.headers };
}

beforeEach(() => {
  calls = [];
  __resetRateLimitForTests();
  mocks.session.mockReset(); mocks.checker.mockReset();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("who is signed in", () => {
  it("returns only the verified id and email, never stored", async () => {
    sessionClient();
    const response = await accountResponse();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ accountId: "account-1", email: "person@example.test" });
  });

  it("names an account without an email as having none", async () => {
    sessionClient({ getUser: vi.fn().mockResolvedValue({ data: { user: { id: "account-1", email: "" } }, error: null }) });
    expect(await (await accountResponse()).json()).toEqual({ accountId: "account-1", email: null });
  });

  it("separates signed out from an Auth that cannot say", async () => {
    for (const [error, status] of [[{ status: 400, name: "AuthSessionMissingError" }, 401], [{ status: 403 }, 401], [null, 401], [{ status: 0 }, 503], [{ status: 502 }, 503], [{ status: 429 }, 503]] as const) {
      sessionClient({ getUser: failing(error) });
      expect((await accountResponse()).status).toBe(status);
    }
    mocks.session.mockRejectedValue(new Error("connection detail"));
    const response = await accountResponse();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("connection detail");
  });
});

describe("changing the password", () => {
  it("checks the current password for the session's own email, changes it, then signs out the other devices", async () => {
    const session = sessionClient(); const checker = checkClient();
    const result = await change();
    expect(result).toMatchObject({ status: 200, body: { changed: true, otherDevicesSignedOut: true } });
    expect(checker.signInWithPassword).toHaveBeenCalledExactlyOnceWith({ email: user.email, password: typed.currentPassword });
    expect(session.updateUser).toHaveBeenCalledExactlyOnceWith({ password: typed.newPassword });
    expect(calls).toEqual(["getUser", "check", "checkSignOut:local", "update", "signOut:others"]);
  });

  it("refuses a missing or foreign origin before Auth", async () => {
    expect((await change(typed, null)).status).toBe(403);
    expect((await change(typed, "https://example.test")).status).toBe(403);
    expect(mocks.session).not.toHaveBeenCalled(); expect(mocks.checker).not.toHaveBeenCalled();
  });

  it("answers 401 when signed out and 503 when Auth cannot say, changing nothing", async () => {
    for (const [error, status] of [[{ status: 400, name: "AuthSessionMissingError" }, 401], [{ status: 0 }, 503]] as const) {
      const session = sessionClient({ getUser: failing(error) }); checkClient();
      expect((await change()).status).toBe(status);
      expect(session.updateUser).not.toHaveBeenCalled(); expect(mocks.checker).not.toHaveBeenCalled();
    }
  });

  it("gives one plain message for a wrong current password and changes nothing", async () => {
    for (const error of [{ status: 400, code: "invalid_credentials", message: "Invalid login credentials" }, { status: 400, message: "Invalid login credentials" }]) {
      const session = sessionClient(); checkClient({ signInWithPassword: failing(error) });
      expect(await change()).toMatchObject({ status: 400, body: { code: "CURRENT_PASSWORD_WRONG", message: "Your current password isn't right, so nothing was changed. Try again." } });
      expect(session.updateUser).not.toHaveBeenCalled(); expect(session.signOut).not.toHaveBeenCalled();
    }
  });

  it("never calls a password wrong when the check itself failed", async () => {
    for (const [error, status, code] of [
      [{ status: 503 }, 503, "PASSWORD_UNAVAILABLE"], [{ name: "AuthRetryableFetchError", status: 0 }, 503, "PASSWORD_UNAVAILABLE"],
      [{ status: 400, code: "captcha_failed" }, 503, "PASSWORD_UNAVAILABLE"], [{ status: 403, code: "user_banned" }, 503, "PASSWORD_UNAVAILABLE"],
      [{ status: 429 }, 429, "TOO_MANY_ATTEMPTS"],
    ] as const) {
      const session = sessionClient(); checkClient({ signInWithPassword: failing(error) });
      expect(await change()).toMatchObject({ status, body: { code } });
      expect(session.updateUser).not.toHaveBeenCalled();
    }
  });

  it("changes nothing when the checked password belongs to another account", async () => {
    const session = sessionClient(); checkClient({ signInWithPassword: vi.fn().mockResolvedValue({ data: { user: { id: "account-2" } }, error: null }) });
    expect((await change()).status).toBe(401);
    expect(session.updateUser).not.toHaveBeenCalled();
  });

  it("still changes the password when the check's own session cannot be closed", async () => {
    sessionClient(); checkClient({ signOut: vi.fn().mockRejectedValue(new Error("transport")) });
    expect(await change()).toMatchObject({ status: 200, body: { changed: true } });
  });

  it("refuses unusable input in plain words before any password is checked", async () => {
    sessionClient(); checkClient();
    const cases: [unknown, string][] = [
      ["not json", "Fill in all three"], [{ ...typed, email: "other@example.test" }, "Fill in all three"], [{ currentPassword: "x" }, "Fill in all three"],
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
    expect(mocks.checker).not.toHaveBeenCalled();
  });

  it("shares the sign-in limiter: the sixth attempt in a minute reaches neither the check nor the change", async () => {
    vi.spyOn(Date, "now").mockReturnValue(100_000);
    const session = sessionClient(); const checker = checkClient({ signInWithPassword: failing({ status: 400, code: "invalid_credentials" }) });
    for (let n = 0; n < 5; n++) expect((await change()).status).toBe(400);
    const limited = await change();
    expect(limited).toMatchObject({ status: 429, body: { code: "TOO_MANY_ATTEMPTS" } });
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(checker.signInWithPassword).toHaveBeenCalledTimes(5); expect(session.updateUser).not.toHaveBeenCalled();
  });

  it("says why a new password was refused, and signs out nobody", async () => {
    for (const [error, status, words] of [
      [{ status: 422, code: "same_password" }, 400, "different from your current one"], [{ status: 422, code: "weak_password" }, 400, "too easy to guess"],
      [{ status: 422, code: "validation_failed" }, 400, "wasn't accepted"], [{ status: 400, code: "reauthentication_needed" }, 409, "sign in again"],
      [{ status: 403, code: "session_not_found" }, 401, "Sign in again"], [{ status: 429 }, 429, "nothing was changed"],
    ] as const) {
      __resetRateLimitForTests();
      const session = sessionClient({ updateUser: failing(error) }); checkClient();
      const result = await change();
      expect(result.status).toBe(status); expect(result.body.message).toContain(words);
      expect(session.signOut).not.toHaveBeenCalled();
    }
  });

  it("claims neither outcome when the change was sent and no usable answer came back", async () => {
    for (const updateUser of [failing({ status: 0 }), failing({ status: 504 }), vi.fn().mockRejectedValue(new Error("transport detail"))]) {
      sessionClient({ updateUser }); checkClient();
      expect(await change()).toMatchObject({ status: 503, body: { code: "PASSWORD_OUTCOME_UNKNOWN", message: expect.stringContaining("may or may not") } });
    }
  });

  it("reports a changed password honestly when the other devices could not be signed out", async () => {
    for (const signOut of [vi.fn().mockResolvedValue({ error: { status: 503 } }), vi.fn().mockRejectedValue(new Error("transport"))]) {
      sessionClient({ signOut }); checkClient();
      expect(await change()).toMatchObject({ status: 200, body: { changed: true, otherDevicesSignedOut: false } });
    }
  });

  it("points an account without an email away from this form", async () => {
    sessionClient({ getUser: vi.fn().mockResolvedValue({ data: { user: { id: "account-1" } }, error: null }) }); checkClient();
    expect((await change()).status).toBe(409);
    expect(mocks.checker).not.toHaveBeenCalled();
  });
});
