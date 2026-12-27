import { AuthApiError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTH_ATTEMPT_LIMIT, AUTH_ATTEMPT_WINDOW_MS } from "@/lib/auth/attempt-rate-limit";
import { checkCurrentPassword, PASSWORD_GUESS_LIMIT } from "@/lib/auth/current-password";

const auth = vi.hoisted(() => ({ signInWithPassword: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/auth/stateless-client", () => ({
  createStatelessAuthClient: () => ({ auth: { signInWithPassword: auth.signInWithPassword, admin: { signOut: auth.signOut } } }),
}));

let people = 0;
let person: { id: string; email: string };
const opens = (id: string) => ({ data: { user: { id }, session: { access_token: "check-token" } }, error: null });
const refuses = (status: number, code?: string) => ({ data: { user: null, session: null }, error: new AuthApiError("no", status, code) });

beforeEach(() => {
  vi.resetAllMocks();
  auth.signOut.mockResolvedValue({ error: null });
  person = { id: `person-${people += 1}`, email: "person@example.test" };
});
afterEach(() => { vi.useRealTimers(); });

describe("the check of a person's current password", () => {
  it("accepts the password that opens this exact account, and ends the session it opened", async () => {
    auth.signInWithPassword.mockResolvedValue(opens(person.id));
    await expect(checkCurrentPassword(person, "right")).resolves.toEqual({ refused: null, leftOpen: null });
    expect(auth.signInWithPassword).toHaveBeenCalledExactlyOnceWith({ email: person.email, password: "right" });
    expect(auth.signOut).toHaveBeenCalledExactlyOnceWith("check-token", "local");
  });

  it("says when its own session would not end, whether or not the password was right", async () => {
    const stuck = new AuthApiError("down", 500, "unexpected_failure");
    auth.signOut.mockResolvedValue({ error: stuck });
    auth.signInWithPassword.mockResolvedValueOnce(opens(person.id)).mockResolvedValueOnce(opens("another-person"));
    await expect(checkCurrentPassword(person, "right")).resolves.toEqual({ refused: null, leftOpen: stuck });
    await expect(checkCurrentPassword(person, "right")).resolves.toEqual({ refused: "someone_else", leftOpen: stuck });
  });

  it.each([
    ["Auth's own word for it", refuses(400, "invalid_credentials"), { refused: "wrong" }],
    ["an older server's 400 without a code", refuses(400), { refused: "wrong" }],
    ["a throttle", refuses(429, "over_request_rate_limit"), { refused: "too_many" }],
    ["a 400 about something else", refuses(400, "email_not_confirmed"), { refused: "unavailable", cause: expect.objectContaining({ code: "email_not_confirmed" }) }],
    ["a fault that borrows the word for a wrong password", refuses(500, "invalid_credentials"), { refused: "unavailable", cause: expect.objectContaining({ status: 500 }) }],
    ["a fault", refuses(500, "unexpected_failure"), { refused: "unavailable", cause: expect.objectContaining({ status: 500 }) }],
  ])("reads %s, and has no session to end", async (_what, answer, expected) => {
    auth.signInWithPassword.mockResolvedValue(answer);
    await expect(checkCurrentPassword(person, "guess")).resolves.toEqual({ ...expected, leftOpen: null });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("stops asking Auth after five tries in a minute and ten in a quarter of an hour, for this account only", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    auth.signInWithPassword.mockResolvedValue(refuses(400, "invalid_credentials"));
    const guess = async (times: number) => { for (let i = 0; i < times; i += 1) await checkCurrentPassword(person, "guess"); };

    await guess(AUTH_ATTEMPT_LIMIT);
    await expect(checkCurrentPassword(person, "right")).resolves.toEqual({ refused: "too_many", retryAfterSeconds: 60, leftOpen: null });
    vi.setSystemTime(Date.now() + AUTH_ATTEMPT_WINDOW_MS);
    await guess(PASSWORD_GUESS_LIMIT - AUTH_ATTEMPT_LIMIT);
    vi.setSystemTime(Date.now() + AUTH_ATTEMPT_WINDOW_MS);
    await expect(checkCurrentPassword(person, "right")).resolves.toEqual({ refused: "too_many", retryAfterSeconds: 13 * 60, leftOpen: null });
    expect(auth.signInWithPassword).toHaveBeenCalledTimes(PASSWORD_GUESS_LIMIT);

    const other = { id: `${person.id}-other`, email: person.email };
    auth.signInWithPassword.mockResolvedValue(opens(other.id));
    await expect(checkCurrentPassword(other, "right")).resolves.toEqual({ refused: null, leftOpen: null });
  });
});
