// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLUB_ABOUT_MAX, CLUB_AREA_MAX, CLUBS_REFUSALS, clubsRequestSchema } from "@/domains/pilot/clubs/port";
import { MEDIA_DESCRIPTION_MAX, MEDIA_MAX_PER_ITEM } from "@/domains/pilot/media/port";
import { DISPLAY_NAME_MAX } from "@/domains/pilot/people/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [WRITE, READ, PUBLIC, ME] = ["write_club", "read_clubs", "public_clubs", "read_my_membership"].map(rpc);
const uuid = (end: string) => `00000000-0000-4000-8000-${end.padStart(12, "0")}`;
const [clubId, memberId, operationKey, other, photoId] = ["a1", "b1", "e1", "c3", "d1"].map(uuid);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string, cookie = "") => told(await GET(new Request(`${ORIGIN}/api/pilot/clubs${query}`, { headers: cookie ? { cookie } : {} })));
const send = (body: BodyInit, headers: Record<string, string> = { Origin: ORIGIN }) => POST(new Request(`${ORIGIN}/api/pilot/clubs`, { method: "POST", headers, body, duplex: "half" } as RequestInit));
const written = (command: object, more: object = {}) => JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more });
const post = async (command: object, more?: object) => told(await send(written(command, more)));
const signIn = async () => (await signInAs(alice)).access;
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

const at = "2026-12-28T10:00:00.000000Z";
const details = { name: "Example Tasters", about: "We taste on Sundays.", area: "A valley", access: "public" };
const save = { kind: "save_club", clubId, expectedVersion: 1, ...details };
const answered = { version: 1, operationKey, replayed: false, outcome: "done", clubId };
const UNSURE = "We don't know if this went through. Try again in a moment.";
const NOTHING = expect.stringContaining("this try changed nothing") as string;
const INVALID = { status: 400, code: "CLUBS_REQUEST_INVALID", message: "Something in this request isn't right." };

const stored = { clubId, name: details.name, area: details.area, access: "public", closed: false, members: 2 };
const card = { ...stored, photo: { mediaId: photoId, description: null, width: 4, height: 3 } };
const person = { state: "member", memberId, handle: "alice_example", displayName: "Alice Example" };
const row = { person, place: "member", since: at, offered: false, can: [] };
const me = { memberId, place: "member", since: at, can: ["leave"] };
const open = { ...stored, about: details.about, photos: [], clubVersion: 1, organisers: null as null | object[], me: null as null | typeof me };
const bodies = {
  club: { ...open, organisers: [person], me },
  clubs: { rows: [card], next: "next page" },
  mine: { rows: [{ clubId, club: card, place: "member", since: at, can: ["leave"], waiting: null }], next: null },
  people: { rows: [row], next: null },
};
const whole = (view: keyof typeof bodies, more: object = {}) => ({ version: 1, accountId: alice.id as string | null, view, body: bodies[view] as object, ...more });
/** The same answer, as everybody may read it. */
const forAll = (view: "club" | "clubs", more: object = {}) => whole(view, { accountId: null, body: view === "club" ? open : bodies.clubs, ...more });
const membership = (more: object) => ({ version: 1, view: "me", accountId: alice.id, ...more });
const joined = (ageConfirmed: boolean) => replies.set(ME, says(membership({
  state: "joined", marked: false, tenantId: other, profile: { memberId, handle: "alice_example", displayName: "Alice Example", audience: "members", profileVersion: 1 }, ageConfirmed, consent: "given",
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

describe("what a person does in a club", () => {
  it.each([
    [{ kind: "start_club", ...details }, { clubVersion: 1 }], [save, { clubVersion: 2 }], [{ kind: "close_club", clubId }, {}],
    [{ kind: "join_club", clubId }, { place: "member" }], [{ kind: "leave_club", clubId }, { place: "none" }],
    [{ kind: "admit_person", clubId, memberId, from: "asked" }, { memberId, place: "member" }], [{ kind: "remove_person", clubId, memberId, from: "member" }, { memberId, place: "none" }],
    [{ kind: "set_role", clubId, memberId, role: "organiser" }, { memberId, place: "member" }],
  ])("goes whole to the database, with their token and their key: $kind", async (command, more) => {
    const token = await signIn(), answer = { ...answered, kind: command.kind, ...more };
    replies.set(WRITE, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [WRITE, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, p_command: command });
    // An answer to another request is no answer.
    const wrongs = [{ ...answer, operationKey: other }, { ...answer, kind: "elsewhere" }, ...("clubId" in command ? [{ ...answer, clubId: other }] : []), ...("memberId" in command ? [{ ...answer, memberId: other }] : [])];
    for (const wrong of wrongs) {
      replies.set(WRITE, says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, code: "CLUBS_UNCONFIRMED", message: UNSURE });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: other })).toEqual({ status: 409, code: "ACCOUNT_CHANGED", message: CLUBS_REFUSALS.ACCOUNT_CHANGED.message });
    expect(asked()).toEqual(["GET user"]);
  });

  it("isn't ready while the database has no function for it, which is no fault, unlike other arguments", async () => {
    await signIn();
    replies.set(WRITE, missing("write_club"));
    expect(await post(save)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(WRITE, () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: "Perhaps you meant to call the function public.write_club(p_key)" }, { status: 404 }));
    expect(await post(save)).toMatchObject({ status: 503, code: "CLUBS_NO_ANSWER", message: NOTHING });
  });

  it("keeps the words of a refusal", async () => {
    await signIn();
    for (const [code, { status, message }] of Object.entries(CLUBS_REFUSALS)) {
      replies.set(WRITE, raise(code));
      expect(await post(save)).toEqual({ status, code, message });
    }
  });

  it("says that nothing changed only when that is sure, and never with a code that the port uses for a no", async () => {
    await signIn();
    replies.set(WRITE, raise("deadlock detected", "40P01", 500));
    expect(await post(save)).toMatchObject({ status: 503, code: "CLUBS_NO_ANSWER", message: NOTHING });
    for (const unsure of [raise("canceling statement", "57014", 500), raise("something nobody named", "P0001", 400)]) {
      replies.set(WRITE, unsure);
      expect(await post(save)).toMatchObject({ status: 503, code: "CLUBS_UNCONFIRMED", message: UNSURE });
    }
    for (const code of ["CLUBS_NO_ANSWER", "CLUBS_UNCONFIRMED"]) expect(Object.keys(CLUBS_REFUSALS)).not.toContain(code);
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(save)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await send(written(save), headers))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "join_club" }, { ...save, actorId: other }, { ...save, name: "Terroir Support" }, { ...save, access: "secret" }, { kind: "admit_person", clubId, memberId, from: "member" }, { kind: "toString" }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "CLUBS_REQUEST_INVALID" });
    }
    for (const body of [written(save).padEnd(32769), "{"]) expect(await told(await send(body))).toMatchObject({ status: 400, code: "CLUBS_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });

  it("takes the longest words there can be, with every letter escaped", async () => {
    await signIn();
    const long = (letters: number) => "é".repeat(letters - 1) + "a", ids = Array.from({ length: MEDIA_MAX_PER_ITEM }, (_, index) => uuid(`f${index}`));
    const command = {
      ...save, expectedVersion: 1_000_000, name: long(DISPLAY_NAME_MAX), about: long(CLUB_ABOUT_MAX), area: long(CLUB_AREA_MAX),
      photos: { photos: ids.map((mediaId) => ({ mediaId, description: long(MEDIA_DESCRIPTION_MAX) })), shown: ids },
    };
    const body = written(command).replace(/"([^"]*)"/gu, (_, inside: string) => `"${Array.from({ length: inside.length }, (_unit, index) => `\\u${inside.charCodeAt(index).toString(16).padStart(4, "0")}`).join("")}"`);
    expect(clubsRequestSchema.safeParse(JSON.parse(body)).error).toBeUndefined();
    expect(body.length).toBeGreaterThan(24_000);
    replies.set(WRITE, says({ ...answered, kind: "save_club", clubVersion: 2 }));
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

describe("reading clubs", () => {
  const SHARED = [
    ["club", `?view=club&clubId=${clubId}`, { view: "club", clubId }], ["clubs", "?view=clubs&text=valley&after=next%20page", { view: "clubs", text: "valley", after: "next page" }],
  ] as const;
  const OWN = [
    ["mine", "?view=mine&after=next", { view: "mine", after: "next" }], ["people", `?view=people&clubId=${clubId}&list=members`, { view: "people", clubId, list: "members" }],
    ["people", `?view=people&clubId=${clubId}&list=asked&memberId=${memberId}`, { view: "people", clubId, list: "asked", memberId }],
  ] as const;

  it.each([...SHARED, ...OWN])("answers a member under their own token, and never with the server's key: %s %s", async (view, query, asks) => {
    const token = await signIn();
    joined(true);
    replies.set(READ, says(whole(view)));
    expect(await get(query)).toEqual({ status: 200, ...whole(view) });
    expect(calls.at(-1)).toMatchObject({ what: READ, token, body: { p_query: asks } });
    expect(calls.map((call) => call.token)).not.toContain(SERVER_KEY);
    // An answer for somebody else, for nobody, of another view, or with more in it than the port allows is no answer.
    for (const more of [{ accountId: other }, { accountId: null }, { view: "elsewhere" }, { body: { ...bodies[view], addedBy: memberId } }]) {
      replies.set(READ, says(whole(view, more)));
      expect(await get(query)).toMatchObject({ status: 503 });
    }
    replies.set(READ, missing("read_clubs"));
    expect(await get(query)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it.each(SHARED)("answers a visitor after their age, and an account that has not joined: %s %s", async (view, query, asks) => {
    replies.set(PUBLIC, says(forAll(view)));
    expect(await get(query)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(query, saidYes())).toEqual({ status: 200, ...forAll(view) });
    expect(calls).toEqual([expect.objectContaining({ what: PUBLIC, body: { p_query: asks } })]);
    // The page has to know that somebody is signed in, so the answer says who, and no more about them.
    await signIn();
    expect(await get(query, saidYes())).toEqual({ status: 200, ...forAll(view, { accountId: alice.id }) });
    replies.set(ME, raise("SETUP_ACTOR_DISABLED"));
    expect(await get(query, saidYes()), "an account that is turned off").toEqual({ status: 200, ...forAll(view, { accountId: alice.id }) });
    expect(asked()).not.toContain(READ);
    // The public function knows nobody. One that names an account answered something else.
    replies.set(PUBLIC, says(forAll(view, { accountId: alice.id })));
    expect(await get(query, saidYes())).toMatchObject({ status: 503 });
  });

  it("shows nobody outside a person in a club, a private one or a closed one", async () => {
    const [[, club], [, clubs]] = SHARED;
    for (const more of [{ organisers: [] }, { organisers: [person] }, { me }, { access: "private" }, { closed: true }]) {
      replies.set(PUBLIC, says(forAll("club", { body: { ...open, ...more } })));
      expect(await get(club, saidYes()), JSON.stringify(more)).toMatchObject({ status: 503 });
    }
    for (const more of [{ access: "private" }, { closed: true }]) {
      replies.set(PUBLIC, says(forAll("clubs", { body: { rows: [card, { ...card, clubId: other, ...more }], next: null } })));
      expect(await get(clubs, saidYes()), JSON.stringify(more)).toMatchObject({ status: 503 });
    }
    // Somebody with a place in such a club does read it, and no other member.
    await signIn();
    joined(true);
    for (const more of [{ access: "private" }, { closed: true }]) {
      const mine = whole("club", { body: { ...bodies.club, ...more } });
      replies.set(READ, says(mine));
      expect(await get(club)).toEqual({ status: 200, ...mine });
      replies.set(READ, says(whole("club", { body: { ...bodies.club, ...more, me: { ...me, place: "none", since: null, can: [] } } })));
      expect(await get(club), JSON.stringify(more)).toMatchObject({ status: 503 });
    }
    replies.set(READ, says(whole("clubs", { body: { rows: [{ ...card, access: "private" }], next: null } })));
    expect(await get(clubs)).toMatchObject({ status: 503 });
  });

  it("doesn't take one club or person for another, or a member for a visitor", async () => {
    const [[, club]] = SHARED, [, , [, people]] = OWN;
    replies.set(PUBLIC, says(forAll("club", { body: { ...open, clubId: other } })));
    expect(await get(club, saidYes())).toMatchObject({ status: 503 });
    await signIn();
    joined(true);
    for (const body of [{ ...bodies.club, clubId: other }, open]) {
      replies.set(READ, says(whole("club", { body })));
      expect(await get(club)).toMatchObject({ status: 503 });
    }
    for (const someone of [{ ...person, memberId: other }, { state: "former" }]) {
      replies.set(READ, says(whole("people", { body: { rows: [{ ...row, person: someone }], next: null } })));
      expect(await get(people)).toMatchObject({ status: 503 });
    }
    // Nobody, or a name that the reader can't open now, is an answer.
    for (const rows of [[], [{ ...row, person: { state: "hidden", memberId } }]]) {
      replies.set(READ, says(whole("people", { body: { rows, next: null } })));
      expect(await get(people)).toMatchObject({ status: 200, body: { rows } });
    }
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

  it("asks a visitor to sign in for what is one person's", async () => {
    for (const [, query] of OWN) expect(await get(query, saidYes())).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
  });

  it("keeps the words of a refusal, and says nothing about saving", async () => {
    const [[, club]] = SHARED, [, [, people]] = OWN;
    replies.set(PUBLIC, raise("CLUBS_NOT_FOUND"));
    expect(await get(club, saidYes())).toEqual({ ...CLUBS_REFUSALS.CLUBS_NOT_FOUND, code: "CLUBS_NOT_FOUND" });
    replies.set(PUBLIC, raise("CLUBS_REQUEST_INVALID"));
    expect(await get(club, saidYes())).toEqual(INVALID);
    await signIn();
    joined(true);
    for (const code of ["CLUBS_NOT_MEMBER", "CLUBS_NOT_ORGANISER"] as const) {
      replies.set(READ, raise(code));
      expect(await get(people)).toEqual({ ...CLUBS_REFUSALS[code], code });
    }
    replies.set(READ, raise("CLUBS_REQUEST_INVALID"));
    expect(await get(people)).toEqual(INVALID);
  });

  it.each(["", "?view=toString", "?view=club", "?view=club&clubId=1", `?view=club&clubId=${clubId}&clubId=${other}`, "?view=clubs&accountId=1", "?view=clubs&text=", "?view=clubs&after=", "?view=clubs&after=next%00", "?view=mine&after=%00", `?view=people&clubId=${clubId}&list=members&after=%00`, "?view=clubs&text=val%00ley", "?view=people&list=members", `?view=people&clubId=${clubId}`, `?view=people&clubId=${clubId}&list=blocked`, "?view=mine&after=a&after=b"])(
    "is refused when no screen asks it: %s", async (query) => {
      await signIn();
      expect(await get(query, saidYes())).toEqual(INVALID);
      expect(calls).toEqual([]);
    });
});
