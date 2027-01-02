// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EVENT_ADDRESS_MAX, EVENT_MINUTES_MAX, EVENT_SEATS_MAX, EVENT_WINES_MAX, EVENTS_REFUSALS, eventsRequestSchema } from "@/domains/pilot/clubs/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key", ADDRESS = `${ORIGIN}/api/pilot/clubs/events`;
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [WRITE, READ, PUBLIC, ME] = ["write_club_event", "read_club_events", "public_club_events", "read_my_membership"].map(rpc);
const uuid = (end: string) => `00000000-0000-4000-8000-${end.padStart(12, "0")}`;
const [eventId, clubId, memberId, operationKey, other, pourId, wineId, editionId, noteId] = ["a1", "a2", "b1", "e1", "c3", "d1", "d2", "d3", "d4"].map(uuid);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string, cookie = "") => told(await GET(new Request(`${ADDRESS}${query}`, { headers: cookie ? { cookie } : {} })));
const send = (body: string, headers: Record<string, string> = { Origin: ORIGIN }) => POST(new Request(ADDRESS, { method: "POST", headers, body }));
const written = (command: object, more: object = {}) => JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more });
const post = async (command: object, more?: object) => told(await send(written(command, more)));
const signIn = async () => (await signInAs(alice)).access;
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

const at = "2027-03-14T18:00:00.000000Z";
const details = {
  title: "Three reds", about: "Bring a glass.", audience: "everyone", blind: true, startsLocal: "2027-03-14T19:00", timeZone: "Europe/Paris", minutes: 120,
  area: "A valley", address: "1 Example Lane", seats: 8,
};
const save = { kind: "save_event", eventId, expectedVersion: 1, ...details };
const answered = { version: 1, operationKey, replayed: false, outcome: "done" };
const UNSURE = "We don't know if this went through. Try again in a moment.";
const NOTHING = expect.stringContaining("this try changed nothing") as string;
const INVALID = { status: 400, code: "EVENTS_REQUEST_INVALID", message: "Something in this request isn't right." };

const wine = { wineId, editionId: null, producer: "Example Estate", name: "A red", vintage: null, style: "red" };
const time = { startsAt: at, startsLocal: details.startsLocal, timeZone: details.timeZone, endsAt: "2027-03-14T20:00:00.000000Z", endsLocal: "2027-03-14T21:00" };
const card = { eventId, clubId, clubName: "Example Tasters", title: details.title, state: "planned", time, audience: "everyone", area: details.area, seats: 8, going: 2, waiting: 0 };
const covered = { pourId, shownAt: null, wine: null }, shown = { pourId: other, shownAt: at, wine };
const person = { state: "member", memberId, handle: "alice_example", displayName: "Alice Example" };
const me = { memberId, place: "member", seat: "going", since: at, can: ["stay_away"] };
const open = { ...card, about: details.about, blind: true, eventVersion: 1, address: null as string | null, wines: [covered, shown] as object[], me: null as null | object };
const note = { noteId, words: "Cherries.", halfStars: 8, writtenAt: at };
const bodies = {
  event: { ...open, address: details.address, me },
  club_events: { rows: [card], next: "next page" },
  wine_events: { rows: [{ event: card, pourId, shownAt: at, wine }], next: null },
  my_events: { rows: [{ event: card, seat: "going" }], next: null },
  guests: { rows: [{ person, since: at, canChange: false }], next: null },
  notes: { rows: [{ ...note, person, mine: true }], next: null },
  my_notes: { rows: [{ ...note, eventId, title: details.title, time, pourId, wine: null }], next: null },
};
const whole = (view: keyof typeof bodies, more: object = {}) => ({ version: 1, accountId: alice.id as string | null, view, body: bodies[view] as object, ...more });
/** The same answer, as everybody may read it. */
const forAll = (view: keyof typeof bodies, more: object = {}) => whole(view, { accountId: null, body: view === "event" ? open : bodies[view], ...more });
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

describe("what a person does about a tasting", () => {
  it.each([
    [{ kind: "plan_event", clubId, ...details }, { eventId, eventVersion: 1 }], [save, { eventId, eventVersion: 2 }], [{ kind: "cancel_event", eventId }, { eventId, eventVersion: 2 }],
    [{ kind: "answer_event", eventId, coming: true }, { eventId, seat: "waiting" }], [{ kind: "keep_out", eventId, memberId, out: true }, { eventId, memberId, out: true }],
    [{ kind: "save_wines", eventId, expectedVersion: 1, wines: [{ pourId }, { wine: { wineId, editionId } }] }, { eventId, eventVersion: 2 }], [{ kind: "show_wines", eventId, pourIds: [pourId] }, { eventId, eventVersion: 2 }],
    [{ kind: "save_note", eventId, pourId, words: "Cherries.", halfStars: 8 }, { eventId, pourId, noteId }], [{ kind: "delete_note", noteId }, { noteId }],
  ])("goes whole to the database, with their token and their key: $kind", async (command, more) => {
    const token = await signIn(), answer: Record<string, unknown> = { ...answered, kind: command.kind, ...more };
    replies.set(WRITE, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [WRITE, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, p_command: command });
    // An answer to another request is no answer.
    const wrongs = [{ operationKey: other }, { kind: "elsewhere" }, ...(["eventId", "memberId", "pourId", "noteId"] as const).filter((key) => key in command).map((key) => ({ [key]: other })), ...("coming" in command ? [{ seat: "none" }] : []), ...("out" in command ? [{ out: false }] : [])];
    for (const wrong of wrongs) {
      replies.set(WRITE, says({ ...answer, ...wrong }));
      expect(await post(command), JSON.stringify(wrong)).toMatchObject({ status: 503, code: "CLUBS_UNCONFIRMED", message: UNSURE });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: other })).toEqual({ status: 409, code: "ACCOUNT_CHANGED", message: EVENTS_REFUSALS.ACCOUNT_CHANGED.message });
    expect(asked()).toEqual(["GET user"]);
  });

  it("isn't ready while the database has no function for it, which is no fault, unlike other arguments", async () => {
    await signIn();
    replies.set(WRITE, missing("write_club_event"));
    expect(await post(save)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(WRITE, () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: "Perhaps you meant to call the function public.write_club_event(p_key)" }, { status: 404 }));
    expect(await post(save)).toMatchObject({ status: 503, code: "CLUBS_NO_ANSWER", message: NOTHING });
  });

  it("keeps the words of a refusal", async () => {
    await signIn();
    for (const [code, { status, message }] of Object.entries(EVENTS_REFUSALS)) {
      replies.set(WRITE, raise(code));
      expect(await post(save)).toEqual({ status, code, message });
    }
  });

  it("asks nothing of the database for a visitor, another site, a broken request or a command about a club", async () => {
    expect(await post(save)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await send(written(save), headers))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "cancel_event" }, { ...save, actorId: other }, { ...save, minutes: 5 }, { ...save, timeZone: "the valley" }, { kind: "save_note", eventId, pourId, words: null, halfStars: null }, { kind: "close_club", clubId }, { kind: "toString" }]) {
      expect(await post(command), JSON.stringify(command)).toMatchObject({ status: 400, code: "EVENTS_REQUEST_INVALID" });
    }
    for (const body of [written(save).padEnd(32769), "{"]) expect(await told(await send(body))).toMatchObject({ status: 400, code: "EVENTS_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });

  it("takes the longest words and the longest list there can be, with every letter escaped", async () => {
    await signIn();
    const long = (letters: number) => "é".repeat(letters - 1) + "a";
    const commands = [
      [{ ...save, title: long(100), about: long(2000), area: long(80), address: long(EVENT_ADDRESS_MAX), minutes: EVENT_MINUTES_MAX, seats: EVENT_SEATS_MAX }, { eventId, eventVersion: 2 }],
      [{ kind: "save_wines", eventId, expectedVersion: 1_000_000, wines: Array.from({ length: EVENT_WINES_MAX }, () => ({ wine: { wineId, editionId } })) }, { eventId, eventVersion: 2 }],
    ] as const;
    for (const [command, more] of commands) {
      const body = written(command).replace(/"([^"]*)"/gu, (_, inside: string) => `"${Array.from({ length: inside.length }, (_unit, index) => `\\u${inside.charCodeAt(index).toString(16).padStart(4, "0")}`).join("")}"`);
      expect(eventsRequestSchema.safeParse(JSON.parse(body)).error).toBeUndefined();
      expect(body.length).toBeGreaterThan(16_000);
      replies.set(WRITE, says({ ...answered, kind: command.kind, ...more }));
      expect(await told(await send(body))).toMatchObject({ status: 200 });
      expect(calls.at(-1)?.body).toEqual({ p_operation_key: operationKey, p_command: command });
    }
  });
});

describe("reading tastings", () => {
  const SHARED = [
    ["event", `?view=event&eventId=${eventId}`, { view: "event", eventId }], ["club_events", `?view=club_events&clubId=${clubId}&when=past&after=next%20page`, { view: "club_events", clubId, when: "past", after: "next page" }],
    ["wine_events", `?view=wine_events&wine=${wineId}&edition=${editionId}`, { view: "wine_events", wine: wineId, edition: editionId }],
  ] as const;
  const OWN = [
    ["my_events", "?view=my_events&when=coming", { view: "my_events", when: "coming" }], ["guests", `?view=guests&eventId=${eventId}&list=going`, { view: "guests", eventId, list: "going" }],
    ["notes", `?view=notes&eventId=${eventId}&pourId=${pourId}`, { view: "notes", eventId, pourId }], ["my_notes", "?view=my_notes&after=next", { view: "my_notes", after: "next" }],
  ] as const;
  const [[, EVENT], [, CLUB], [, WINE]] = SHARED;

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
    replies.set(READ, missing("read_club_events"));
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
    expect(asked()).not.toContain(READ);
  });

  it("shows nobody outside an address, a person's seat, a tasting for the club alone or a wine that is covered", async () => {
    for (const more of [{ address: details.address }, { me }, { audience: "club" }, { wines: [{ ...covered, wine }] }]) {
      replies.set(PUBLIC, says(forAll("event", { body: { ...open, ...more } })));
      expect(await get(EVENT, saidYes()), JSON.stringify(more)).toMatchObject({ status: 503 });
    }
    const closed = { ...card, eventId: other, audience: "club" };
    for (const [view, query, rows] of [["club_events", CLUB, [card, closed]], ["wine_events", WINE, [{ ...bodies.wine_events.rows[0], event: closed }]]] as const) {
      replies.set(PUBLIC, says(forAll(view, { body: { rows, next: null } })));
      expect(await get(query, saidYes()), view).toMatchObject({ status: 503 });
      // Somebody in that club does read it.
      await signIn();
      joined(true);
      replies.set(READ, says(whole(view, { body: { rows, next: null } })));
      expect(await get(query), view).toMatchObject({ status: 200, body: { rows } });
      jar.getAll().forEach(({ name }) => jar.set(name, "", { maxAge: 0 }));
    }
  });

  it("gives a member only what their place and their seat open", async () => {
    await signIn();
    joined(true);
    const no = { seat: "none", since: null }, named = [{ ...covered, wine }], hidden = { address: null };
    const answers: [boolean, object, object][] = [
      [true, {}, {}], [true, { place: "organiser", ...no }, { wines: named }], [true, { place: "none", ...no }, hidden], [true, { seat: "waiting" }, hidden], [true, {}, { ...hidden, state: "cancelled", audience: "club" }],
      // A wine that is covered.
      [false, {}, { wines: named }], [false, { place: "invited", ...no }, { ...hidden, wines: named }],
      // The address.
      [false, no, {}], [false, { seat: "waiting" }, {}], [false, { place: "none", ...no }, {}], [false, { place: "invited" }, {}], [false, {}, { state: "cancelled" }], [false, { place: "organiser", ...no }, { state: "cancelled" }],
      // A tasting for the club alone.
      [false, { place: "none", ...no }, { ...hidden, audience: "club" }], [false, { place: "invited", ...no }, { ...hidden, audience: "club" }], [true, { place: "organiser", ...no }, { audience: "club" }],
    ];
    for (const [opens, place, more] of answers) {
      const theirs = whole("event", { body: { ...bodies.event, ...more, me: { ...me, ...place } } });
      replies.set(READ, says(theirs));
      expect(await get(EVENT), JSON.stringify([place, more])).toEqual(opens ? { status: 200, ...theirs } : { status: 503, message: expect.any(String) as string });
    }
  });

  it("doesn't take one tasting or club for another, or a member for a visitor", async () => {
    replies.set(PUBLIC, says(forAll("event", { body: { ...open, eventId: other } })));
    expect(await get(EVENT, saidYes())).toMatchObject({ status: 503 });
    await signIn();
    joined(true);
    for (const body of [{ ...bodies.event, eventId: other }, open]) {
      replies.set(READ, says(whole("event", { body })));
      expect(await get(EVENT)).toMatchObject({ status: 503 });
    }
    replies.set(READ, says(whole("club_events", { body: { rows: [card, { ...card, clubId: other }], next: null } })));
    expect(await get(CLUB)).toMatchObject({ status: 503 });
  });

  it("asks a visitor to sign in for what is for guests or for one person", async () => {
    for (const [, query] of OWN) expect(await get(query, saidYes())).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
  });

  it("keeps the words of a refusal, and says nothing about saving", async () => {
    for (const code of ["EVENTS_NOT_FOUND", "CLUBS_NOT_FOUND"] as const) {
      replies.set(PUBLIC, raise(code));
      expect(await get(EVENT, saidYes())).toEqual({ ...EVENTS_REFUSALS[code], code });
    }
    await signIn();
    joined(true);
    for (const code of ["EVENTS_NOT_GUEST", "EVENTS_NOT_ORGANISER"] as const) {
      replies.set(READ, raise(code));
      expect(await get(OWN[1][1])).toEqual({ ...EVENTS_REFUSALS[code], code });
    }
    replies.set(READ, raise("EVENTS_REQUEST_INVALID"));
    expect(await get(OWN[1][1])).toEqual(INVALID);
  });

  it.each(["", "?view=club", "?view=event", "?view=event&eventId=1", `?view=event&eventId=${eventId}&eventId=${other}`, `?view=club_events&clubId=${clubId}`, "?view=my_events&when=now", `?view=guests&eventId=${eventId}&list=all`, `?view=notes&eventId=${eventId}`, "?view=my_notes&accountId=1", "?view=my_notes&after=%00", `?view=guests&eventId=${eventId}&list=going&after=next%00`])(
    "is refused when no screen asks it: %s", async (query) => {
      await signIn();
      expect(await get(query, saidYes())).toEqual(INVALID);
      expect(calls).toEqual([]);
    });
});
