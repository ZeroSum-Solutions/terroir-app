// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MEDIA_DESCRIPTION_MAX, MEDIA_MAX_PER_ITEM } from "@/domains/pilot/media/port";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { PRODUCER_NAME_MAX, PRODUCER_REFUSALS, PRODUCER_REGION_MAX, PRODUCER_WORDS_MAX, producerRequestSchema } from "@/domains/pilot/producers/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [WRITE, READ, PUBLIC, ME] = ["write_producer", "read_producers", "public_producers", "read_my_membership"].map(rpc);
const [pageId, claimId, wineId, memberId, operationKey, third, placeId, inviteId] = ["a1", "a2", "a3", "b1", "e1", "c3", "d1", "d2"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string, cookie = "") => told(await GET(new Request(`${ORIGIN}/api/pilot/producers${query}`, { headers: cookie ? { cookie } : {} })));
const send = (body: BodyInit, headers: Record<string, string> = { Origin: ORIGIN }) => POST(new Request(`${ORIGIN}/api/pilot/producers`, { method: "POST", headers, body, duplex: "half" } as RequestInit));
const written = (command: object, more: object = {}) => JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more });
const post = async (command: object, more?: object) => told(await send(written(command, more)));
const signIn = async () => (await signInAs(alice)).access;
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

const at = "2026-12-28T10:00:00.000000Z";
const save = { kind: "save_page", pageId, placeId, expectedVersion: 1, name: "Example Estate", region: "A valley", about: "We make wine." };
const saved = { version: 1, operationKey, replayed: false, pageId, claimId: null, pageVersion: null, outcome: "done" };
const UNSURE = "We don't know if this went through. Try again in a moment.";
const NOTHING = expect.stringContaining("this try changed nothing") as string;
const INVALID = { status: 400, code: "PRODUCER_REQUEST_INVALID", message: "Something in this request isn't right." };

const card = { pageId, name: "Example Estate", country: "FR", region: null, claimed: true };
const me = { role: "manager", placeId, hiddenFor: null, invitedAs: null, inviteId: null, claimId: null, iFollow: "no" };
const person = { state: "member", memberId, handle: "alice_example", displayName: "Alice Example" };
const bodies = {
  directory: { rows: [card], next: "next page" },
  page: { page: { ...card, about: null, photos: [], pageVersion: null as number | null }, me: null as null | typeof me },
  wines: { rows: [{ wineId, name: "A red" }], next: null },
  of_wine: { pages: [card] },
  mine: { teams: [{ pageId, placeId, name: card.name, role: "manager", since: at, hiddenFor: null, onlyManager: true }] },
  my_invites: { rows: [], next: null },
  my_claims: { rows: [], next: null },
  team: { page: card, hiddenFor: null, role: "manager", members: [{ memberId, placeId, person, isMe: true, role: "manager", since: at }], invites: [] },
  history: { rows: [], next: null },
  claims: { rows: [], next: null },
};
const whole = (view: keyof typeof bodies, more: object = {}) => ({ version: 1, accountId: alice.id as string | null, view, body: bodies[view] as object, ...more });
const membership = (more: object) => ({ version: 1, view: "me", accountId: alice.id, ...more });
const joined = (ageConfirmed: boolean) => replies.set(ME, says(membership({
  state: "joined", marked: false, tenantId: third, profile: { memberId, handle: "alice_example", displayName: "Alice Example", audience: "members", profileVersion: 1 }, ageConfirmed, consent: "given",
})));

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "a synthetic secret of enough length");
  vi.spyOn(console, "error").mockImplementation(() => {});
  replies.set(ME, says(membership({ state: "not_joined", marked: false })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("what a person does with a producer's page", () => {
  it.each([
    [{ kind: "add_page", name: "Example Estate", country: "FR" }, {}], [{ kind: "claim", pageId, statement: "I work there." }, { claimId }], [{ kind: "withdraw_claim", pageId, claimId }, { claimId }],
    [save, { pageVersion: 2 }], [{ kind: "invite", pageId, memberId, role: "writer" }, {}], [{ kind: "withdraw_invite", pageId, memberId, inviteId }, {}],
    [{ kind: "answer_invite", pageId, inviteId, accept: true }, {}], [{ kind: "set_role", pageId, memberId, placeId, role: "manager" }, {}], [{ kind: "remove_member", pageId, memberId, placeId }, {}],
    [{ kind: "leave", pageId, placeId, endTeam: true }, {}], [{ kind: "decide_claim", claimId, accept: true, note: "It fits.", claimsSeen: 1 }, { claimId }],
    [{ kind: "end_team", claimId, falseClaim: true, note: "It was false." }, { claimId }],
  ])("goes whole to the database, with their token and their key: $kind", async (command, more) => {
    const token = await signIn(), answer = { ...saved, kind: command.kind, ...more };
    replies.set(WRITE, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [WRITE, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, p_command: command });
    // An answer to another request is no answer.
    const wrongs = [{ ...answer, operationKey: third }, { ...answer, kind: "elsewhere" }, ...("pageId" in command ? [{ ...answer, pageId: third }] : []), ...(["decide_claim", "end_team", "withdraw_claim"].includes(command.kind) ? [{ ...answer, claimId: third }] : [])];
    for (const wrong of wrongs) {
      replies.set(WRITE, says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, code: "PRODUCER_UNCONFIRMED", message: UNSURE });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: third })).toEqual({ status: 409, code: "ACCOUNT_CHANGED", message: PRODUCER_REFUSALS.ACCOUNT_CHANGED.message });
    expect(asked()).toEqual(["GET user"]);
  });

  it("isn't ready while the database has no function for it, which is no fault, unlike other arguments", async () => {
    await signIn();
    replies.set(WRITE, missing("write_producer"));
    expect(await post(save)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(WRITE, () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: "Perhaps you meant to call the function public.write_producer(p_key)" }, { status: 404 }));
    expect(await post(save)).toMatchObject({ status: 503, code: "PRODUCER_UNAVAILABLE", message: NOTHING });
  });

  it("keeps the words of a refusal", async () => {
    await signIn();
    for (const [code, { status, message }] of Object.entries(PRODUCER_REFUSALS)) {
      replies.set(WRITE, raise(code));
      expect(await post(save)).toEqual({ status, code, message });
    }
    expect(PRODUCER_REFUSALS.PEOPLE_NOT_FOUND).toEqual(PEOPLE_REFUSALS.PEOPLE_NOT_FOUND);
  });

  it("says that nothing changed only when that is sure", async () => {
    await signIn();
    replies.set(WRITE, raise("deadlock detected", "40P01", 500));
    expect(await post(save)).toMatchObject({ status: 503, code: "PRODUCER_UNAVAILABLE", message: NOTHING });
    for (const unsure of [raise("canceling statement", "57014", 500), raise("something nobody named", "P0001", 400)]) {
      replies.set(WRITE, unsure);
      expect(await post(save)).toMatchObject({ status: 503, code: "PRODUCER_UNCONFIRMED", message: UNSURE });
    }
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(save)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await send(written(save), headers))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "claim", pageId }, { ...save, actorId: third }, { ...save, name: "Terroir Support" }, { kind: "leave", pageId, placeId }, { kind: "leave", pageId, endTeam: false }, { kind: "withdraw_claim", pageId }, { kind: "toString" }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "PRODUCER_REQUEST_INVALID" });
    }
    for (const body of [written(save).padEnd(40961), "{"]) expect(await told(await send(body))).toMatchObject({ status: 400, code: "PRODUCER_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });

  it("takes the longest words there can be, with every letter escaped", async () => {
    await signIn();
    const long = (letters: number) => "é".repeat(letters - 1) + "a";
    const ids = Array.from({ length: MEDIA_MAX_PER_ITEM }, (_, index) => `00000000-0000-4000-8000-0000000000f${index}`);
    const command = {
      ...save, expectedVersion: 1_000_000, name: long(PRODUCER_NAME_MAX), region: long(PRODUCER_REGION_MAX), about: long(PRODUCER_WORDS_MAX),
      photos: { photos: ids.map((mediaId) => ({ mediaId, description: long(MEDIA_DESCRIPTION_MAX) })), shown: ids },
    };
    const body = written(command).replace(/"([^"]*)"/gu, (_, inside: string) => `"${Array.from({ length: inside.length }, (_unit, index) => `\\u${inside.charCodeAt(index).toString(16).padStart(4, "0")}`).join("")}"`);
    expect(producerRequestSchema.safeParse(JSON.parse(body)).error).toBeUndefined();
    expect(body.length).toBeGreaterThan(32_000);
    replies.set(WRITE, says({ ...saved, kind: "save_page", pageVersion: 2 }));
    expect(await told(await send(body))).toMatchObject({ status: 200 });
    expect(calls.at(-1)?.body).toEqual({ p_operation_key: operationKey, p_command: command });
  });

  it("gives up on a body that never ends, before it calls anything", async () => {
    await signIn();
    vi.useFakeTimers();
    try {
      const answer = send(new ReadableStream({ start: (stream) => { stream.enqueue(new TextEncoder().encode("{")); } }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await told(await answer)).toMatchObject({ status: 408, code: "REQUEST_TIMEOUT" });
    } finally { vi.useRealTimers(); }
    expect(calls).toEqual([]);
  });
});

describe("reading producers", () => {
  const LISTS = [
    ["directory", "?view=directory&name=example&after=next%20page", { view: "directory", name: "example", after: "next page" }],
    ["wines", `?view=wines&id=${pageId}`, { view: "wines", id: pageId }],
    ["of_wine", `?view=of_wine&id=${wineId}`, { view: "of_wine", id: wineId }],
  ] as const;
  const SHARED = [...LISTS, ["page", `?view=page&id=${pageId}`, { view: "page", id: pageId }]] as const;
  const OWN = [
    ["mine", "?view=mine", { view: "mine" }], ["my_claims", "?view=my_claims&after=next", { view: "my_claims", after: "next" }], ["my_invites", "?view=my_invites&after=next", { view: "my_invites", after: "next" }],
    ["team", `?view=team&id=${pageId}`, { view: "team", id: pageId }], ["history", `?view=history&id=${pageId}`, { view: "history", id: pageId }],
    ["claims", `?view=claims&state=waiting&pageId=${pageId}`, { view: "claims", state: "waiting", pageId }],
  ] as const;

  it.each([...SHARED, ...OWN])("answers a member under their own token, and never with the server's key: %s %s", async (view, query, asks) => {
    const token = await signIn();
    joined(true);
    replies.set(READ, says(whole(view)));
    // A list that is the same for everyone names no account, or the page would take it for somebody else's.
    expect(await get(query)).toEqual({ status: 200, ...whole(view, LISTS.some(([name]) => name === view) ? { accountId: null } : {}) });
    expect(calls.at(-1)).toMatchObject({ what: READ, token, body: { p_query: asks } });
    expect(calls.map((call) => call.token)).not.toContain(SERVER_KEY);
    // An answer for somebody else, for nobody, of another view, or with more in it than the port allows is no answer.
    for (const more of [{ accountId: third }, { accountId: null }, { view: "elsewhere" }, { body: { ...bodies[view], addedBy: memberId } }]) {
      replies.set(READ, says(whole(view, more)));
      expect(await get(query)).toMatchObject({ status: 503 });
    }
    replies.set(READ, missing("read_producers"));
    expect(await get(query)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it.each(SHARED)("answers a visitor after their age, and an account that has not joined: %s %s", async (view, query, asks) => {
    const mine = whole(view, view === "page" ? {} : { accountId: null });
    replies.set(PUBLIC, says(whole(view, { accountId: null })));
    expect(await get(query)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(query, saidYes())).toEqual({ status: 200, ...whole(view, { accountId: null }) });
    expect(calls).toEqual([expect.objectContaining({ what: PUBLIC, body: { p_query: asks } })]);
    await signIn();
    expect(await get(query, saidYes())).toEqual({ status: 200, ...mine });
    replies.set(ME, raise("SETUP_ACTOR_DISABLED"));
    expect(await get(query, saidYes()), "an account that is turned off").toEqual({ status: 200, ...mine });
    expect(asked()).not.toContain(READ);
    // The public function knows nobody. One that names an account answered something else.
    replies.set(PUBLIC, says(whole(view)));
    expect(await get(query, saidYes())).toMatchObject({ status: 503 });
  });

  it("tells a member what they are to the page, and nobody else anything about a reader", async () => {
    const mine = { body: { page: { ...bodies.page.page, pageVersion: 1 }, me } };
    replies.set(PUBLIC, says(whole("page", { accountId: null, ...mine })));
    expect(await get(`?view=page&id=${pageId}`, saidYes())).toMatchObject({ status: 503 });
    await signIn();
    joined(true);
    replies.set(READ, says(whole("page", mine)));
    expect(await get(`?view=page&id=${pageId}`)).toEqual({ status: 200, ...whole("page", mine) });
  });

  // The database gives it to everybody until 0249, and from then on to the managers of the page alone.
  it.each([4, null])("takes a page that gives somebody who can't save it the version %s", async (pageVersion) => {
    const page = { ...bodies.page.page, pageVersion };
    replies.set(PUBLIC, says(whole("page", { accountId: null, body: { page, me: null } })));
    expect(await get(`?view=page&id=${pageId}`, saidYes())).toMatchObject({ status: 200, body: { page: { pageVersion } } });
    await signIn();
    joined(true);
    replies.set(READ, says(whole("page", { body: { page, me: { ...me, role: "writer" } } })));
    expect(await get(`?view=page&id=${pageId}`)).toMatchObject({ status: 200, body: { page: { pageVersion } } });
  });

  it("doesn't take one page or team for another", async () => {
    const other = { ...card, pageId: third };
    replies.set(PUBLIC, says(whole("page", { accountId: null, body: { ...bodies.page, page: { ...bodies.page.page, pageId: third } } })));
    expect(await get(`?view=page&id=${pageId}`, saidYes())).toMatchObject({ status: 503 });
    await signIn();
    joined(true);
    replies.set(READ, says(whole("team", { body: { ...bodies.team, page: other } })));
    expect(await get(`?view=team&id=${pageId}`)).toMatchObject({ status: 503 });
  });

  it("asks a member's age for what is for everyone, whatever the browser said, and lets the database ask it for the rest", async () => {
    await signIn();
    joined(false);
    replies.set(READ, raise("PEOPLE_AGE_NEEDED"));
    for (const [, query] of SHARED) expect(await get(query, saidYes())).toMatchObject({ status: 403, code: "PEOPLE_AGE_NEEDED" });
    expect(asked()).not.toContain(PUBLIC);
    replies.set(READ, says(whole("mine")));
    expect(await get("?view=mine")).toMatchObject({ status: 200 });
  });

  it("keeps a person's own views for people who are signed in and joined", async () => {
    for (const [, query] of OWN) expect(await get(query, saidYes())).toEqual({ status: 401, code: "SETUP_AUTH_REQUIRED", message: PRODUCER_REFUSALS.SETUP_AUTH_REQUIRED.message });
    expect(calls).toEqual([]);
    await signIn();
    replies.set(READ, raise("PEOPLE_NOT_JOINED"));
    for (const [, query] of OWN) expect(await get(query)).toMatchObject({ status: 403, code: "PEOPLE_NOT_JOINED" });
    replies.set(READ, raise("SAFETY_NOT_MODERATOR"));
    expect(await get("?view=claims&state=waiting")).toMatchObject({ status: PRODUCER_REFUSALS.SAFETY_NOT_MODERATOR.status, code: "SAFETY_NOT_MODERATOR" });
  });

  it("says nothing about saving when the database refuses a read", async () => {
    replies.set(PUBLIC, raise("PRODUCER_REQUEST_INVALID"));
    expect(await get("?view=directory&after=x", saidYes())).toEqual(INVALID);
    await signIn();
    joined(true);
    replies.set(READ, raise("PRODUCER_REQUEST_INVALID"));
    for (const query of ["?view=directory&after=x", "?view=my_claims&after=x"]) expect(await get(query)).toEqual(INVALID);
  });

  it("gives one answer for a page that is hidden and one that never was", async () => {
    replies.set(PUBLIC, raise("PRODUCER_NOT_FOUND"));
    expect(await get(`?view=page&id=${pageId}`, saidYes())).toEqual({ status: 404, code: "PRODUCER_NOT_FOUND", message: PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message });
  });

  it.each(["", "?view=toString", "?view=page", "?view=page&id=1", `?view=page&id=${pageId}&id=${third}`, "?view=directory&accountId=1", "?view=directory&name=", "?view=claims", "?view=mine&after=a", "?view=my_claims&after=a&after=b"])(
    "is refused when no screen asks it: %s", async (query) => {
      await signIn();
      expect(await get(query, saidYes())).toEqual(INVALID);
      expect(calls).toEqual([]);
    });
});
