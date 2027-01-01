import { describe, expect, it } from "vitest";

import {
  canKeepOut, canReadAddress, canReadGuests, canReadNote, canReportEvent, canReportNote, canSeeEvent, CLUB_REPORT_DAYS, EVENT_WINES_MAX, eventActions, EVENTS_ADDING, EVENTS_HOURLY_ALLOWANCES,
  EVENTS_REFUSALS, EVENTS_VIEWS, eventsCommandSchema, eventsQuerySchema, eventsRequestSchema, eventsResultSchema, eventsViewAnswerSchema, eventTimeOf, eventTimeSchema,
  isEventsRefusal, matchesEventsResult, seatsToGive, takesPart, type ClubFacts, type EventFacts, type EventsCommand, type SeatNow, type Standing,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T = "2026-12-26T12:00:00.000000Z";
const details = {
  title: "Six reds from the Douro", about: "Bring a glass.\n\nWe start on time.", audience: "everyone", blind: true, startsLocal: "2027-03-12T19:00", timeZone: "Europe/Lisbon",
  minutes: 150, area: "Ribeira", address: "12 Example Street\nSecond floor", seats: 12,
} as const;
const wine = { wineId: uuid(50), editionId: null };
const accepts = (command: unknown) => eventsCommandSchema.safeParse(command).success;

const COMMANDS: EventsCommand[] = [
  { kind: "plan_event", clubId: uuid(1), ...details }, { kind: "plan_event", clubId: uuid(1), ...details, about: null, area: null, address: null, seats: null },
  { kind: "save_event", eventId: uuid(1), expectedVersion: 2, ...details }, { kind: "cancel_event", eventId: uuid(1) },
  { kind: "answer_event", eventId: uuid(1), coming: true }, { kind: "answer_event", eventId: uuid(1), coming: false },
  { kind: "keep_out", eventId: uuid(1), memberId: uuid(2), out: true },
  { kind: "save_wines", eventId: uuid(1), expectedVersion: 1, wines: [{ wine }, { wine }, { pourId: uuid(3) }] },
  { kind: "save_wines", eventId: uuid(1), expectedVersion: 1, wines: [] }, { kind: "show_wines", eventId: uuid(1), pourIds: [uuid(3)] },
  { kind: "save_note", eventId: uuid(1), pourId: uuid(3), words: "Plums.", halfStars: null }, { kind: "save_note", eventId: uuid(1), pourId: uuid(3), words: null, halfStars: 7 },
  { kind: "delete_note", noteId: uuid(4) },
];

describe("commands", () => {
  it("takes every command", () => {
    for (const command of COMMANDS) expect(accepts(command), command.kind).toBe(true);
    expect(new Set(COMMANDS.map(({ kind }) => kind)).size).toBe(eventsCommandSchema.options.length);
  });

  it("refuses details that can't be a tasting", () => {
    for (const wrong of [
      { title: "" }, { title: "a\nb" }, { title: "x".repeat(101) }, { about: "a\u0000b" }, { audience: "private" }, { startsLocal: "2027-03-12T19:00Z" },
      { startsLocal: "2027-03-12 19:00" }, { startsLocal: "2027-13-12T19:00" }, { startsLocal: "2027-03-12T24:00" }, { timeZone: "" }, { timeZone: "+01:00" },
      { minutes: 14 }, { minutes: 1441 }, { minutes: 90.5 }, { area: "a\nb" }, { address: "x".repeat(301) }, { seats: 0 }, { seats: 501 }, { startsAt: T },
    ]) expect(accepts({ kind: "plan_event", clubId: uuid(1), ...details, ...wrong }), JSON.stringify(wrong)).toBe(false);
  });

  it("refuses the same pour twice, too many wines, an empty note and stars outside the scale", () => {
    const list = (wines: unknown[]) => ({ kind: "save_wines", eventId: uuid(1), expectedVersion: 1, wines });
    for (const wines of [[{ pourId: uuid(3) }, { pourId: uuid(3) }], [{ pourId: uuid(3), wine }]]) expect(accepts(list(wines))).toBe(false);
    expect(accepts(list(Array(EVENT_WINES_MAX).fill({ wine })))).toBe(true);
    expect(accepts(list(Array(EVENT_WINES_MAX + 1).fill({ wine })))).toBe(false);
    for (const pourIds of [[], [uuid(3), uuid(3)]]) expect(accepts({ kind: "show_wines", eventId: uuid(1), pourIds })).toBe(false);
    for (const said of [{ words: null, halfStars: null }, { words: " ", halfStars: null }, { words: null, halfStars: 1 }, { words: null, halfStars: 11 }, { words: "x".repeat(1001), halfStars: 4 }]) {
      expect(accepts({ kind: "save_note", eventId: uuid(1), pourId: uuid(3), ...said }), JSON.stringify(said)).toBe(false);
    }
  });

  it("lets nobody say who is acting, which seat they get or when a wine was shown", () => {
    const request = { version: 1, accountId: uuid(1), operationKey: uuid(2), command: COMMANDS[4] };
    expect(eventsRequestSchema.safeParse(request).success).toBe(true);
    expect(eventsRequestSchema.safeParse({ ...request, actorId: uuid(9) }).success).toBe(false);
    for (const extra of [{ seat: "going" }, { memberId: uuid(9) }]) expect(accepts({ ...COMMANDS[4], ...extra })).toBe(false);
    expect(accepts({ kind: "save_wines", eventId: uuid(1), expectedVersion: 1, wines: [{ pourId: null, wine, shownAt: T }] })).toBe(false);
  });

  it("asks for leave to act only when a command adds something", () => {
    expect(Object.keys(EVENTS_ADDING)).toEqual(["plan_event", "save_event", "save_wines", "show_wines", "answer_event", "save_note"]);
    expect(new Set(Object.values(EVENTS_ADDING).map(([, action]) => action))).toEqual(new Set(Object.keys(EVENTS_HOURLY_ALLOWANCES)));
    expect(EVENTS_ADDING.save_note[0]).toBe("event_note");
  });
});

describe("results", () => {
  const answered = { version: 1, operationKey: uuid(2), replayed: false, outcome: "done" };
  const proof = (command: EventsCommand, result: object) =>
    matchesEventsResult({ version: 1, accountId: uuid(1), operationKey: uuid(2), command }, eventsResultSchema.parse({ ...answered, kind: command.kind, ...result }));

  it("proves only the request it answers", () => {
    const [seat, out, note] = [COMMANDS[4], COMMANDS[6], COMMANDS[10]];
    expect(proof(seat, { eventId: uuid(1), seat: "waiting" })).toBe(true);
    expect(proof(seat, { eventId: uuid(1), seat: "none" })).toBe(false);
    expect([proof(COMMANDS[5], { eventId: uuid(1), seat: "none" }), proof(COMMANDS[5], { eventId: uuid(1), seat: "going" })]).toEqual([true, false]);
    expect(proof(seat, { eventId: uuid(8), seat: "going" })).toBe(false);
    expect(proof(seat, { eventId: uuid(1), seat: "going", operationKey: uuid(9) })).toBe(false);
    expect(proof(out, { eventId: uuid(1), memberId: uuid(2), out: true })).toBe(true);
    expect(proof(out, { eventId: uuid(1), memberId: uuid(2), out: false })).toBe(false);
    expect(proof(out, { eventId: uuid(1), memberId: uuid(8), out: true })).toBe(false);
    expect(proof(note, { eventId: uuid(1), pourId: uuid(3), noteId: uuid(4) })).toBe(true);
    expect(proof(note, { eventId: uuid(1), pourId: uuid(8), noteId: uuid(4) })).toBe(false);
    expect(proof(COMMANDS[0], { eventId: uuid(77), eventVersion: 1 })).toBe(true);
    expect(proof(COMMANDS[12], { noteId: uuid(5) })).toBe(false);
    expect(proof(COMMANDS[3], { eventId: uuid(1), eventVersion: 2, kind: "save_event" })).toBe(false);
  });

  it("never carries an address", () => {
    expect(eventsResultSchema.safeParse({ ...answered, kind: "plan_event", eventId: uuid(1), eventVersion: 1, address: "12 Example Street" }).success).toBe(false);
    for (const [view, shape] of Object.entries(EVENTS_VIEWS)) expect(JSON.stringify(Object.keys(view === "event" ? {} : shape.shape)), view).not.toContain("address");
  });
});

describe("reads", () => {
  it("takes every view and an opaque page mark", () => {
    for (const query of [
      { view: "event", eventId: uuid(1) }, { view: "club_events", clubId: uuid(1), when: "coming" }, { view: "my_events", when: "past", after: "x" },
      { view: "wine_events", wine: uuid(50) }, { view: "wine_events", wine: uuid(50), edition: uuid(60) }, { view: "guests", eventId: uuid(1), list: "kept_out" }, { view: "notes", eventId: uuid(1), pourId: uuid(3) }, { view: "my_notes" },
    ]) expect(eventsQuerySchema.safeParse(query).success, query.view).toBe(true);
    expect(eventsQuerySchema.options).toHaveLength(Object.keys(EVENTS_VIEWS).length);
    expect(eventsQuerySchema.safeParse({ view: "notes", eventId: uuid(1) }).success).toBe(false);
  });

  it("answers a visitor with no person, and a seat only with its time", () => {
    const time = { startsAt: "2027-03-12T19:00:00.000000Z", startsLocal: "2027-03-12T19:00", timeZone: "Europe/Lisbon", endsAt: "2027-03-12T21:30:00.000000Z", endsLocal: "2027-03-12T21:30" };
    const body = {
      eventId: uuid(1), clubId: uuid(2), clubName: "Tuesday Tasters", title: details.title, state: "planned", time, audience: "everyone", area: null, seats: null, going: 0, waiting: 0,
      about: null, blind: true, eventVersion: 1, address: null, wines: [{ pourId: uuid(3), shownAt: null, wine: null }], me: null,
    };
    const fits = (change: object) => eventsViewAnswerSchema("event").safeParse({ version: 1, accountId: null, view: "event", body: { ...body, ...change } }).success;
    expect(fits({})).toBe(true);
    const me = (change: object) => fits({ me: { memberId: uuid(5), place: "member", seat: "going", since: T, can: ["stay_away"], ...change } });
    expect(me({})).toBe(true);
    for (const change of [{ since: null }, { seat: "none" }, { seat: "kept_out" }, { place: "removed" }]) expect(me(change), JSON.stringify(change)).toBe(false);
  });

  it("gives each refusal a plain message, and knows its own", () => {
    for (const { status, message } of Object.values(EVENTS_REFUSALS)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(message).toMatch(/^[A-Z].*\.$/);
    }
    expect([isEventsRefusal("EVENTS_STALE"), isEventsRefusal("toString"), isEventsRefusal("CLUBS_STALE")]).toEqual([true, false, false]);
  });
});

const club = (change: Partial<ClubFacts> = {}): ClubFacts => ({ access: "public", closed: false, hidden: false, ...change });
const event = (change: Partial<EventFacts> = {}): EventFacts => ({ audience: "everyone", cancelled: false, hidden: false, started: false, ended: false, ...change });
type Place = Standing["place"];
const PLACES: Place[] = ["none", "asked", "invited", "member", "organiser", "removed"];
const SEATS: SeatNow[] = ["none", "going", "waiting", "kept_out"];

describe("who sees a tasting", () => {
  it("opens for whoever sees the club, or only for those who are in it", () => {
    const seen = (one: EventFacts, facts = club()) => PLACES.filter((place) => canSeeEvent(facts, one, "member", place));
    expect(seen(event())).toEqual(PLACES);
    expect(seen(event({ audience: "club" }))).toEqual(["member", "organiser"]);
    expect(seen(event(), club({ access: "private" }))).toEqual(["invited", "member", "organiser"]);
    expect(seen(event({ hidden: true }))).toEqual([]);
    for (const place of ["none", "member"] as const) expect([event(), event({ audience: "club" })].map((one) => canSeeEvent(club(), one, "signed_out", place))).toEqual([true, false]);
  });

  it("lets somebody who was put out report for 30 days what their place opened", () => {
    const report = (one: EventFacts, shutOut: { place: Place; days: number } | null, facts = club({ access: "private" })) => canReportEvent(facts, one, "member", "none", shutOut);
    for (const [days, allowed] of [[0, true], [CLUB_REPORT_DAYS - 0.01, true], [CLUB_REPORT_DAYS, false]] as const) {
      expect(report(event({ audience: "club" }), { place: "member", days }), String(days)).toBe(allowed);
    }
    expect((["asked", "invited", "member", "organiser"] as const).map((place) => [event(), event({ audience: "club" })].map((one) => report(one, { place, days: 1 }))))
      .toEqual([[false, false], [true, false], [true, true], [true, true]]);
    expect(report(event({ hidden: true }), { place: "member", days: 1 })).toBe(false);
    expect(report(event(), null)).toBe(false);
    expect(canReportEvent(club(), event(), "signed_out", "none", null)).toBe(false);
  });
});

describe("what a seat opens", () => {
  const all = (allowed: (place: Place, seat: SeatNow) => boolean) => PLACES.flatMap((place) => SEATS.filter((seat) => allowed(place, seat)).map((seat) => `${place} ${seat}`));
  const organisers = SEATS.map((seat) => `organiser ${seat}`);

  it("shows the address to organisers and to people who are going, until the end", () => {
    const read = (one: EventFacts) => all((place, seat) => canReadAddress(one, place, seat));
    expect(read(event())).toEqual(["member going", ...organisers]);
    expect(read(event({ started: true }))).toEqual(["member going", ...organisers]);
    expect(read(event({ started: true, ended: true }))).toEqual(organisers);
    expect([event({ cancelled: true }), event({ hidden: true })].flatMap(read)).toEqual([]);
  });

  it("shows who is going to people who are going, and who waits or is kept out to organisers", () => {
    expect(all((place, seat) => canReadGuests(event(), place, seat, "going"))).toEqual(["member going", ...organisers]);
    for (const list of ["waiting", "kept_out"] as const) expect(all((place, seat) => canReadGuests(event(), place, seat, list))).toEqual(organisers);
    expect(all((place, seat) => canReadGuests(event({ hidden: true }), place, seat, "going"))).toEqual([]);
  });

  it("lets only an organiser keep somebody out, and only a member, until the club is closed", () => {
    const pairs = (facts: ClubFacts) => PLACES.flatMap((place) => PLACES.filter((theirs) => canKeepOut(facts, place, theirs)).map((theirs) => [place, theirs]));
    expect([pairs(club()), pairs(club({ closed: true }))]).toEqual([[["organiser", "member"]], []]);
  });

  it("opens the notes of others only for people who take part, and only about a wine that is shown", () => {
    const started = event({ started: true });
    // Also after a cancel. Then nobody writes one any more.
    for (const one of [started, event({ started: true, cancelled: true })]) expect(all((place, seat) => takesPart(one, place, seat))).toEqual(["member going", ...organisers]);
    for (const one of [event(), event({ started: true, hidden: true })]) expect(all((place, seat) => takesPart(one, place, seat))).toEqual([]);
    expect([true, false].map((shown) => canReadNote({ mine: false, shown }, started, "member", "going"))).toEqual([true, false]);
    expect(canReadNote({ mine: false, shown: false }, started, "organiser", "none")).toBe(false);
    expect(canReadNote({ mine: true, shown: false }, event({ hidden: true }), "none", "none")).toBe(true);
  });

  it("lets whoever could read a note report it, for 30 days after somebody else ended that", () => {
    const started = event({ started: true }), note = { mine: false, shown: true };
    const report = (place: Place, seat: SeatNow, days: number, one = note, facts = started) => canReportNote(one, facts, "member", "member", "kept_out", { place, seat, days });
    expect(all((place, seat) => report(place, seat, CLUB_REPORT_DAYS - 0.01))).toEqual(["member going", ...organisers]);
    expect([report("member", "going", CLUB_REPORT_DAYS), report("member", "going", 1, { mine: false, shown: false }), report("member", "going", 1, note, event())]).toEqual([false, false, false]);
    const reads = (viewer: "member" | "not_joined" | "signed_out", facts = started) => canReportNote(note, facts, viewer, "member", "going", null);
    expect([reads("member"), reads("not_joined"), reads("signed_out"), reads("member", event({ started: true, hidden: true }))]).toEqual([true, false, false, false]);
    expect(canReportNote(note, started, "member", "member", "none", null)).toBe(false);
    expect([started, event({ started: true, hidden: true })].map((one) => canReportNote({ mine: true, shown: true }, one, "member", "none", "none", null))).toEqual([true, false]);
  });

  it("gives free seats to those who wait, until the start", () => {
    const give = (seats: number | null, going: number, waiting: number, one = event()) => seatsToGive(one, { seats, going, waiting });
    expect([give(4, 4, 2), give(4, 3, 2), give(8, 3, 2), give(null, 3, 2), give(2, 3, 2)]).toEqual([0, 1, 2, 2, 0]);
    expect([give(null, 0, 2, event({ started: true })), give(null, 0, 2, event({ cancelled: true }))]).toEqual([0, 0]);
  });
});

describe("what a page offers", () => {
  const can = (place: Place, seat: SeatNow, change: Partial<EventFacts> = {}, facts = club()) => eventActions(facts, event(change), place, seat);

  it("fits the place, the seat and the hour", () => {
    expect(can("member", "none")).toEqual(["come"]);
    expect(can("member", "going")).toEqual(["stay_away"]);
    expect(can("member", "going", { started: true })).toEqual(["stay_away", "note"]);
    expect(can("member", "none", { started: true })).toEqual([]);
    expect(can("member", "kept_out")).toEqual([]);
    for (const place of ["none", "asked", "invited", "removed"] as const) expect(can(place, "none"), place).toEqual([]);
    expect(can("member", "none", {}, club({ closed: true }))).toEqual([]);
    expect(can("organiser", "none")).toEqual(["come", "edit", "cancel", "wines"]);
    expect(can("organiser", "none", { started: true })).toEqual(["note", "cancel", "wines"]);
    expect(can("organiser", "none", { started: true, ended: true })).toEqual(["note", "wines"]);
    expect(can("organiser", "going", { cancelled: true })).toEqual(["stay_away"]);
    expect(can("member", "going", { cancelled: true, started: true })).toEqual(["stay_away"]);
    expect(can("organiser", "none", { started: true, ended: true }, club({ closed: true }))).toEqual(["note"]);
  });
});

describe("the time of a tasting", () => {
  const time = (startsLocal: string, timeZone = "Europe/Paris", minutes = 120) => eventTimeOf({ startsLocal, timeZone, minutes });

  it("keeps the clock on the wall and gives the moments it means", () => {
    expect(eventTimeSchema.parse(time("2027-03-12T19:00"))).toEqual({ startsAt: "2027-03-12T18:00:00.000000Z", startsLocal: "2027-03-12T19:00", timeZone: "Europe/Paris", endsAt: "2027-03-12T20:00:00.000000Z", endsLocal: "2027-03-12T21:00" });
    expect(time("2027-07-12T19:00")).toMatchObject({ startsAt: "2027-07-12T17:00:00.000000Z" });
    // The night when the clocks go forward: two hours pass, not one.
    expect(time("2027-03-28T01:30")).toMatchObject({ startsAt: "2027-03-28T00:30:00.000000Z", endsAt: "2027-03-28T02:30:00.000000Z", endsLocal: "2027-03-28T04:30" });
    expect(time("2027-12-31T22:00", "Asia/Tokyo", 180)).toMatchObject({ endsLocal: "2028-01-01T01:00" });
    // The last night that can be planned.
    expect(eventTimeSchema.parse(time("2099-12-31T23:30"))).toMatchObject({ endsLocal: "2100-01-01T01:30" });
    expect(accepts({ kind: "plan_event", clubId: uuid(1), ...details, startsLocal: "2100-01-01T01:30" })).toBe(false);
  });

  it("tells a time that a clock change skips or brings twice from a day or a zone that isn't one", () => {
    expect(["2027-03-28T02:30", "2027-10-31T02:30"].map((local) => time(local))).toEqual(["unclear", "unclear"]);
    expect([time("2027-02-30T19:00"), time("2027-03-12T19:00", "Nowhere/Else")]).toEqual(["unknown", "unknown"]);
  });
});
