// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PEOPLE_REFUSALS, type PeopleRefusalCode } from "@/domains/pilot/people/port";
import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { alice, calls, clock, jar, PUBLIC_KEY, recognise, refusal, replies, resetFakeAuth, signedInCookie, signInAs, victim, written } from "@/lib/auth/fake-auth.test-helper";
import { REQUEST_STORE } from "@/lib/observability/note-failure";
import { POST as changePassword } from "../account/password/route";
import { POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100";
const SERVER_KEY = "synthetic-server-key";
const [OPEN, CLOSE] = ["read_my_follows", "close_membership"].map((name) => `POST /rest/v1/rpc/${name}`);
const [WHO, CHECK, END, DELETE] = ["GET user", "POST token?grant_type=password", "POST logout?scope=local", `DELETE admin/users/${alice.id}`];
const operationKey = "00000000-0000-4000-8000-0000000000e1";

const NOT_TRIED = "Terroir can't answer right now, so this try did nothing. Try again in a moment.";
const MAYBE = "We don't know if anything was deleted. Send it again in a moment. Doing it twice does no harm.";
const REMAINS = "We couldn't confirm that your account is deleted. If you had a profile, it is closed now. Send it again in a moment. Doing it twice does no harm.";
const SIGNED_OUT = { status: 401, code: "SETUP_AUTH_REQUIRED", message: "You aren't signed in any more. If you sent this before, your account may be deleted already. Sign in to find out." };
const DELETED = { status: 200, version: 1, kind: "delete_account", outcome: "account_deleted", replayed: false };

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const closes = (deleteAccount: boolean, replayed = false) => () => Response.json({ version: 1, kind: "delete_account", deleteAccount, replayed });
const lost = () => { throw new TypeError("fetch failed"); };
const fault = refusal(500, "unexpected_failure");
const gone = () => Response.json({});
const empty = () => Response.json(null);
const asked = () => calls.map(({ what }) => what);
let retryAfter: string | null = null;
const post = async (command: object = {}, origin: string | null = ORIGIN) => {
  const response = await POST(new Request(`${ORIGIN}/api/pilot/people`, {
    method: "POST", headers: origin === null ? {} : { Origin: origin },
    body: JSON.stringify({ version: 1, kind: "delete_account", accountId: alice.id, operationKey, currentPassword: alice.password, ...command }),
  }));
  expect(response.headers.get("cache-control")).toBe("no-store");
  retryAfter = response.headers.get("retry-after");
  return { status: response.status, ...await response.json() as { message?: string } };
};
const unavailable = (message: string) => ({ status: 503, code: "PEOPLE_UNAVAILABLE", message });
const refused = (code: PeopleRefusalCode) => ({ status: PEOPLE_REFUSALS[code].status, code, message: PEOPLE_REFUSALS[code].message });
let records: Record<string, unknown>[] = [];

beforeEach(async () => {
  resetFakeAuth(); __resetRateLimitForTests(); records = [];
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.spyOn(console, "error").mockImplementation((line: unknown) => { if (String(line).startsWith("{")) records = [...records, JSON.parse(String(line)) as Record<string, unknown>]; });
  replies.set(OPEN, raise("permission denied for function read_my_follows"));
  replies.set(CLOSE, closes(true));
  replies.set(DELETE, gone);
  // The database is ready, which the route asks once.
  await post();
  calls.length = 0;
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("an account that joining made", () => {
  it("is closed with the person's own token, then deleted with the server's key, and the browser is signed out", async () => {
    const { access } = await signInAs(alice);
    expect(await post()).toEqual(DELETED);
    expect(asked()).toEqual([WHO, CHECK, END, CLOSE, DELETE]);
    expect(calls.map(({ token }) => token)).toEqual([access, null, expect.stringMatching(/^check-access/u), access, SERVER_KEY]);
    expect(calls.map(({ apikey }) => apikey)).toEqual([PUBLIC_KEY, PUBLIC_KEY, PUBLIC_KEY, PUBLIC_KEY, SERVER_KEY]);
    expect(calls[3].body).toEqual({ p_operation_key: operationKey });
    // The row stays, because past work points at it.
    expect(calls[4].body).toEqual({ should_soft_delete: true });
    // The password goes to Auth's check and nowhere else.
    expect(calls.filter(({ body }) => JSON.stringify(body).includes(alice.password)).map(({ what }) => what)).toEqual([CHECK]);
    expect([signedInCookie(), records]).toEqual([false, []]);
  });

  it("is deleted by the same command sent again, also when the database only repeats its answer", async () => {
    await signInAs(alice);
    replies.set(DELETE, refusal(403, "not_admin"));
    expect(await post()).toEqual(unavailable(REMAINS));
    // The sign-in stays, or nobody could send it again.
    expect([signedInCookie(), written]).toEqual([true, []]);
    replies.set(DELETE, gone); replies.set(CLOSE, closes(true, true));
    calls.length = 0;
    expect(await post()).toEqual({ ...DELETED, replayed: true });
    expect(asked().slice(-2)).toEqual([CLOSE, DELETE]);
    expect(signedInCookie()).toBe(false);
  });

  it.each<[string, (() => Response) | (() => Response)[], number, object]>([
    ["a fault, then it works", [fault as () => Response, gone], 2, DELETED],
    ["a lost answer, then it works", [lost, gone], 2, DELETED],
    ["gone already", refusal(404, "user_not_found") as () => Response, 1, DELETED],
    ["a lost answer about an account that is gone", [lost, refusal(404, "user_not_found") as () => Response], 2, DELETED],
    ["two faults", [fault as () => Response, fault as () => Response], 2, unavailable(REMAINS)],
    ["two lost answers", [lost, lost], 2, unavailable(REMAINS)],
    ["an empty answer, then it is gone", [empty, refusal(404, "user_not_found") as () => Response], 2, DELETED],
    ["two empty answers", [empty, empty], 2, unavailable(REMAINS)],
    ["an address where Auth isn't", () => Response.json({ message: "no Route matched with those values" }, { status: 404 }), 1, unavailable(REMAINS)],
    ["a refusal", refusal(401, "bad_jwt") as () => Response, 1, unavailable(REMAINS)],
    ["too many requests", refusal(429, "over_request_rate_limit") as () => Response, 1, unavailable(REMAINS)],
  ])("asks Auth twice at most, and never says that nothing was deleted: %s", async (_, reply, times, answer) => {
    await signInAs(alice);
    replies.set(DELETE, reply);
    expect(await post()).toEqual(answer);
    expect(asked().filter((what) => what === DELETE)).toHaveLength(times);
    expect(signedInCookie()).toBe(answer !== DELETED);
  });

  it("is deleted all the same when the cookie can't be cleared, and that is written down", async () => {
    await signInAs(alice);
    vi.spyOn(jar, "set").mockImplementation(() => { throw new TypeError("no cookies here"); });
    expect(await post()).toEqual(DELETED);
    expect(records).toEqual([expect.objectContaining({ route: "/api/pilot/people", operation: "POST", errorName: "TypeError" })]);
  });
});

describe("an account that a restaurant uses, or that joining did not make", () => {
  it("only closes its profile, and stays signed in", async () => {
    await signInAs(alice);
    replies.set(CLOSE, closes(false));
    expect(await post()).toEqual({ ...DELETED, outcome: "membership_closed" });
    expect(asked()).toEqual([WHO, CHECK, END, CLOSE]);
    expect([signedInCookie(), written]).toEqual([true, []]);
  });
});

describe("before anything is deleted", () => {
  it("checks the password of the person who is signed in, and says when it is wrong", async () => {
    await signInAs(alice);
    expect(await post({ currentPassword: victim.password })).toEqual(refused("PEOPLE_PASSWORD_WRONG"));
    expect(asked()).toEqual([WHO, CHECK, WHO]);
    expect(calls[1].body).toMatchObject({ email: alice.email, password: victim.password });
    expect(signedInCookie()).toBe(true);
  });

  it("stops for another account than the one on the page, before any password is tried", async () => {
    await signInAs(alice);
    expect(await post({ accountId: victim.id })).toEqual({ status: 409, code: "ACCOUNT_CHANGED", message: "Someone else is signed in on this device now, so this wasn't done." });
    replies.set(WHO, () => Response.json({ id: alice.id, aud: "authenticated" }));
    expect(await post()).toEqual({ status: 409, code: "NO_EMAIL", message: "This account has no email address, so we can't check its password. This try did nothing." });
    expect(asked()).toEqual([WHO, WHO]);
  });

  it("stops when the email and password open another account now", async () => {
    await signInAs(alice);
    recognise("other", victim);
    replies.set(CHECK, () => Response.json({ access_token: "other", refresh_token: "other", token_type: "bearer", expires_in: 3600, user: { id: victim.id, email: alice.email } }));
    expect(await post()).toEqual(SIGNED_OUT);
    expect(asked()).toEqual([WHO, CHECK, END]);
    // A check's session that won't end is written down here too.
    replies.set(END, fault);
    expect(await post()).toEqual(SIGNED_OUT);
    expect(records).toEqual([expect.objectContaining({ errorCode: "CHECK_SESSION_LEFT_OPEN" })]);
  });

  it.each<[string, () => Response, object]>([
    ["is gone", refusal(403, "session_not_found") as () => Response, SIGNED_OUT],
    ["can't be asked for", fault as () => Response, { status: 503, code: "PEOPLE_UNAVAILABLE", message: NOT_TRIED }],
  ])("doesn't call a password wrong when another try has just deleted the account, and the sign-in %s", async (_, second, answer) => {
    await signInAs(alice);
    let times = 0;
    const owner = () => Response.json({ id: alice.id, email: alice.email, aud: "authenticated" });
    replies.set(WHO, () => (times += 1) === 1 ? owner() : second());
    expect(await post({ currentPassword: "the right one a moment ago" })).toEqual(answer);
  });

  it("counts the guesses for the account, and says how long to wait without a word about an earlier try", async () => {
    await signInAs(alice);
    const wait = (time: string) => ({ status: 429, code: "PEOPLE_TOO_MANY_ATTEMPTS", message: `Too many attempts, so this one wasn't tried. Wait ${time}, then try again.` });
    for (let round = 0; round < 2; round += 1) {
      for (let tries = 0; tries < 5; tries += 1) expect(await post({ currentPassword: "a guess" })).toMatchObject({ code: "PEOPLE_PASSWORD_WRONG" });
      expect(await post()).toEqual(wait("a minute"));
      clock.now += 61_000;
    }
    calls.length = 0;
    expect([await post(), retryAfter]).toEqual([wait("13 minutes"), "778"]);
    expect(asked()).toEqual([WHO]);
  });

  it("counts nobody's guesses for someone else", async () => {
    await signInAs(alice);
    for (let tries = 0; tries < 6; tries += 1) await post({ currentPassword: "a guess" });
    await signInAs(victim);
    expect(await post({ accountId: victim.id, currentPassword: "a guess" })).toEqual(refused("PEOPLE_PASSWORD_WRONG"));
  });

  it("says when to come back when Auth is busy", async () => {
    await signInAs(alice);
    replies.set(CHECK, refusal(429, "over_request_rate_limit"));
    expect(await post()).toMatchObject({ status: 429, code: "PEOPLE_TOO_MANY_ATTEMPTS", message: expect.stringContaining("Wait a minute") as string });
    expect(retryAfter).toBeNull();
    expect(asked()).toEqual([WHO, CHECK]);
  });

  it("counts guesses together with those at the page that changes the password", async () => {
    await signInAs(alice);
    const change = () => changePassword(new Request(`${ORIGIN}/api/pilot/account/password`, {
      method: "POST", headers: { Origin: ORIGIN },
      body: JSON.stringify({ accountId: alice.id, currentPassword: "a guess", newPassword: "synthetic-Next-2", confirmation: "synthetic-Next-2" }),
    }));
    for (let tries = 0; tries < 3; tries += 1) expect((await change()).status).toBe(400);
    for (let tries = 0; tries < 2; tries += 1) expect(await post({ currentPassword: "a guess" })).toEqual(refused("PEOPLE_PASSWORD_WRONG"));
    expect([(await post()).status, (await change()).status]).toEqual([429, 429]);
  });

  it("does nothing for a page of another site, or one that doesn't say where it comes from", async () => {
    await signInAs(alice);
    for (const origin of [null, "null", "https://elsewhere.example", `${ORIGIN}.elsewhere.example`]) expect(await post({}, origin)).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    expect(calls).toEqual([]);
  });

  it("needs a sign-in", async () => {
    expect(await post()).toEqual(SIGNED_OUT);
    expect(calls).toEqual([]);
  });
});

describe("what is said when something fails", () => {
  it.each<[string, () => void, string[]]>([
    ["nobody can tell who is signed in", () => replies.set(WHO, fault), [WHO]],
    ["the password can't be checked", () => replies.set(CHECK, fault), [WHO, CHECK]],
    ["the check gets no answer", () => replies.set(CHECK, lost), [WHO, CHECK]],
    ["the check's answer is empty", () => replies.set(CHECK, () => Response.json(null)), [WHO, CHECK]],
    ["the server's own key is missing", () => vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", ""), [WHO, CHECK, END]],
    ["the database stays busy", () => replies.set(CLOSE, raise("deadlock detected", "40P01", 500)), [WHO, CHECK, END, CLOSE, CLOSE, CLOSE, CLOSE]],
  ])("is that this try did nothing, when %s", async (_, breaks, steps) => {
    await signInAs(alice);
    breaks();
    expect(await post()).toEqual(unavailable(NOT_TRIED));
    expect([asked(), signedInCookie()]).toEqual([steps, true]);
  });

  it("is that this try did nothing, also when Auth or the database can't be asked at all", async () => {
    await signInAs(alice);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(await post()).toEqual(unavailable(NOT_TRIED));
    vi.unstubAllEnvs(); vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN); resetFakeAuth();
    vi.resetModules();
    replies.set(OPEN, fault);
    const { POST: first } = await import("./route");
    const answer = await first(new Request(`${ORIGIN}/api/pilot/people`, {
      method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify({ version: 1, kind: "delete_account", accountId: alice.id, operationKey, currentPassword: alice.password }),
    }));
    expect(await answer.json()).toMatchObject({ message: NOT_TRIED });
  });

  it.each<[string, () => Response]>([
    ["is lost", lost], ["is a fault", raise("relation secret_table does not exist", "42P01", 404)],
    ["makes no sense", () => Response.json({ version: 1, kind: "delete_account", replayed: false })],
    ["is of another version", () => Response.json({ version: 2, kind: "delete_account", deleteAccount: true, replayed: false })],
    ["says more than it should", () => Response.json({ version: 1, kind: "delete_account", deleteAccount: true, replayed: false, but: "not now" })],
    ["is about something else", () => Response.json({ version: 1, kind: "set_consent", deleteAccount: true, replayed: false })],
  ])("is that nobody knows, when the answer about the profile %s", async (_, reply) => {
    await signInAs(alice);
    replies.set(CLOSE, reply);
    expect(await post()).toEqual(unavailable(MAYBE));
    expect(asked()).not.toContain(DELETE);
  });

  it("is that there is no profile to close, also when an earlier try closed it", async () => {
    await signInAs(alice);
    replies.set(CLOSE, raise("PEOPLE_NOT_JOINED"));
    expect(await post()).toEqual({ status: 403, code: "PEOPLE_NOT_JOINED", message: "This account has no profile, so there is nothing to close." });
    expect([asked().includes(DELETE), signedInCookie()]).toEqual([false, true]);
  });

  it("never holds that nothing was deleted, because an earlier try may have done it", async () => {
    await signInAs(alice);
    replies.set(DELETE, refusal(403, "not_admin"));
    expect(await post()).toEqual(unavailable(REMAINS));
    expect((await post({ currentPassword: "a typo" })).message).toBe("That isn't your current password, so this try did nothing.");
  });

  it.each<PeopleRefusalCode>(["SETUP_ACTOR_DISABLED", "PEOPLE_KEY_CONFLICT"])("is the database's own refusal: %s", async (code) => {
    await signInAs(alice);
    replies.set(CLOSE, raise(code));
    expect(await post()).toEqual(refused(code));
    expect([asked().includes(DELETE), signedInCookie()]).toEqual([false, true]);
  });

  it("is that the sign-in is over, when the database finds nobody signed in", async () => {
    await signInAs(alice);
    replies.set(CLOSE, raise("SETUP_AUTH_REQUIRED"));
    expect(await post()).toEqual(SIGNED_OUT);
    expect([asked().includes(DELETE), signedInCookie()]).toEqual([false, true]);
  });

  it.each<[string, () => void, object]>([
    ["the account stays", () => replies.set(DELETE, refusal(403, "not_admin")), { message: "account was not deleted", cause: { code: "not_admin" } }],
    ["nobody can tell who is signed in", () => replies.set(WHO, fault), { code: "unexpected_failure" }],
    ["the password can't be checked", () => replies.set(CHECK, refusal(500, "hook_timeout")), { code: "hook_timeout" }],
    ["nobody can tell who is signed in after a wrong password", () => {
      let times = 0;
      replies.set(CHECK, refusal(400, "invalid_credentials"));
      replies.set(WHO, () => (times += 1) === 1 ? Response.json({ id: alice.id, email: alice.email, aud: "authenticated" }) : fault() as Response);
    }, { code: "unexpected_failure" }],
  ])("names the fault for the failure record, and not the person, when %s", async (_, breaks, error) => {
    await signInAs(alice);
    const store = { noted: null as { error: unknown } | null, upstream: null };
    vi.stubGlobal(REQUEST_STORE as unknown as string, { getStore: () => store });
    breaks();
    expect(await post()).toMatchObject({ status: 503 });
    expect(store.noted?.error).toMatchObject(error);
  });

  it("puts no password, address, token or key in an answer or in any line that is written down", async () => {
    let lines: string[] = [];
    const plain = (value: unknown) => value instanceof Error ? `${value.stack} ${JSON.stringify(value.cause)}` : JSON.stringify(value);
    for (const level of ["error", "warn", "log", "info", "debug"] as const) vi.spyOn(console, level).mockImplementation((...line: unknown[]) => { lines = [...lines, line.map(plain).join(" ")]; });
    const breaks: [string, () => Response][] = [
      [WHO, lost], [CHECK, lost], [CHECK, fault as () => Response], [END, fault as () => Response], [CLOSE, lost], [CLOSE, raise(`about ${alice.email}`, "XX000", 500)],
      [DELETE, lost], [DELETE, empty], [DELETE, fault as () => Response],
    ];
    for (const [step, reply] of breaks) {
      const { access, refresh } = await signInAs(alice);
      // This one stays, so a check's session that won't end is written down.
      if (step === END) replies.set(CLOSE, closes(false));
      const before = replies.get(step);
      replies.set(step, reply);
      const answer = JSON.stringify(await post());
      lines = [...lines, answer];
      if (before) replies.set(step, before); else replies.delete(step);
      for (const secret of [alice.password, alice.email, alice.id, access, refresh, SERVER_KEY]) expect(lines.join("\n")).not.toContain(secret);
      __resetRateLimitForTests(); replies.set(CLOSE, closes(true));
    }
    expect(lines.filter((line) => line.includes("CHECK_SESSION_LEFT_OPEN"))).toHaveLength(1);
  });

  it("writes down a check's session that won't end, unless the account went with it", async () => {
    replies.set(END, fault);
    await signInAs(alice);
    replies.set(CLOSE, closes(false));
    expect(await post()).toMatchObject({ outcome: "membership_closed" });
    const left = expect.objectContaining({ route: "/api/pilot/people", operation: "POST", errorCode: "CHECK_SESSION_LEFT_OPEN" }) as object;
    expect(records).toEqual([left]);
    replies.set(CLOSE, raise("PEOPLE_NOT_JOINED"));
    expect(await post()).toMatchObject({ code: "PEOPLE_NOT_JOINED" });
    expect(records).toEqual([left, left]);
    replies.set(CLOSE, closes(true)); replies.set(DELETE, refusal(403, "not_admin"));
    expect(await post()).toEqual(unavailable(REMAINS));
    expect(records).toHaveLength(3);
    replies.set(DELETE, gone);
    expect(await post()).toEqual(DELETED);
    expect(records).toHaveLength(3);
  });
});
