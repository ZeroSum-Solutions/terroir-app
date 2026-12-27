// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AGE_RULE, MEMBER_CONSENT, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100";
const SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [LISTS, RECORDS, ME, OWN, ANYONE, FIND] = ["read_my_follows", "read_member_records", "read_my_membership", "read_member_profile", "public_member_profile", "find_members"].map(rpc);
const [memberId, other, operationKey, tenantId] = ["c1", "c2", "e1", "d1"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);
const AT = "2030-01-01T00:00:00.000000Z";

const profile = { memberId, handle: "invented_person", displayName: "Invented Person", audience: "members", profileVersion: 2 };
const me = { version: 1, view: "me", state: "joined", accountId: alice.id, marked: true, tenantId, profile, ageConfirmed: true, consent: "given" };
const page = (id: string, isMe = false, relation: object | null = { iFollow: "no", followsMe: "no" }) => ({
  version: 1, view: "person", detail: "full", isMe, relation, person: { state: "member", memberId: id, handle: "someone_else", displayName: "Someone Else" },
});
const found = { version: 1, view: "find", people: [page(other).person] };
const records = {
  version: 1, view: "records", readAt: AT, membership: me, closedProfiles: [],
  ageConfirmations: [{ ruleVersion: AGE_RULE.version, country: "ES", confirmedAt: AT, dataRegion: "test" }], consents: [],
};

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string, cookie = "") => told(await GET(new Request(`${ORIGIN}/api/pilot/people${query}`, { headers: cookie ? { cookie } : {} })));
const post = async (command: object) => told(await POST(new Request(`${ORIGIN}/api/pilot/people`, { method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify({ version: 1, accountId: alice.id, operationKey, ...command }) })));
const signIn = async () => (await signInAs(alice)).access;
/** What a browser sends back after its person said yes on the age page. */
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

beforeEach(async () => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "a synthetic secret of enough length");
  vi.spyOn(console, "error").mockImplementation(() => {});
  replies.set(ME, says(me));
  // The database is ready, which the route asks once.
  replies.set(LISTS, raise("permission denied for function read_my_follows"));
  await GET(new Request(`${ORIGIN}/api/pilot/people?view=me`));
  replies.set(RECORDS, says(records));
  calls.length = 0;
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("what a member changes", () => {
  const age = { oldEnough: true, ruleVersion: AGE_RULE.version, country: "ES" }, consent = { agreed: false, version: MEMBER_CONSENT.version };
  const done = { version: 1, replayed: false };
  it.each([
    [{ kind: "confirm_age", age }, "confirm_member_age", { p_old_enough: true, p_age_version: AGE_RULE.version, p_country: "ES" }, { ...done, ruleVersion: AGE_RULE.version, country: "ES", confirmedAt: AT }],
    [{ kind: "save_profile", expectedVersion: 2, displayName: "Another Name", audience: "only_me" }, "save_member_profile",
      { p_expected_version: 2, p_display_name: "Another Name", p_audience: "only_me" }, { ...done, outcome: "saved", profile }],
    [{ kind: "set_consent", consent }, "set_member_consent", { p_agreed: false, p_consent_version: MEMBER_CONSENT.version }, { ...done, outcome: "saved", consent }],
    [{ kind: "follow", memberId: other }, "follow_member", { p_member_id: other }, { ...done, memberId: other, relation: { iFollow: "requested", followsMe: "no" } }],
    [{ kind: "unfollow", memberId: other }, "unfollow_member", { p_member_id: other }, { ...done, memberId: other, relation: { iFollow: "no", followsMe: "no" } }],
    [{ kind: "answer_follow", memberId: other, accept: true }, "answer_follow", { p_member_id: other, p_accept: true }, { ...done, memberId: other, relation: { iFollow: "no", followsMe: "yes" } }],
    [{ kind: "remove_follower", memberId: other }, "remove_follower", { p_member_id: other }, { ...done, memberId: other, relation: { iFollow: "no", followsMe: "no" } }],
  ])("goes to its own function, with their token and their key: $kind", async (command, name, args, answer) => {
    const token = await signIn();
    replies.set(rpc(name), says({ ...answer, kind: command.kind }));
    expect(await post(command)).toEqual({ status: 200, ...answer, kind: command.kind });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [rpc(name), token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, ...args });
    // A whole and valid answer to something else is no answer.
    replies.set(rpc(name), says({ ...done, kind: "delete_account", outcome: "membership_closed" }));
    expect(await post(command)).toMatchObject({ status: 503, code: "PEOPLE_UNAVAILABLE", message: expect.stringMatching(/^We don't know if this was saved\./u) as string });
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post({ ...command, accountId: other })).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    expect(asked()).toEqual(["GET user"]);
  });

  it("sends the yes or no that the person gave", async () => {
    await signIn();
    const no = { oldEnough: false, ruleVersion: AGE_RULE.version, country: "ES" }, yes = { agreed: true, version: MEMBER_CONSENT.version };
    const joins = { kind: "join", handle: "invented_person", displayName: "Invented Person" };
    for (const [command, name, sent] of [
      [{ kind: "confirm_age", age: no }, "confirm_member_age", { p_old_enough: false }], [{ kind: "set_consent", consent: yes }, "set_member_consent", { p_agreed: true }],
      [{ ...joins, age: no, consent: yes }, "join_terroir", { p_old_enough: false, p_agreed: true }], [{ ...joins, age, consent }, "join_terroir", { p_old_enough: true, p_agreed: false }],
      [{ kind: "answer_follow", memberId: other, accept: false }, "answer_follow", { p_accept: false }],
    ] as const) {
      replies.set(rpc(name), raise("PEOPLE_AGE_NEEDED"));
      expect(await post(command)).toMatchObject({ status: 403, code: "PEOPLE_AGE_NEEDED" });
      expect(calls.at(-1)).toMatchObject({ what: rpc(name), body: sent });
    }
  });

  it("keeps the words of a refusal, also of one that another lane names", async () => {
    await signIn();
    for (const [code, status] of [["PEOPLE_PROFILE_STALE", 409], ["PEOPLE_CONSENT_NEEDED", 403], ["PEOPLE_NOT_JOINED", 403], ["SAFETY_SUSPENDED", 403], ["PEOPLE_REQUEST_GONE", 409]] as const) {
      replies.set(rpc("save_member_profile"), raise(code));
      expect(await post({ kind: "save_profile", expectedVersion: 2, displayName: "Another Name", audience: "members" })).toEqual({ status, code, message: expect.any(String) as string });
    }
  });

  it("deletes no account yet, which takes more than one step", async () => {
    await signIn();
    expect(await post({ kind: "delete_account", currentPassword: "an invented password" })).toMatchObject({ status: 503, code: "not_ready" });
    expect(calls).toEqual([]);
  });
});

describe("what a member reads for themselves", () => {
  it.each([["?view=records", RECORDS, {}, records], ["?view=find&handle=some", FIND, { p_handle: "some" }, found]])("comes from their own function: %s", async (query, what, args, answer) => {
    expect(await get(query)).toMatchObject({ status: 401 });
    expect(calls).toEqual([]);
    const token = await signIn();
    replies.set(what, says(answer));
    expect(await get(query)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token, call.body])).toEqual([["GET user", token, null], [what, token, args]]);
  });

  it.each([["?view=me", ME], ["?view=records", RECORDS], ["?view=find&handle=some", FIND]])("asks them to sign in when the database no longer knows them: %s", async (query, what) => {
    await signIn();
    replies.set(what, raise("SETUP_AUTH_REQUIRED", "28000"));
    expect(await get(query)).toEqual({ status: 401, code: "SETUP_AUTH_REQUIRED", message: PEOPLE_REFUSALS.SETUP_AUTH_REQUIRED.message });
  });

  it.each(["followers", "following", "requests"])("holds their own list, page by page: %s", async (view) => {
    const token = await signIn();
    const list = { version: 1, view, accountId: alice.id, people: [{ person: page(other).person, since: AT }], nextCursor: "next page" };
    replies.set(LISTS, says(list));
    expect(await get(`?view=${view}`)).toEqual({ status: 200, ...list });
    expect(await get(`?view=${view}&cursor=next%20page`)).toEqual({ status: 200, ...list });
    expect(calls.filter(({ what }) => what === LISTS).map((call) => [call.token, call.body])).toEqual([[token, { p_view: view, p_after: null }], [token, { p_view: view, p_after: "next page" }]]);
    replies.set(LISTS, says({ ...list, view: view === "requests" ? "followers" : "requests" }));
    expect(await get(`?view=${view}`)).toMatchObject({ status: 503 });
  });

  it("needs a current age answer to find people, and says nothing about saving", async () => {
    await signIn();
    replies.set(FIND, raise("PEOPLE_AGE_NEEDED"));
    expect(await get("?view=find&handle=some")).toEqual({ status: 403, code: "PEOPLE_AGE_NEEDED", message: expect.not.stringContaining("saved") as string });
  });
});

describe("one person's page", () => {
  it("comes from the member's own function, which knows who blocked them", async () => {
    const token = await signIn();
    replies.set(OWN, says(page(other)));
    expect(await get(`?view=person&id=${other}`, saidYes())).toEqual({ status: 200, ...page(other) });
    expect(calls.at(-1)).toMatchObject({ what: OWN, token, body: { p_member_id: other } });
    replies.set(OWN, raise("PEOPLE_NOT_FOUND"));
    replies.set(ANYONE, says(page(other, false, null)));
    expect(await get(`?view=person&id=${other}`, saidYes())).toEqual({ status: 404, code: "PEOPLE_NOT_FOUND", message: PEOPLE_REFUSALS.PEOPLE_NOT_FOUND.message });
    expect(asked()).not.toContain(ANYONE);
  });

  it("is their own without an age answer, and nobody else's", async () => {
    await signIn();
    replies.set(OWN, says(page(memberId, true, null)));
    expect(await get(`?view=person&id=${memberId}`)).toMatchObject({ status: 200, isMe: true });
    replies.set(OWN, raise("PEOPLE_AGE_NEEDED"));
    expect(await get(`?view=person&id=${other}`, saidYes())).toMatchObject({ status: 403, code: "PEOPLE_AGE_NEEDED", message: expect.not.stringContaining("saved") as string });
    expect(asked()).not.toContain(ANYONE);
  });

  it("opens for a visitor who confirmed their age, and is read with the server's own key", async () => {
    replies.set(ANYONE, says(page(other, false, null)));
    expect(await get(`?view=person&id=${other}`)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(`?view=person&id=${other}`, saidYes())).toEqual({ status: 200, ...page(other, false, null) });
    expect(calls).toEqual([{ what: ANYONE, token: SERVER_KEY, apikey: SERVER_KEY, body: { p_member_id: other } }]);
    replies.set(ANYONE, raise("PEOPLE_NOT_FOUND"));
    expect(await get(`?view=person&id=${other}`, saidYes())).toMatchObject({ status: 404, code: "PEOPLE_NOT_FOUND" });
  });

  it.each([["has not joined", "PEOPLE_NOT_JOINED", says({ version: 1, view: "me", state: "not_joined", accountId: alice.id, marked: false })], ["is turned off", "SETUP_ACTOR_DISABLED", raise("SETUP_ACTOR_DISABLED")]])("is a visitor's page for an account that %s", async (_, code, standing) => {
    await signIn();
    for (const what of [OWN, ME]) replies.set(what, what === ME ? standing : raise(code));
    replies.set(ANYONE, says(page(other, false, null)));
    expect(await get(`?view=person&id=${other}`)).toMatchObject({ status: 403, code: "age_needed" });
    expect(asked()).not.toContain(ANYONE);
    expect(await get(`?view=person&id=${other}`, saidYes())).toEqual({ status: 200, ...page(other, false, null) });
  });

  it("is not shown while nobody can tell who is asking", async () => {
    await signIn();
    replies.set(OWN, raise("relation secret_table does not exist", "42P01", 404));
    replies.set(ANYONE, says(page(other, false, null)));
    expect(await get(`?view=person&id=${other}`, saidYes())).toEqual({ status: 503, message: "We can't show this right now. Try again in a moment." });
    expect(asked()).not.toContain(ANYONE);
  });
});

describe("before the database can close a profile again", () => {
  it("shows and changes nothing", async () => {
    vi.resetModules();
    const fresh = await import("./route");
    replies.set(LISTS, raise("Could not find the function public.read_my_follows", "PGRST202", 404));
    for (const query of ["?view=me", "?view=records", "?view=find&handle=some", `?view=person&id=${other}`]) {
      expect(await told(await fresh.GET(new Request(`${ORIGIN}/api/pilot/people${query}`, { headers: { cookie: saidYes() } }))), query).toMatchObject({ status: 503, code: "not_ready" });
    }
    expect(new Set(asked())).toEqual(new Set([LISTS]));
  });
});
