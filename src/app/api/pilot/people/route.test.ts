// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AGE_RULE, MEMBER_CONSENT, MEMBER_MARK } from "@/domains/pilot/people/port";
import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { consumeAuthAttempt } from "@/lib/auth/attempt-rate-limit";
import { alice, calls, jar, PUBLIC_KEY, refusal, replies, resetFakeAuth, signInAs, victim, written } from "@/lib/auth/fake-auth.test-helper";
import { REQUEST_STORE } from "@/lib/observability/note-failure";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));
/** What the route left for after its answer. */
const later = vi.hoisted((): Promise<void>[] => []);
vi.mock("next/server", async (original) => ({ ...await original<object>(), after: (work: Promise<void>) => { later[later.length] = work; } }));

const ORIGIN = "http://127.0.0.1:3100";
const SERVER_KEY = "synthetic-server-key";
const RPC = "POST /rest/v1/rpc/";
/** Asked once, until the database has what joining needs. */
const OPEN = `${RPC}read_member_records`;
const [ANNOUNCE, MAKE, LOOK, SIGN_IN, JOIN, SIGN_OUT, ME] =
  [`${RPC}open_member_signup`, "POST admin/users", "GET admin/users/id", "POST token?grant_type=password", `${RPC}join_terroir`, "POST logout?scope=local", `${RPC}read_my_membership`];

const details = {
  handle: "invented_person", displayName: "Invented Person",
  age: { oldEnough: true, ruleVersion: AGE_RULE.version, country: "ES" }, consent: { agreed: true, version: MEMBER_CONSENT.version },
};
const form = { version: 1, kind: "create_account", email: "New.Person@example.test", password: "an invented password", ...details };
const profile = { memberId: "00000000-0000-4000-8000-0000000000c1", handle: details.handle, displayName: details.displayName, audience: "followers", profileVersion: 1 };
const tenantId = "00000000-0000-4000-8000-0000000000d1";
const joined = { version: 1, kind: "join", replayed: false, outcome: "joined", tenantId, profile };
const command = { version: 1, kind: "join", accountId: alice.id, operationKey: "00000000-0000-4000-8000-0000000000e1", ...details };
const me = { version: 1, view: "me", state: "joined", accountId: alice.id, marked: false, tenantId, profile, ageConfirmed: true, consent: "given" };

const settled = async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(setImmediate); };
/** Lets every wait pass until `work` is over, and says how long that took. */
async function timed<T>(work: Promise<T>): Promise<[T, number]> {
  let [over, millis] = [false, 0];
  void work.catch(() => {}).then(() => { over = true; });
  for (await settled(); !over; await settled()) { await vi.advanceTimersByTimeAsync(10); millis += 10; }
  return [await work, millis];
}
const send = (body: RequestInit["body"], origin: string | null = ORIGIN) => POST(new Request(`${ORIGIN}/api/pilot/people`, {
  method: "POST", body, headers: origin === null ? {} : { Origin: origin }, ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
}));
const post = async (body: unknown, origin?: string | null) => (await timed(send(typeof body === "string" ? body : JSON.stringify(body), origin)))[0];
const get = (query: string) => GET(new Request(`${ORIGIN}/api/pilot/people${query}`));
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const asked = () => calls.map(({ what }) => what.replace(/[\da-f-]{36}$/u, "id"));
const lastBody = (what: string) => calls.findLast((call) => call.what === what)!.body!;
/** What a database function raises: the code is the message. */
const raise = (message: string, code = "P0001", status = 400) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const slowly = (millis: number, reply: () => Response) => () => new Promise<Response>((resolve) => { setTimeout(() => resolve(reply()), millis); });
let records: string[] = [];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  resetFakeAuth(); __resetRateLimitForTests(); later.length = 0; records = [];
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.spyOn(console, "error").mockImplementation((line: unknown) => { records.push(String(line)); });
  replies.set(ANNOUNCE, () => new Response(null, { status: 204 }));
  replies.set(MAKE, () => Response.json({ id: lastBody(MAKE).id, aud: "authenticated" }));
  replies.set(SIGN_IN, () => Response.json({ access_token: "new-access", refresh_token: "new-refresh", token_type: "bearer", expires_in: 3600, user: { id: lastBody(MAKE).id } }));
  replies.set(SIGN_OUT, () => new Response(null, { status: 204 }));
  replies.set(JOIN, says(joined));
  replies.set(ME, says(me));
  replies.set(OPEN, raise("permission denied for function read_member_records", "42501", 401));
  await get("?view=me");
  calls.length = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("before the database can close a profile again", () => {
  const missing = raise("Could not find the function public.read_member_records", "PGRST202", 404);
  /** The route as a server that has just started. */
  const fresh = async () => { vi.resetModules(); calls.length = 0; return await import("./route"); };
  const sendTo = (route: { POST: typeof POST }, body: unknown) => route.POST(new Request(`${ORIGIN}/api/pilot/people`, { method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify(body) }));
  const look = (route: { GET: typeof GET }) => route.GET(new Request(`${ORIGIN}/api/pilot/people?view=me`));

  it("is not ready for anyone, makes no account and joins nobody", async () => {
    replies.set(OPEN, missing);
    const route = await fresh();
    for (const signedIn of [false, true]) {
      if (signedIn) { replies.delete(SIGN_IN); await signInAs(alice); }
      for (const response of [await look(route), await sendTo(route, form), await sendTo(route, command)]) {
        expect(await told(response)).toMatchObject({ status: 503, code: "not_ready" });
      }
    }
    expect(new Set(asked())).toEqual(new Set([OPEN]));
  });

  it("opens by itself once the database is ready, and does not ask again", async () => {
    replies.set(OPEN, missing);
    const route = await fresh();
    expect(await told(await look(route))).toMatchObject({ code: "not_ready" });
    replies.set(OPEN, raise("permission denied for function read_member_records", "42501", 401));
    expect((await look(route)).status).toBe(401);
    replies.set(OPEN, missing);
    expect((await look(route)).status).toBe(401);
    expect(asked()).toEqual([OPEN, OPEN]);
  });

  it.each<[string, () => Response]>([
    ["no answer", () => { throw new TypeError("fetch failed"); }], ["a fault", raise("schema cache", "PGRST002", 503)],
    ["a fault that names a function", raise("function does not exist", "42883", 404)], ["an answer nobody may have", says([])],
    ["a lost right on something else", raise("permission denied for schema public", "42501", 401)],
  ])("makes no account and joins nobody while nobody can tell, and asks again: %s", async (_, reply) => {
    const route = await fresh();
    replies.delete(SIGN_IN); await signInAs(alice);
    for (const [send, message] of [
      [() => sendTo(route, form), "Terroir can't answer right now, so nothing was saved. Try again in a moment."],
      [() => sendTo(route, command), "Terroir can't answer right now, so nothing was saved. Try again in a moment."],
      [() => look(route), "We can't show this right now. Try again in a moment."],
    ] as const) {
      // Only the first question fails: what comes after it would work.
      replies.set(OPEN, [reply, raise("permission denied for function read_member_records", "42501", 401)]);
      calls.length = 0;
      expect(await told(await send())).toEqual({ status: 503, code: "PEOPLE_UNAVAILABLE", message });
      expect(asked()).toEqual([OPEN]);
    }
    expect((await look(route)).status).toBe(200);
  });

  it("says the same when the server has no address for the database", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const route = await fresh();
    expect(await told(await look(route))).toMatchObject({ status: 503, message: "We can't show this right now. Try again in a moment." });
    expect(await told(await sendTo(route, command))).toMatchObject({ status: 503, message: expect.stringContaining("nothing was saved") as string });
  });
});

describe("making an account", () => {
  const MADE = { status: 200, version: 1, kind: "create_account", next: "sign_in" };

  it("announces the id, makes a marked account under it, joins it and hands out no session", async () => {
    const response = await post(form);
    expect(await told(response)).toEqual(MADE);
    expect(vi.getTimerCount(), "a client that keeps a timer is never let go").toBe(0);
    expect(calls.map(({ what, token }) => [what, token])).toEqual([
      [ANNOUNCE, SERVER_KEY], [MAKE, SERVER_KEY], [SIGN_IN, null], [JOIN, "new-access"], [SIGN_OUT, "new-access"],
    ]);
    expect(calls[2]?.apikey).toBe(PUBLIC_KEY);
    const { id, ...account } = lastBody(MAKE);
    expect(lastBody(ANNOUNCE)).toEqual({ p_account_id: id });
    expect(account).toEqual({ email: "new.person@example.test", password: form.password, email_confirm: true, app_metadata: { [MEMBER_MARK]: true } });
    expect(lastBody(JOIN)).toEqual({
      p_operation_key: expect.any(String), p_handle: details.handle, p_display_name: details.displayName, p_old_enough: true,
      p_age_version: AGE_RULE.version, p_country: "ES", p_agreed: true, p_consent_version: MEMBER_CONSENT.version,
    });
    expect([written, response.headers.get("set-cookie"), records]).toEqual([[], null, []]);
  });

  it("gives one answer, at one moment, whatever became of the account", async () => {
    const fault = () => Response.json({ message: "no" }, { status: 500 });
    const all = [ANNOUNCE, MAKE, SIGN_IN, JOIN, SIGN_OUT];
    /** The first answer about the new account is lost, and the second says that its email is in use: by whom, Auth tells by id. */
    const lostAnswer = (look: () => Response | Promise<Response>) => () => {
      replies.set(MAKE, [refusal(504), refusal(422, "email_exists")]);
      replies.set(ANNOUNCE, () => { replies.set(`GET admin/users/${String(lastBody(ANNOUNCE).p_account_id)}`, look); return new Response(null, { status: 204 }); });
    };
    const stories: [string, () => void, string[], string[]][] = [
      ["a new email", () => {}, all, []],
      // Its password is not tried and its account is not joined.
      ["an email in use", () => replies.set(MAKE, refusal(422, "email_exists")), [ANNOUNCE, MAKE], []],
      ["two forms at once", lostAnswer(refusal(404, "user_not_found")), [ANNOUNCE, MAKE, MAKE, LOOK], []],
      ["an account whose first answer was lost", lostAnswer(() => Response.json({ id: lastBody(ANNOUNCE).p_account_id })), [ANNOUNCE, MAKE, MAKE, LOOK, SIGN_IN, JOIN, SIGN_OUT], []],
      ["an account that Auth gives another id", lostAnswer(says({ id: victim.id })), [ANNOUNCE, MAKE, MAKE, LOOK], [""]],
      ["an account that Auth gives no id", lostAnswer(says({})), [ANNOUNCE, MAKE, MAKE, LOOK], [""]],
      ["nobody can tell whose email it is", lostAnswer(refusal(500, "unexpected_failure")), [ANNOUNCE, MAKE, MAKE, LOOK], ["UNEXPECTED_FAILURE"]],
      ["a taken handle", () => replies.set(JOIN, raise("PEOPLE_HANDLE_TAKEN", "23505", 409)), all, []],
      ["a sign-in that fails", () => replies.set(SIGN_IN, refusal(429, "over_request_rate_limit")), [ANNOUNCE, MAKE, SIGN_IN], ["OVER_REQUEST_RATE_LIMIT"]],
      ["a sign-in as someone else", () => replies.set(SIGN_IN, says({ access_token: "other-access", refresh_token: "other", token_type: "bearer", expires_in: 3600, user: { id: victim.id } })), [ANNOUNCE, MAKE, SIGN_IN, SIGN_OUT], [""]],
      ["joining refused", () => replies.set(JOIN, raise("SAFETY_NOT_OPEN", "42501", 403)), all, [""]],
      ["joining that fails", () => replies.set(JOIN, fault), all, [""]],
      ["a session that won't end", () => replies.set(SIGN_OUT, refusal(500, "unexpected_failure")), [...all, SIGN_OUT], ["CHECK_SESSION_LEFT_OPEN"]],
      ["a slow account", () => replies.set(MAKE, slowly(9000, () => Response.json({ id: lastBody(MAKE).id }))), all, []],
      ["a slow account that is not made", () => replies.set(MAKE, slowly(9000, refusal(500, "unexpected_failure") as () => Response)), [ANNOUNCE, MAKE, MAKE], ["UNEXPECTED_FAILURE"]],
      ["an email in use, found late", () => replies.set(MAKE, slowly(9000, refusal(422, "email_exists") as () => Response)), [ANNOUNCE, MAKE], []],
      ["an email refused too late", () => replies.set(MAKE, slowly(9000, refusal(400, "email_address_invalid") as () => Response)), [ANNOUNCE, MAKE], [""]],
      ["a slow join", () => replies.set(JOIN, slowly(9000, () => Response.json(joined))), all, []],
    ];
    const working = new Map(replies);
    for (const [story, happens, steps, recorded] of stories) {
      replies.clear(); working.forEach((reply, what) => replies.set(what, reply));
      calls.length = 0; later.length = 0; records = []; __resetRateLimitForTests();
      happens();
      const [response, millis] = await timed(send(JSON.stringify(form)));
      expect([story, await told(response), millis]).toEqual([story, MADE, 1500]);
      await timed(Promise.all(later));
      expect([story, asked()]).toEqual([story, steps]);
      expect([story, records.map((record) => (JSON.parse(record) as { errorCode: string | null }).errorCode ?? "")]).toEqual([story, recorded]);
      expect(records.join(), story).not.toMatch(/person@|password|invented/iu);
    }
  });

  it("asks Auth again for the same announced account, and never for another", async () => {
    replies.set(MAKE, [refusal(500, "unexpected_failure"), () => Response.json({ id: lastBody(MAKE).id })]);
    expect(await told(await post(form))).toEqual(MADE);
    const ids = calls.filter(({ what }) => what === MAKE).map(({ body }) => body!.id);
    expect(ids).toEqual([lastBody(ANNOUNCE).p_account_id, lastBody(ANNOUNCE).p_account_id]);
  });

  it("says that it doesn't know when no account is known to be made, and joins nobody", async () => {
    const unsure = { status: 503, code: "PEOPLE_UNAVAILABLE", message: expect.stringContaining("We don't know if your account was made.") as string };
    replies.set(MAKE, refusal(500, "unexpected_failure"));
    expect(await told(await post(form))).toEqual(unsure);
    replies.set(MAKE, says({ id: victim.id, aud: "authenticated" }));
    expect(await told(await post(form)), "an Auth server that chose the id itself").toEqual(unsure);
    expect(asked()).not.toContain(SIGN_IN);
    expect(records, "the answer itself carries the failure").toEqual([]);
  });

  it("says that nothing was saved when it had not begun", async () => {
    const nothing = { status: 503, code: "PEOPLE_UNAVAILABLE", message: expect.stringContaining("nothing was saved") as string };
    for (const reply of [raise("MEMBER_ACCOUNT_EXISTS", "23505", 409), raise("PEOPLE_REQUEST_INVALID"), raise("no function", "PGRST202", 404)]) {
      replies.set(ANNOUNCE, reply);
      calls.length = 0;
      expect(await told(await post(form))).toEqual(nothing);
      expect(asked()).toEqual([ANNOUNCE]);
    }
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    calls.length = 0;
    expect(await told(await post(form))).toEqual(nothing);
    expect(calls).toEqual([]);
  });

  it.each(["validation_failed", "email_address_invalid"])("asks for another email when Auth doesn't take this one: %s", async (code) => {
    replies.set(MAKE, refusal(400, code));
    expect(await told(await post(form))).toMatchObject({ status: 400, code: "PEOPLE_REQUEST_INVALID" });
    await Promise.all(later);
    expect([asked(), records]).toEqual([[ANNOUNCE, MAKE], []]);
  });

  it("refuses a form that can't pass before it calls anything", async () => {
    const [young, no] = [{ ...details.age, oldEnough: false }, { ...details.consent, agreed: false }];
    for (const [change, status, code] of [
      [{ age: { ...young, ruleVersion: "age-0" } }, 409, "PEOPLE_RULES_CHANGED"], [{ consent: { ...no, version: "membership-test-0" } }, 409, "PEOPLE_RULES_CHANGED"],
      [{ age: young, consent: no }, 403, "PEOPLE_AGE_NEEDED"], [{ consent: no, handle: "terroir_help" }, 403, "PEOPLE_CONSENT_NEEDED"],
      [{ handle: "Terroir_help" }, 422, "PEOPLE_HANDLE_RESERVED"],
      [{ password: "short" }, 400, "PEOPLE_REQUEST_INVALID"], [{ accountId: alice.id }, 400, "PEOPLE_REQUEST_INVALID"], [{ displayName: "x".repeat(20_000) }, 400, "PEOPLE_REQUEST_INVALID"],
    ] as const) {
      __resetRateLimitForTests();
      expect(await told(await post({ ...form, ...change })), JSON.stringify(change).slice(0, 80)).toMatchObject({ status, code });
    }
    expect(await told(await post("{"))).toMatchObject({ status: 400, code: "PEOPLE_REQUEST_INVALID" });
    for (const origin of [null, "null", "https://elsewhere.example"]) expect(await told(await post(form, origin))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    expect(calls).toEqual([]);
  });

  it("makes no second account for someone who is signed in, and none while nobody can tell", async () => {
    replies.delete(SIGN_IN);
    await signInAs(alice);
    expect(await told(await post(form))).toMatchObject({ status: 409, code: "PEOPLE_ALREADY_SIGNED_IN" });
    replies.set("GET user", refusal(500, "unexpected_failure"));
    expect(await told(await post(form))).toMatchObject({ status: 503, message: expect.stringContaining("nothing was saved") as string });
    expect(asked()).toEqual(["GET user", "GET user"]);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(await told(await post(form))).toMatchObject({ status: 503, message: expect.stringContaining("nothing was saved") as string });
  });

  it("gives up on a form that never ends, before it calls anything", async () => {
    const [response] = await timed(send(new ReadableStream({ start: (stream) => { stream.enqueue(new TextEncoder().encode("{")); } })));
    expect(await told(response)).toMatchObject({ status: 408, code: "REQUEST_TIMEOUT", message: expect.stringContaining("nothing was saved") as string });
    expect(calls).toEqual([]);
  });

  it("stops one address at five tries a minute, whatever emails it sends, and says when to come back", async () => {
    for (let sent = 0; sent < 5; sent += 1) expect((await post({ ...form, email: `person-${sent}@example.test` })).status).toBe(200);
    expect(consumeAuthAttempt(new Headers()).ok, "signing in has its own tries").toBe(true);
    calls.length = 0;
    const response = await post(form);
    expect([Number(response.headers.get("retry-after")) > 0, await told(response)]).toEqual([true, expect.objectContaining({ status: 429, code: "PEOPLE_TOO_MANY_ATTEMPTS" })]);
    expect(calls).toEqual([]);
  });
});

describe("joining and reading where one stands", () => {
  const signIn = async () => { replies.delete(SIGN_IN); return (await signInAs(alice)).access; };

  it("joins the owner of the session with their own token and their own key", async () => {
    const token = await signIn();
    expect(await told(await post(command))).toEqual({ status: 200, ...joined });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [JOIN, token]]);
    expect(lastBody(JOIN)).toMatchObject({ p_operation_key: command.operationKey, p_handle: details.handle });
  });

  it("saves nothing for a page that shows another account, or for nobody", async () => {
    expect(await told(await post(command))).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    expect(await told(await post({ ...command, accountId: victim.id }))).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    replies.set("GET user", refusal(503));
    expect(await told(await post(command))).toMatchObject({ status: 503, message: expect.stringContaining("nothing was saved") as string });
    expect(asked()).not.toContain(JOIN);
  });

  it("passes on each lane's refusals with their words", async () => {
    await signIn();
    for (const [code, status] of [["PEOPLE_HANDLE_TAKEN", 409], ["PEOPLE_RULES_CHANGED", 409], ["PEOPLE_KEY_CONFLICT", 409], ["SETUP_ACTOR_DISABLED", 403], ["SAFETY_SUSPENDED", 403]] as const) {
      replies.set(JOIN, raise(code));
      expect(await told(await post(command))).toEqual({ status, code, message: expect.any(String) as string });
    }
  });

  it("sends a busy command again as it was, four times at most", async () => {
    await signIn();
    const busy = raise("SCOPE_GRANTS_RETRY_TRANSACTION", "40001", 500);
    replies.set(JOIN, [busy, raise("deadlock detected", "40P01", 500), raise("lock timeout", "55P03", 500), says(joined)]);
    const [response, millis] = await timed(send(JSON.stringify(command)));
    expect(await told(response)).toMatchObject({ status: 200, outcome: "joined" });
    expect(millis, "each try waits longer").toBeGreaterThanOrEqual(40 + 80 + 120);
    const bodies = calls.filter(({ what }) => what === JOIN).map(({ body }) => JSON.stringify(body));
    expect([bodies.length, new Set(bodies).size]).toEqual([4, 1]);
    calls.length = 0;
    replies.set(JOIN, busy);
    // Each time the database undid all of it.
    expect(await told(await post(command))).toMatchObject({ status: 503, code: "PEOPLE_UNAVAILABLE", message: expect.stringContaining("nothing was saved") as string });
    expect(asked().filter((what) => what === JOIN)).toHaveLength(4);
  });

  it("notes why it can't answer, for the failure record", async () => {
    const store = { noted: null as { error: unknown } | null, upstream: null };
    vi.stubGlobal(REQUEST_STORE as unknown as string, { getStore: () => store });
    await signIn();
    replies.set(JOIN, raise("relation secret_table does not exist", "42P01", 404));
    await post(command);
    expect(store.noted?.error).toMatchObject({ name: "PeopleUnavailable", cause: { code: "42P01" } });
  });

  it("does not pass on what a fault said, and never calls it a refusal", async () => {
    await signIn();
    const down = () => { throw new TypeError("fetch failed at 10.0.0.1"); };
    for (const fault of [raise("relation secret_table does not exist", "42P01", 404), raise("PEOPLE_UNKNOWN"), says({ ...joined, kind: "save_profile" }), says(null), down]) {
      replies.set(JOIN, fault);
      expect(await told(await post(command))).toEqual({ status: 503, code: "PEOPLE_UNAVAILABLE", message: expect.stringMatching(/^We don't know if this was saved\./u) as string });
      replies.set(ME, fault);
      expect(await told(await get("?view=me"))).toEqual({ status: 503, message: "We can't show this right now. Try again in a moment." });
    }
  });

  it("tells a signed-in person where they stand, and nobody else", async () => {
    expect(await told(await get("?view=me"))).toMatchObject({ status: 401 });
    expect(calls).toEqual([]);
    const token = await signIn();
    expect(await told(await get("?view=me"))).toEqual({ status: 200, ...me });
    expect(calls.at(-1)).toMatchObject({ what: ME, token });
    replies.set(ME, raise("SETUP_ACTOR_DISABLED", "42501", 403));
    expect(await told(await get("?view=me"))).toMatchObject({ status: 403, code: "SETUP_ACTOR_DISABLED" });
    replies.set("GET user", refusal(503));
    expect(await told(await get("?view=me"))).toMatchObject({ status: 503 });
  });

  it("refuses a question it can't read, and says what is not built yet", async () => {
    await signIn();
    for (const query of ["", "?view=all", "?view=me&view=me", "?view=me&id=1", "?view=person&id=1"]) expect(await told(await get(query)), query).toMatchObject({ status: 400, code: "PEOPLE_REQUEST_INVALID" });
    expect(await told(await get("?view=followers"))).toMatchObject({ status: 503, code: "not_ready" });
    expect(await told(await post({ version: 1, kind: "delete_account", accountId: alice.id, operationKey: command.operationKey, currentPassword: "x" }))).toMatchObject({ status: 503, code: "not_ready" });
    expect(calls).toEqual([]);
  });
});
