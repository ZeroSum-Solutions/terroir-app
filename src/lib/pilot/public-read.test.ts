// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { GET, POST } from "@/app/api/pilot/age/route";
import { alice, calls, clock, jar, refusal, replies, resetFakeAuth, rewriteCookie, secondsFromNow, sent, signInAs, victim } from "@/lib/auth/fake-auth.test-helper";
import { openAccountReader, openConsumerReader, readOwnFirst } from "./public-read";

const noteFailure = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure }));

const APP = "http://127.0.0.1:3140";
const MINE = "POST /rest/v1/rpc/read_my_membership";
const PUBLIC = "POST /rest/v1/rpc/public_wine_page";
const AS_MEMBER = "POST /rest/v1/rpc/read_wine_page";
const ASK = { status: 403, body: { code: "age_needed", message: "Confirm that you are 21 or older to see this." } };
const MEMBER_ASK = { status: 403, body: { ...ASK.body, code: "PEOPLE_AGE_NEEDED" } };
const PAGE = { status: 200, body: { name: "Example red" } };
const refusals = { WINES_NOT_FOUND: { status: 404, message: "We can't find that wine." } };
const wine = z.strictObject({ name: z.string() });
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const profile = { memberId: uuid(5), handle: "example_person", displayName: "Example person", audience: "followers", profileVersion: 1 };
const joined = (ageConfirmed: boolean, accountId = alice.id) => ({ version: 1, view: "me", state: "joined", accountId, marked: true, tenantId: uuid(6), profile, ageConfirmed, consent: "given" });

const noFunction = () => Response.json({ code: "PGRST202", message: "no function" }, { status: 404 });
const request = (cookie: string) => new Request(`${APP}/api/pilot/wines?id=1`, { headers: cookie ? { cookie } : {} });
const say = (body: unknown, origin = APP) => POST(new Request(`${APP}/api/pilot/age`, { method: "POST", headers: { origin }, body: JSON.stringify(body) }));
const YES = { oldEnough: true, ruleVersion: "age-1" };
/** The cookie a yes leaves in the browser, as the whole header and as the browser sends it back. */
async function yes() {
  const [header] = (await say(YES)).headers.getSetCookie();
  return { header, cookie: header.split(";")[0] };
}
/** What a lane's route does: a member is answered from the lane's own function, everyone else from the public one. */
async function open(cookie = "") {
  const reader = await openConsumerReader(request(cookie));
  const page = reader instanceof Response ? reader
    : await (reader.member ? reader.member.read("read_wine_page", { p_id: 1 }, wine, refusals) : reader.readPublic("public_wine_page", { p_id: 1 }, wine, refusals));
  return page instanceof Response ? { status: page.status, body: await page.json() as unknown } : { status: 200, body: page.value };
}
const asked = () => calls.map(({ what }) => what);

beforeEach(() => {
  resetFakeAuth(); noteFailure.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service");
  vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "s".repeat(64));
  for (const read of [PUBLIC, AS_MEMBER]) replies.set(read, () => Response.json(PAGE.body));
  replies.set(MINE, () => Response.json(joined(true)));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a visitor", () => {
  it("is asked for their age, and nothing is read for them", async () => {
    expect(await open()).toEqual(ASK);
    expect(calls).toEqual([]);
  });
  it("reads with the server's key once they said yes, and Auth is not asked", async () => {
    const { header, cookie } = await yes();
    expect(header).toMatch(/^terroir-age=age-1\.\d+\.[\w-]{43}; Path=\/; Expires=[^;]+; Max-Age=2592000; HttpOnly; SameSite=lax$/iu);
    expect(await open(cookie)).toEqual(PAGE);
    expect(calls.map(({ what, apikey }) => [what, apikey])).toEqual([[PUBLIC, "synthetic-service"]]);
  });
  it("is asked again for a cookie that is altered, too old, from another rule or signed with another secret", async () => {
    const { cookie } = await yes();
    const [, lastDay] = cookie.split(".");
    for (const bad of ["terroir-age=yes", cookie.slice(0, -1), cookie.replace(lastDay, String(Number(lastDay) + 1)), cookie.replace("age-1", "age-2")]) expect(await open(bad), bad).toEqual(ASK);
    for (const secret of ["t".repeat(64), "", "s".repeat(31)]) { vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", secret); expect(await open(cookie)).toEqual(ASK); }
    vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "s".repeat(64));
    clock.now += 30 * 24 * 60 * 60 * 1000 - 1000;
    expect(await open(cookie)).toEqual(PAGE);
    clock.now += 1000;
    expect(await open(cookie)).toEqual(ASK);
  });
});

describe("someone with a session cookie", () => {
  it("reads as a member under their own token, never through the public function, once their account confirmed their age", async () => {
    const { access } = await signInAs(alice);
    expect(await open()).toEqual(PAGE);
    expect(sent()).toEqual([["GET user", access], [MINE, access], [AS_MEMBER, access]]);
  });
  it("needs a member's own account to hold the answer: a visitor's yes in this browser doesn't count", async () => {
    const { cookie } = await yes();
    await signInAs(alice);
    replies.set(MINE, () => Response.json(joined(false)));
    expect(await open()).toEqual(MEMBER_ASK);
    expect(await open(cookie)).toEqual(MEMBER_ASK);
    expect(asked()).not.toContain(PUBLIC);
  });
  it("gives the route their own account, joined or not, and nobody's to a visitor", async () => {
    const { cookie } = await yes();
    const who = async () => {
      const reader = await openConsumerReader(request(cookie));
      return reader instanceof Response ? reader.status : [reader.account?.accountId ?? null, reader.member?.accountId ?? null];
    };
    expect(await who()).toEqual([null, null]);
    const { access } = await signInAs(alice);
    expect(await who()).toEqual([alice.id, alice.id]);
    replies.set(MINE, () => Response.json({ version: 1, view: "me", state: "not_joined", accountId: alice.id, marked: false }));
    expect(await who()).toEqual([alice.id, null]);
    const reader = await openConsumerReader(request(cookie));
    if (reader instanceof Response) throw new Error("refused");
    expect(await reader.account?.read("read_wine_page", {}, wine)).toEqual({ value: PAGE.body });
    expect(sent().at(-1)).toEqual([AS_MEMBER, access]);
  });
  it("reads their own lists without an age answer, and nobody else does", async () => {
    const mine = async () => {
      const reader = await openAccountReader();
      return reader instanceof Response ? reader.status : [reader.accountId, await reader.read("read_wine_page", {}, wine)];
    };
    expect(await mine()).toBe(401);
    const { access } = await signInAs(alice);
    expect(await mine()).toEqual([alice.id, { value: PAGE.body }]);
    expect(sent()).toEqual([["GET user", access], [AS_MEMBER, access]]);
    replies.set("GET user", refusal(502));
    expect(await mine()).toBe(503);
  });
  it.each<[string, () => Response]>([
    ["has not joined", () => Response.json({ version: 1, view: "me", state: "not_joined", accountId: alice.id, marked: false })],
    ["is turned off", () => Response.json({ code: "P0001", message: "SETUP_ACTOR_DISABLED" }, { status: 400 })],
  ])("counts as a visitor when the account %s", async (_who, answer) => {
    const { cookie } = await yes();
    await signInAs(alice);
    replies.set(MINE, answer);
    expect(await open()).toEqual(ASK);
    expect(await open(cookie)).toEqual(PAGE);
    expect(asked().at(-1)).toBe(PUBLIC);
  });
  it("proves nothing with a made-up one", async () => {
    await signInAs(alice);
    rewriteCookie({ access_token: "made-up", refresh_token: "made-up" });
    expect(await open()).toEqual(ASK);
    expect(asked().some((what) => what.includes("/rpc/"))).toBe(false);
  });
  it.each<[string, () => void]>([
    ["Auth is down", () => replies.set("GET user", refusal(502))],
    ["Auth fails with a word that sounds like a sign-out", () => replies.set("GET user", refusal(500, "session_not_found"))],
    ["Auth is busy and uses a word that sounds like a sign-out", () => replies.set("GET user", refusal(429, "session_not_found"))],
    ["Auth gives up with a word that sounds like a sign-out", () => replies.set("GET user", refusal(408, "session_not_found"))],
    ["Auth answers with no object", () => replies.set("GET user", () => Response.json(null))],
    ["Auth names nobody", () => replies.set("GET user", () => Response.json({}))],
    ...([
      ["nothing in it", () => Response.json({})], ["no object at all", () => Response.json(null)],
      ["a refusal that has no words", () => Response.json(null, { status: 400 })], ["a page", () => new Response("<p>Back soon</p>")],
    ] as const).map(([what, answer]): [string, () => void] =>
      [`Auth renews the session and answers with ${what}`, () => { rewriteCookie({ expires_at: secondsFromNow(30) }); replies.set("POST token?grant_type=refresh_token", answer); }]),
    ["the database can't find the function, for a moment or at all", () => replies.set(MINE, noFunction)],
    ["the database is down", () => replies.set(MINE, () => { throw new TypeError("fetch failed"); })],
    ["the answer is about someone else", () => replies.set(MINE, () => Response.json(joined(true, victim.id)))],
    ["the answer has another shape", () => replies.set(MINE, () => Response.json({ ageConfirmed: true }))],
  ])("gets a 503 and never a visitor's page when %s", async (_what, breakIt) => {
    const { cookie } = await yes();
    await signInAs(alice);
    breakIt();
    expect(await open(cookie)).toEqual({ status: 503, body: { message: "We can't show this right now. Try again in a moment." } });
    expect(noteFailure).toHaveBeenCalledOnce();
    expect(asked()).not.toContain(PUBLIC);
  });
});

describe("one thing that may be the person's own", () => {
  const refuse = (code: string) => () => Response.json({ code: "P0001", message: code }, { status: 400 });
  const thing = async (cookie = "") => {
    const answer = await readOwnFirst(request(cookie),
      (account) => account.read("read_wine_page", {}, wine, refusals), (reader) => reader.readPublic("public_wine_page", {}, wine, refusals));
    return answer instanceof Response ? { status: answer.status, body: await answer.json() as unknown } : { status: 200, body: answer.value };
  };
  it("needs no age answer from its owner", async () => {
    const { access } = await signInAs(alice);
    expect(await thing()).toEqual(PAGE);
    expect(sent()).toEqual([["GET user", access], [AS_MEMBER, access]]);
  });
  it.each(["PEOPLE_NOT_JOINED", "SETUP_ACTOR_DISABLED"])("goes on to what a visitor gets, after the age check, on %s", async (code) => {
    const { cookie } = await yes();
    await signInAs(alice);
    replies.set(AS_MEMBER, refuse(code));
    replies.set(MINE, () => Response.json({ version: 1, view: "me", state: "not_joined", accountId: alice.id, marked: false }));
    expect(await thing()).toEqual(ASK);
    expect(asked()).not.toContain(PUBLIC);
    expect(await thing(cookie)).toEqual(PAGE);
    expect(asked().at(-1)).toBe(PUBLIC);
  });
  it.each<[string, boolean]>([["with an age answer", true], ["without one", false]])("is asked of the lane's own function again for someone who joined in between, %s", async (_what, ageConfirmed) => {
    const { cookie } = await yes();
    const { access } = await signInAs(alice);
    replies.set(AS_MEMBER, refuse("PEOPLE_NOT_JOINED"));
    replies.set(MINE, () => { replies.set(AS_MEMBER, refuse("WINES_NOT_FOUND")); return Response.json(joined(ageConfirmed)); });
    expect(await thing(cookie)).toMatchObject({ status: 404 });
    expect(sent().filter(([what]) => what !== "GET user")).toEqual([[AS_MEMBER, access], [MINE, access], [AS_MEMBER, access]]);
  });
  it.each<[string, () => Response | Promise<Response>]>([["can't find the function", noFunction], ["is down", refusal(502)]])("is shown to no one when the lane says they have not joined and then the database %s", async (_what, answer) => {
    const { cookie } = await yes();
    await signInAs(alice);
    replies.set(AS_MEMBER, refuse("PEOPLE_NOT_JOINED"));
    replies.set(MINE, answer);
    expect(await thing(cookie)).toMatchObject({ status: 503 });
    expect(asked()).not.toContain(PUBLIC);
  });
  it("is asked of the public function only for a visitor, after the age check", async () => {
    const { cookie } = await yes();
    expect(await thing()).toEqual(ASK);
    expect(await thing(cookie)).toEqual(PAGE);
    expect(asked()).toEqual([PUBLIC]);
  });
  it.each<[string, () => void, object]>([
    ["a member without a current age answer", () => replies.set(AS_MEMBER, refuse("PEOPLE_AGE_NEEDED")), MEMBER_ASK],
    ["a member who may not see it", () => replies.set(AS_MEMBER, refuse("WINES_NOT_FOUND")), { status: 404 }],
    ["a fault in the lane's function", () => replies.set(AS_MEMBER, refuse("anything else")), { status: 503 }],
    ["an answer Auth can't give", () => replies.set("GET user", refusal(502)), { status: 503 }],
  ])("ends with the refusal for %s, and never asks the public function", async (_what, breakIt, answer) => {
    const { cookie } = await yes();
    await signInAs(alice);
    breakIt();
    expect(await thing(cookie)).toMatchObject(answer);
    expect(asked()).not.toContain(PUBLIC);
  });
});

describe("a lane's function", () => {
  it("is called by a plain name only, so request text can't lead the server's key anywhere else", async () => {
    const { cookie } = await yes();
    const reader = await openConsumerReader(request(cookie));
    if (reader instanceof Response) throw new Error("refused");
    for (const name of ["public_x/../../actors", "public_x/../../../auth/v1/admin/users", "public_x?select=*", "public_x#", "public_%2e%2e", "public_ x"] as const) {
      expect(await reader.readPublic(name, {}, wine), name).toMatchObject({ status: 503 });
    }
    // Past the type, as a cast or an untyped helper goes: the server's key opens no other function.
    for (const name of ["open_member_signup", "read_my_membership", "public_", "xpublic_wine_page", "PUBLIC_wine_page"] as unknown as `public_${string}`[]) {
      expect(await reader.readPublic(name, {}, wine), name).toMatchObject({ status: 503 });
    }
    expect(calls).toEqual([]);
  });
  it("is called by a plain name under a person's own token too", async () => {
    await signInAs(alice);
    const reader = await openAccountReader();
    if (reader instanceof Response) throw new Error("refused");
    for (const name of ["read_x/../../actors", "read_x?select=*", ""]) expect(await reader.read(name, {}, wine), name).toMatchObject({ status: 503 });
    expect(asked()).toEqual(["GET user"]);
  });
  it("says where the reader's account stands in words for a read, also when the lane passes its port's own table", async () => {
    await signInAs(alice);
    replies.set(AS_MEMBER, () => Response.json({ code: "P0001", message: "PEOPLE_AGE_NEEDED" }, { status: 400 }));
    const reader = await openAccountReader();
    if (reader instanceof Response) throw new Error("refused");
    const answer = await reader.read("read_wine_page", {}, wine, PEOPLE_REFUSALS);
    expect(answer instanceof Response && await answer.json()).toEqual(MEMBER_ASK.body);
  });
  it("answers its own refusals in the lane's words, and every other fault as a 503 with its cause noted", async () => {
    const { cookie } = await yes();
    replies.set(PUBLIC, () => Response.json({ code: "P0001", message: "WINES_NOT_FOUND" }, { status: 400 }));
    expect(await open(cookie)).toEqual({ status: 404, body: { code: "WINES_NOT_FOUND", message: "We can't find that wine." } });
    expect(noteFailure).not.toHaveBeenCalled();
    replies.set(PUBLIC, () => Response.json({ code: "42501", message: "permission denied for a private name" }, { status: 403 }));
    expect(JSON.stringify(await open(cookie))).not.toContain("private name");
    replies.set(PUBLIC, () => Response.json({ name: 1 }));
    expect(await open(cookie)).toMatchObject({ status: 503 });
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(await open(cookie)).toMatchObject({ status: 503 });
    expect(noteFailure.mock.calls.map(([, code]) => code)).toEqual([null, "DATA_SHAPE_INVALID", "PUBLIC_READ_NOT_CONFIGURED"]);
  });
});

describe("the age route", () => {
  const standing = async (cookie = "") => (await GET(request(cookie))).json();

  it("says whose yes is there, and how this browser is signed in", async () => {
    const { cookie } = await yes();
    expect(await standing()).toEqual({ version: 1, confirmedBy: null, account: "none" });
    expect(await standing(cookie)).toEqual({ version: 1, confirmedBy: "browser", account: "none" });
    await signInAs(alice);
    expect(await standing()).toEqual({ version: 1, confirmedBy: "account", account: "joined" });
    replies.set(MINE, () => Response.json(joined(false)));
    expect(await standing(cookie)).toEqual({ version: 1, confirmedBy: "browser", account: "joined" });
    replies.set(MINE, () => Response.json({ version: 1, view: "me", state: "not_joined", accountId: alice.id, marked: false }));
    expect(await standing()).toEqual({ version: 1, confirmedBy: null, account: "signed_in" });
  });
  it.each<[string, () => Response | Promise<Response>]>([["can't find the function", noFunction], ["is down", refusal(502)]])("is a 503 when the database %s, also with a yes in the browser", async (_what, answer) => {
    const { cookie } = await yes();
    await signInAs(alice);
    replies.set(MINE, answer);
    for (const given of ["", cookie]) expect((await GET(request(given))).status).toBe(503);
  });
  it("marks the cookie Secure on a secure address", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
    expect((await say(YES, "https://app.example.test")).headers.getSetCookie()[0]).toMatch(/; Secure/u);
  });
  it.each<[string, unknown, string, number]>([
    ["a no", { oldEnough: false, ruleVersion: "age-1" }, APP, 400], ["an extra field", { ...YES, birthday: "2000-01-01" }, APP, 400],
    ["an old rule", { oldEnough: true, ruleVersion: "age-0" }, APP, 409], ["another site", YES, "https://evil.example.test", 403],
  ])("keeps nothing for %s", async (_what, body, origin, status) => {
    const response = await say(body, origin);
    expect([response.status, response.headers.getSetCookie()]).toEqual([status, []]);
  });
  it("takes no answer it can't sign, and says why in the record only", async () => {
    vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "");
    const response = await say(YES);
    expect([response.status, response.headers.getSetCookie()]).toEqual([503, []]);
    expect(noteFailure.mock.calls).toEqual([[null, "AGE_CHECK_NOT_CONFIGURED"]]);
  });
  it("asks nobody who is signed in and changes no account", async () => {
    await signInAs(alice);
    await say(YES);
    expect(calls).toEqual([]);
  });
});
