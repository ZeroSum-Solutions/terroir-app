import { describe, expect, it } from "vitest";

import {
  admit, ana, bo, club, clubs, come, crowd, cy, DAY, details, di, enter, eve, guests, HOUR, keepOut, member, note, page, pass, plan, pour, profile,
  read, red, refusalOf, remove, role, save, seat, send, sendClub, told, UNTIL_START, uuid, words,
} from "./fake-events-helpers";
import { CLUB_REPORT_DAYS, type EventsCommand, type EventsQuery } from "./port";

describe("planning", () => {
  it("shows a new tasting with its time, to a visitor too, and never its address", async () => {
    const clubId = await club(), eventId = await plan(clubId);
    expect(await page(null, eventId)).toEqual({
      eventId, clubId, clubName: "Tuesday Tasters", title: details.title, state: "planned", audience: "everyone", area: "Ribeira", seats: 2, going: 0, waiting: 0, about: "Bring a glass.",
      time: { startsAt: "2026-12-27T19:00:00.000000Z", startsLocal: "2026-12-27T19:00", timeZone: "Europe/Lisbon", endsAt: "2026-12-27T21:00:00.000000Z", endsLocal: "2026-12-27T21:00" },
      blind: false, eventVersion: 1, address: null, wines: [], me: null,
    });
    expect(await page(ana, eventId)).toMatchObject({ address: "12 Example Street", me: { memberId: member(ana), place: "organiser", seat: "none", since: null, can: ["come", "edit", "cancel", "wines"] } });
    expect(await page(cy, eventId)).toMatchObject({ address: null, me: { place: "member", can: ["come"] } });
  });

  it("is for organisers of a club that they can see and that is open", async () => {
    const clubId = await club(), command = { kind: "plan_event" as const, clubId, ...details };
    expect(await send(cy, command)).toBe("EVENTS_NOT_ORGANISER");
    expect(await send(ana, { ...command, clubId: uuid(999) })).toBe("CLUBS_NOT_FOUND");
    await sendClub(ana, { kind: "save_club", clubId, expectedVersion: 1, ...words("private") });
    enter(uuid(30), 30);
    expect(await send(uuid(30), command)).toBe("CLUBS_NOT_FOUND");
    expect(await refusalOf(uuid(30), { view: "club_events", clubId, when: "coming" })).toBe("CLUBS_NOT_FOUND");
    await sendClub(ana, { kind: "close_club", clubId });
    expect(await send(ana, command)).toBe("EVENTS_UNAVAILABLE");
  });

  it("refuses a time that has passed and one that the clocks skip", async () => {
    const clubId = await club(), at = (startsLocal: string, timeZone = "Europe/Lisbon") => send(ana, { kind: "plan_event", clubId, ...details, startsLocal, timeZone });
    expect(await at("2026-12-26T12:00")).toBe("EVENTS_TIME_PAST");
    expect(await at("2026-12-26T12:01")).toMatchObject({ outcome: "done" });
    expect(await at("2027-03-28T01:30")).toBe("EVENTS_TIME_UNCLEAR");
    for (const [local, zone] of [["2027-03-12T19:00", "Nowhere/Else"], ["2027-02-30T19:00"]]) expect(await at(local, zone)).toBe("EVENTS_REQUEST_INVALID");
  });

  it("shows a tasting for the club alone to those who are in it", async () => {
    const clubId = await crowd(), eventId = await plan(clubId, { audience: "club" });
    expect(await page(cy, eventId)).toMatchObject({ audience: "club" });
    for (const out of [di, null]) {
      expect(await refusalOf(out, { view: "event", eventId })).toBe("EVENTS_NOT_FOUND");
      expect((await read(out, { view: "club_events", clubId, when: "coming" })).rows).toEqual([]);
    }
    expect(await come(di, eventId)).toBe("EVENTS_NOT_FOUND");
    clubs.hideEvent(eventId);
    for (const who of [ana, cy]) expect(await refusalOf(who, { view: "event", eventId })).toBe("EVENTS_NOT_FOUND");
    expect(await send(ana, save(eventId, 1, { title: "New words" }))).toBe("EVENTS_NOT_FOUND");
    expect(await send(ana, { kind: "cancel_event", eventId })).toMatchObject({ outcome: "done" });
  });

  it("saves over the version that was opened, and tells those who come only when the time or the place changes", async () => {
    const eventId = await plan(await club());
    for (const who of [cy, di, eve]) await come(who, eventId);
    expect(await send(cy, save(eventId, 1))).toBe("EVENTS_NOT_ORGANISER");
    expect(await send(ana, save(eventId, 1))).toMatchObject({ outcome: "unchanged", eventVersion: 1 });
    expect(await send(ana, save(eventId, 1, { title: "Seven reds" }))).toMatchObject({ outcome: "done", eventVersion: 2 });
    expect(told()).toEqual([]);
    expect(await send(ana, save(eventId, 1, { title: "Eight reds" }))).toBe("EVENTS_STALE");
    for (const [n, change] of [{ startsLocal: "2026-12-27T20:00" }, { startsLocal: "2026-12-27T20:00", area: null }, { startsLocal: "2026-12-27T20:00", area: null, address: "Next door" }].entries()) {
      clubs.eventNotices = [];
      expect(await send(ana, save(eventId, 2 + n, { title: "Seven reds", ...change }))).toMatchObject({ outcome: "done" });
      expect(told()).toEqual([cy, di, eve].map((who) => [member(who), "event_moved"]));
    }
    expect(await send(ana, save(eventId, 5, { startsLocal: "2026-12-26T11:00" }))).toBe("EVENTS_TIME_PAST");
    expect(await send(ana, save(eventId, 5, { startsLocal: "2027-03-28T01:30" }))).toBe("EVENTS_TIME_UNCLEAR");
    // Nobody who is kept out hears that it moved.
    await send(ana, keepOut(eventId, cy));
    clubs.eventNotices = [];
    await send(ana, save(eventId, 5, { title: "Seven reds", startsLocal: "2026-12-27T21:00", area: null, address: "Next door" }));
    expect(told()).toEqual([di, eve].map((who) => [member(who), "event_moved"]));
    pass(UNTIL_START + 2 * HOUR);
    expect(await send(ana, save(eventId, 6, { startsLocal: "2026-12-29T19:00" }))).toBe("EVENTS_UNAVAILABLE");
    // What is already so is no refusal, also when it is too late for a change.
    expect(await send(ana, save(eventId, 6, { title: "Seven reds", startsLocal: "2026-12-27T21:00", area: null, address: "Next door" }))).toMatchObject({ outcome: "unchanged" });
  });
});

describe("seats", () => {
  it("gives a seat while one is free, and the next free one to whoever has waited longest", async () => {
    const eventId = await plan(await club());
    for (const [who, now] of [[cy, "going"], [di, "going"], [eve, "waiting"], [bo, "waiting"]] as const) expect(await come(who, eventId)).toMatchObject({ outcome: "done", seat: now });
    expect(await come(eve, eventId)).toMatchObject({ outcome: "unchanged", seat: "waiting" });
    expect(await page(eve, eventId)).toMatchObject({ going: 2, waiting: 2, me: { seat: "waiting", can: ["stay_away"] } });
    const waited = (await page(eve, eventId)).me!.since!;
    expect(await come(cy, eventId, false)).toMatchObject({ outcome: "done", seat: "none" });
    expect(await come(cy, eventId, false)).toMatchObject({ outcome: "unchanged", seat: "none" });
    expect((await page(eve, eventId)).me!.since! > waited).toBe(true);
    expect([await seat(eve, eventId), await seat(bo, eventId), told()]).toEqual(["going", "waiting", [[member(eve), "event_seat"]]]);
    // Who comes back waits behind those who are there.
    expect(await come(cy, eventId)).toMatchObject({ seat: "waiting" });
    expect(await guests(ana, eventId, "waiting")).toEqual([bo, cy].map(member));
  });

  it("gives more seats away at once, takes none back, and has no limit without a number", async () => {
    const eventId = await plan(await club());
    for (const who of [cy, di, eve, bo]) await come(who, eventId);
    expect(await send(ana, save(eventId, 1, { seats: 1 }))).toBe("EVENTS_SEATS_TAKEN");
    expect(await send(ana, save(eventId, 1, { seats: 3 }))).toMatchObject({ outcome: "done" });
    expect(told()).toEqual([[member(eve), "event_seat"]]);
    await send(ana, save(eventId, 2, { seats: null }));
    expect(await guests(ana, eventId)).toEqual([cy, di, eve, bo].map(member));
    expect(await come(ana, eventId)).toMatchObject({ seat: "going" });
  });

  it("passes over somebody whose account is turned off, who keeps their turn", async () => {
    const eventId = await plan(await club(), { seats: 1 });
    for (const who of [cy, di, eve]) await come(who, eventId);
    profile(di).disabled = true;
    await come(cy, eventId, false);
    expect([await seat(eve, eventId), told()]).toEqual(["going", [[member(eve), "event_seat"]]]);
    await come(eve, eventId, false);
    // Nobody else waits, so a yes gets the seat. Whoever is turned on again has waited longer than the next one.
    expect(await come(bo, eventId)).toMatchObject({ seat: "going" });
    await come(bo, eventId, false);
    profile(di).disabled = false;
    clubs.eventNotices = [];
    expect(await come(cy, eventId)).toMatchObject({ seat: "waiting" });
    expect([await seat(di, eventId), told()]).toEqual(["going", [[member(di), "event_seat"]]]);
    // The seat of somebody who is turned off stays theirs. They hear nothing meanwhile.
    profile(di).disabled = true;
    clubs.eventNotices = [];
    await send(ana, save(eventId, 1, { title: "Seven reds", area: "Foz", seats: 1 }));
    expect([await seat(cy, eventId), (await page(ana, eventId)).going]).toEqual(["waiting", 1]);
    await send(ana, { kind: "cancel_event", eventId });
    expect(told()).toEqual([[member(cy), "event_moved"], [member(cy), "event_cancelled"]]);
  });

  it("gives a seat that is free to somebody who waits, once their account is on again and they say yes", async () => {
    const eventId = await plan(await club(), { seats: 1 });
    for (const who of [cy, di, eve]) await come(who, eventId);
    expect([await come(di, eventId), (await page(cy, eventId)).waiting]).toMatchObject([{ seat: "waiting", outcome: "unchanged" }, 2]);
    for (const who of [di, eve]) profile(who).disabled = true;
    await come(cy, eventId, false);
    expect(await page(ana, eventId)).toMatchObject({ going: 0, waiting: 2 });
    for (const who of [di, eve]) profile(who).disabled = false;
    clubs.eventNotices = [];
    // Di has waited longer than Eve, who asks first.
    expect(await come(eve, eventId)).toMatchObject({ seat: "waiting", outcome: "unchanged" });
    expect((await page(eve, eventId)).me!.can).toEqual(["stay_away"]);
    expect(told()).toEqual([[member(di), "event_seat"]]);
    await come(di, eventId, false);
    expect(await seat(eve, eventId)).toBe("going");
    profile(di).disabled = true;
    await come(eve, eventId, false);
    profile(di).disabled = false;
    await come(di, eventId);
    clubs.eventNotices = [];
    expect(await come(di, eventId)).toMatchObject({ seat: "going", outcome: "unchanged" });
    // Alone beside a free seat.
    await come(eve, eventId);
    profile(eve).disabled = true;
    await come(di, eventId, false);
    profile(eve).disabled = false;
    expect(await page(eve, eventId)).toMatchObject({ seats: 1, going: 0, waiting: 1, me: { seat: "waiting", can: ["come", "stay_away"] } });
    expect(await come(eve, eventId)).toMatchObject({ seat: "going", outcome: "done" });
    expect(told()).toEqual([]);
  });

  it.each([
    ["a tasting is saved", di, (_: string, id: string) => send(ana, save(id, 1, { title: "Seven reds", seats: 1 }))],
    ["somebody who waits says no", eve, (_: string, id: string) => come(di, id, false)],
    ["somebody who waits is kept out", eve, (_: string, id: string) => send(ana, keepOut(id, di))],
    ["somebody is let in again", di, (_: string, id: string) => send(ana, keepOut(id, cy, false))],
    ["somebody who waits leaves the club", eve, (clubId: string) => sendClub(di, { kind: "leave_club", clubId })],
  ])("hands out a seat that was free already when %s", async (_when, next, change) => {
    const clubId = await club(), eventId = await plan(clubId, { seats: 1 });
    for (const who of [cy, di, eve]) await come(who, eventId);
    for (const who of [di, eve]) profile(who).disabled = true;
    await send(ana, keepOut(eventId, cy));
    for (const who of [di, eve]) profile(who).disabled = false;
    await change(clubId, eventId);
    expect([await guests(ana, eventId), told()]).toEqual([[member(next)], [[member(next), "event_seat"]]]);
  });

  it("answers people outside the club, and the same for any id when somebody stays away", async () => {
    const eventId = await plan(await crowd());
    expect(await come(di, eventId)).toBe("EVENTS_NOT_MEMBER");
    expect(await come(di, uuid(999))).toBe("EVENTS_NOT_FOUND");
    for (const id of [eventId, uuid(999)]) expect(await come(di, id, false)).toMatchObject({ outcome: "unchanged", seat: "none" });
  });

  it("closes when it starts: nobody comes, nobody moves up, and anybody can still say no", async () => {
    const eventId = await plan(await club());
    for (const who of [cy, di, eve]) await come(who, eventId);
    pass(UNTIL_START);
    expect(await come(bo, eventId)).toBe("EVENTS_UNAVAILABLE");
    expect(await come(cy, eventId, false)).toMatchObject({ outcome: "done" });
    expect([await seat(eve, eventId), told()]).toEqual(["waiting", []]);
  });

  it.each([
    ["leaves the club", (clubId: string) => sendClub(cy, { kind: "leave_club", clubId })],
    ["is put out", (clubId: string) => sendClub(ana, remove(clubId, cy))],
    ["blocks an organiser", async () => clubs.block(cy, ana)],
    ["leaves Terroir", async () => clubs.leaveTerroir(cy)],
  ])("frees the seat of somebody who %s, and tells them no address any more", async (_how, end) => {
    const clubId = await club(), eventId = await plan(clubId), other = await plan(clubId, { startsLocal: "2026-12-26T13:00" });
    for (const who of [cy, di, eve]) await come(who, eventId);
    await come(cy, other);
    pass(2 * HOUR);
    expect(await page(cy, eventId)).toMatchObject({ address: "12 Example Street" });
    await end(clubId);
    expect([await guests(ana, eventId), told()]).toEqual([[di, eve].map(member), [[member(eve), "event_seat"]]]);
    // In a tasting that has started the row stays and opens nothing.
    expect(await guests(ana, other)).toEqual([]);
    if (profile(cy).closed) return;
    expect(await page(cy, other)).toMatchObject({ address: null, me: { place: "none", seat: "none", can: [] } });
    expect(await refusalOf(cy, { view: "guests", eventId: other, list: "going" })).toBe("EVENTS_NOT_GUEST");
  });

  it("closes the club of a last organiser who leaves Terroir before their own places end", async () => {
    const clubId = await crowd("private"), eventId = await plan(clubId, { seats: 1 });
    for (const who of [ana, cy]) await come(who, eventId);
    // Di's invite does nothing, because of the block with Ana. Eve's counts.
    clubs.block(di, ana);
    for (const who of [di, eve]) await sendClub(bo, admit(clubId, who));
    await sendClub(bo, { kind: "leave_club", clubId });
    clubs.leaveTerroir(ana);
    // Nobody gets Ana's seat in a tasting that is cancelled in the same moment.
    expect([(await page(cy, eventId)).state, told()]).toEqual(["cancelled", [[member(cy), "event_cancelled"]]]);
    // And nobody can report a private club that they never could open.
    expect([di, eve].map((who) => clubs.mayReport(who, clubId))).toEqual([false, true]);
  });

  it("tells somebody whose place in the club ended nothing of a tasting that had started", async () => {
    const clubId = await club(), eventId = await plan(clubId, { seats: null });
    for (const who of [bo, cy, di, eve]) await come(who, eventId);
    pass(UNTIL_START);
    await sendClub(ana, remove(clubId, cy));
    clubs.block(di, ana);
    await sendClub(eve, { kind: "leave_club", clubId });
    await sendClub(ana, { kind: "close_club", clubId });
    expect(told()).toEqual([[member(bo), "event_cancelled"]]);
  });

  it("ends the seats of one club alone, and gives back a seat in a tasting that had started to somebody who comes back", async () => {
    const clubId = await club(), started = await plan(clubId, { startsLocal: "2026-12-26T13:00" }), other = await plan(await club());
    for (const eventId of [started, other]) await come(cy, eventId);
    pass(2 * HOUR);
    await sendClub(cy, { kind: "leave_club", clubId });
    expect([await seat(cy, started), await seat(cy, other)]).toEqual(["none", "going"]);
    await sendClub(cy, { kind: "join_club", clubId });
    expect(await seat(cy, started)).toBe("going");
  });

  it("counts only the seats that count now, and nobody who is kept out", async () => {
    const clubId = await club(), eventId = await plan(clubId, { seats: 3 }), numbers = async () => [(await page(null, eventId)).going, (await page(null, eventId)).waiting];
    for (const who of [bo, cy, di, eve]) await come(who, eventId);
    expect(await numbers()).toEqual([3, 1]);
    await send(ana, keepOut(eventId, eve));
    expect(await numbers()).toEqual([3, 0]);
    pass(UNTIL_START);
    await sendClub(ana, remove(clubId, cy));
    expect(await numbers()).toEqual([2, 0]);
    await send(ana, keepOut(eventId, di));
    expect([await numbers(), await guests(ana, eventId)]).toEqual([[1, 0], [member(bo)]]);
    // An answer from an old page changes nothing for somebody who is out of the club.
    for (const id of [eventId, uuid(999)]) expect(await come(cy, id, false)).toMatchObject({ seat: "none", outcome: "unchanged" });
    await sendClub(ana, admit(clubId, cy));
    await sendClub(cy, { kind: "join_club", clubId });
    expect([await numbers(), await seat(cy, eventId)]).toEqual([[2, 0], "going"]);
  });

  it("keeps a person out of one tasting without telling them, also when they leave the club and come back", async () => {
    const clubId = await club(), eventId = await plan(clubId);
    for (const who of [cy, di, eve]) await come(who, eventId);
    expect(await send(cy, keepOut(eventId, di))).toBe("EVENTS_NOT_ORGANISER");
    expect(await send(ana, keepOut(eventId, bo))).toBe("EVENTS_UNAVAILABLE");
    expect(await send(ana, keepOut(eventId, cy))).toMatchObject({ outcome: "done" });
    expect(await send(ana, keepOut(eventId, cy))).toMatchObject({ outcome: "unchanged" });
    expect([await guests(ana, eventId, "kept_out"), await guests(ana, eventId), told()]).toEqual([[member(cy)], [di, eve].map(member), [[member(eve), "event_seat"]]]);
    for (const kind of [null, "leave_club", "join_club"] as const) {
      if (kind) await sendClub(cy, { kind, clubId });
      expect(await send(ana, keepOut(eventId, cy))).toMatchObject({ outcome: "unchanged" });
      expect((await page(cy, eventId)).me).toMatchObject({ seat: "none", since: null, can: [] });
      expect(await come(cy, eventId)).toBe(kind === "leave_club" ? "EVENTS_NOT_MEMBER" : "EVENTS_UNAVAILABLE");
      expect(await come(cy, eventId, false)).toMatchObject({ outcome: "unchanged", seat: "none" });
    }
    expect(await send(ana, keepOut(eventId, cy, false))).toMatchObject({ outcome: "done" });
    expect(await send(ana, keepOut(eventId, cy, false))).toMatchObject({ outcome: "unchanged" });
    expect(await come(cy, eventId)).toMatchObject({ outcome: "done", seat: "waiting" });
  });

  it("gives a guest who is kept out after the start by mistake their seat back, whatever became of the tasting", async () => {
    const eventId = await plan(await club()), [first] = await pour(eventId, [red]);
    for (const who of [cy, di, eve]) await come(who, eventId);
    pass(UNTIL_START);
    for (const who of [cy, eve]) await send(ana, keepOut(eventId, who));
    expect(await page(cy, eventId)).toMatchObject({ address: null, me: { seat: "none", since: null, can: [] } });
    expect(await send(cy, note(eventId, first, "Plums."))).toBe("EVENTS_NOT_GUEST");
    pass(3 * HOUR);
    for (const who of [cy, eve]) expect(await send(ana, keepOut(eventId, who, false))).toMatchObject({ outcome: "done" });
    // Eve only waited.
    expect([await seat(cy, eventId), await seat(eve, eventId)]).toEqual(["going", "none"]);
    expect(await send(cy, note(eventId, first, "Plums."))).toMatchObject({ outcome: "done" });
  });

  it("doesn't keep out somebody who runs the club by now, and tells them nothing of it", async () => {
    const clubId = await club(), eventId = await plan(clubId);
    await send(bo, keepOut(eventId, cy));
    for (const by of [ana, cy]) await sendClub(by, role(clubId, cy, "organiser"));
    expect(await guests(cy, eventId, "kept_out")).toEqual([]);
    expect(await page(cy, eventId)).toMatchObject({ me: { seat: "none", can: ["come", "edit", "cancel", "wines"] } });
    expect(await send(bo, keepOut(eventId, cy))).toBe("EVENTS_UNAVAILABLE");
    expect(await come(cy, eventId)).toMatchObject({ outcome: "done", seat: "going" });
    await sendClub(cy, role(clubId, cy, "member"));
    expect([await seat(cy, eventId), await guests(ana, eventId, "kept_out")]).toEqual(["going", []]);
  });

  it("lets an organiser keep somebody out while a moderator hides it, but not back in, and neither once the club is closed", async () => {
    const clubId = await club(), eventId = await plan(clubId);
    clubs.hideEvent(eventId);
    expect(await send(cy, keepOut(eventId, di))).toBe("EVENTS_NOT_FOUND");
    expect(await send(ana, keepOut(eventId, di))).toMatchObject({ outcome: "done" });
    expect(await send(ana, keepOut(eventId, di, false))).toBe("EVENTS_NOT_FOUND");
    clubs.hideEvent(eventId, false);
    await sendClub(ana, { kind: "close_club", clubId });
    for (const command of [keepOut(eventId, cy), keepOut(eventId, di, false)]) expect(await send(ana, command)).toBe("EVENTS_UNAVAILABLE");
  });

  /** Closes the profile, joins Terroir and the club again, as another member. */
  async function again(clubId: string, who: string, n: number) {
    clubs.leaveTerroir(who);
    clubs.join({ accountId: who, memberId: uuid(n), handle: `again_${n}`, displayName: "Again" });
    await sendClub(who, { kind: "join_club", clubId });
  }

  it("ends a seat with the profile, and links nothing of it to a new one", async () => {
    const clubId = await club(), eventId = await plan(clubId);
    for (const who of [cy, di]) await come(who, eventId);
    pass(UNTIL_START);
    await send(ana, keepOut(eventId, cy));
    for (const [who, n] of [[cy, 900], [di, 901]] as const) {
      await again(clubId, who, n);
      expect((await page(who, eventId)).me).toMatchObject({ memberId: uuid(n), seat: "none", can: [] });
    }
    for (const list of ["going", "kept_out"] as const) expect(await guests(ana, eventId, list)).toEqual([]);
    // No seat comes back to another profile.
    await send(ana, { ...keepOut(eventId, cy, false), memberId: uuid(900) } as EventsCommand);
    expect(await seat(cy, eventId)).toBe("none");
  });

  it("keeps a person out who comes back under another profile, and tells nobody that it is the same one", async () => {
    const clubId = await club(), eventId = await plan(clubId), other = await plan(clubId), out = (id: string, yes: boolean): EventsCommand => ({ kind: "keep_out", eventId: id, memberId: uuid(900), out: yes });
    for (const id of [eventId, other]) await send(ana, keepOut(id, cy));
    await again(clubId, cy, 900);
    for (const id of [eventId, other]) expect([await come(cy, id), await guests(ana, id, "kept_out")]).toEqual(["EVENTS_UNAVAILABLE", []]);
    // An organiser who keeps out the new profile gets the same answer as for anybody, and so does one who lets it in.
    expect([await send(ana, out(eventId, true)), await guests(ana, eventId, "kept_out")]).toMatchObject([{ outcome: "done" }, [uuid(900)]]);
    expect(await send(ana, out(other, false))).toMatchObject({ outcome: "unchanged" });
    expect(await come(cy, other)).toMatchObject({ outcome: "done", seat: "going" });
  });

  it.each([["the same person", cy], ["somebody else", uuid(30)]])("answers the id of a closed profile the same when %s joins afterwards, and changes nothing", async (_, who) => {
    const clubId = await club(), eventId = await plan(clubId), other = await plan(clubId), now = (id: string, out: boolean): EventsCommand => ({ kind: "keep_out", eventId: id, memberId: uuid(900), out });
    for (const id of [eventId, other]) await send(ana, keepOut(id, cy));
    clubs.leaveTerroir(cy);
    clubs.join({ accountId: who, memberId: uuid(900), handle: "new_here", displayName: "New" });
    await sendClub(who, { kind: "join_club", clubId });
    const old = async (id: string) => [await send(ana, keepOut(id, cy)), await send(ana, keepOut(id, cy, false))];
    for (const command of [null, now(eventId, true), now(other, false)]) {
      if (command) await send(ana, command);
      for (const id of [eventId, other]) expect(await old(id)).toMatchObject(["EVENTS_UNAVAILABLE", { outcome: "unchanged" }]);
    }
    expect([await guests(ana, eventId, "kept_out"), await come(who, eventId)]).toEqual([[uuid(900)], "EVENTS_UNAVAILABLE"]);
    expect([await guests(ana, other, "kept_out"), await come(who, other)]).toMatchObject([[], { seat: "going" }]);
    expect(await send(cy, keepOut(eventId, cy))).toBe(who === cy ? "EVENTS_NOT_ORGANISER" : "PEOPLE_NOT_JOINED");
  });
});

describe("who reads what", () => {
  it("tells the address to organisers and to those who go, until the end", async () => {
    const eventId = await plan(await club());
    for (const who of [cy, di, eve]) await come(who, eventId);
    const readers = async () => (await Promise.all([ana, bo, cy, eve].map(async (who) => ((await page(who, eventId)).address === null ? [] : [who])))).flat();
    expect(await readers()).toEqual([ana, bo, cy]);
    pass(UNTIL_START);
    expect(await readers()).toEqual([ana, bo, cy]);
    pass(2 * HOUR);
    expect(await readers()).toEqual([ana, bo]);
    const other = await plan((await page(ana, eventId)).clubId, { startsLocal: "2026-12-30T19:00" });
    await come(cy, other);
    await send(ana, { kind: "cancel_event", eventId: other });
    for (const who of [ana, cy]) expect((await page(who, other)).address).toBeNull();
  });

  it("tells who goes to those who go, without people who blocked each other or whose account is turned off", async () => {
    const eventId = await plan(await club(), { seats: null });
    for (const who of [cy, di, eve]) await come(who, eventId);
    clubs.block(cy, di);
    profile(eve).disabled = true;
    expect([await guests(cy, eventId), await guests(di, eventId), await guests(ana, eventId)]).toEqual([[member(cy)], [member(di)], [cy, di].map(member)]);
    await come(bo, eventId);
    const canChange = async (who: string, list: "going" | "kept_out" = "going") => (await read(who, { view: "guests", eventId, list })).rows.map((one) => one.canChange);
    expect([await canChange(ana), await canChange(cy)]).toEqual([[true, true, false], [false, false]]);
    await send(ana, keepOut(eventId, di));
    expect([await canChange(ana), await canChange(ana, "kept_out")]).toEqual([[true, false], [true]]);
    for (const list of ["waiting", "kept_out"] as const) expect(await refusalOf(cy, { view: "guests", eventId, list })).toBe("EVENTS_NOT_ORGANISER");
    expect(await refusalOf(cy, { view: "guests", eventId, list: "going", after: "x" })).toBe("EVENTS_REQUEST_INVALID");
    await come(cy, eventId, false);
    expect(await refusalOf(cy, { view: "guests", eventId, list: "going" })).toBe("EVENTS_NOT_GUEST");
    expect(await refusalOf(null, { view: "guests", eventId, list: "going" })).toBe("SETUP_AUTH_REQUIRED");
  });

  it("answers an account that hasn't joined or is turned off as a visitor, or not at all", async () => {
    const clubId = await club(), eventId = await plan(clubId), inside = await plan(clubId, { audience: "club" });
    await send(ana, { kind: "save_wines", eventId, expectedVersion: 1, wines: [{ wine: red }] });
    for (const [change, refusal] of [[{ disabled: true }, "SETUP_ACTOR_DISABLED"], [{ closed: true }, "PEOPLE_NOT_JOINED"]] as const) {
      Object.assign(profile(cy), { disabled: false }, change);
      const open = [{ view: "event", eventId }, { view: "club_events", clubId, when: "coming" }, { view: "wine_events", wine: red.wineId }] as const;
      for (const query of open) expect(await read(cy, query)).toEqual(await read(null, query));
      expect(await refusalOf(cy, { view: "event", eventId: inside })).toBe("EVENTS_NOT_FOUND");
      for (const query of [{ view: "my_events", when: "coming" }, { view: "my_notes" }] as const) expect(await refusalOf(cy, query)).toBe(refusal);
    }
  });

  it("lists what comes soonest first and what is over latest first, and each person's own", async () => {
    const clubId = await club(), [late, soon] = [await plan(clubId, { startsLocal: "2027-01-03T19:00" }), await plan(clubId)];
    await come(cy, late);
    const list = async (when: "coming" | "past") => (await read(null, { view: "club_events", clubId, when })).rows.map(({ eventId }) => eventId);
    const mine = async (who: string, when: "coming" | "past") => (await read(who, { view: "my_events", when })).rows.map(({ event, seat: now }) => [event.eventId, now]);
    expect([await list("coming"), await list("past")]).toEqual([[soon, late], []]);
    expect([await mine(cy, "coming"), await mine(di, "coming")]).toEqual([[[late, "going"]], []]);
    pass(UNTIL_START);
    expect(await list("coming")).toEqual([soon, late]);
    pass(2 * HOUR);
    expect([await list("coming"), await list("past")]).toEqual([[late], [soon]]);
    pass(8 * DAY);
    expect([await list("past"), await mine(cy, "past")]).toEqual([[late, soon], [[late, "going"]]]);
  });

  it("lists the tastings of one club, and among a person's own those with a note of theirs", async () => {
    const clubId = await club(), eventId = await plan(clubId), [first] = await pour(eventId, [red]);
    await plan(await club());
    expect((await read(cy, { view: "club_events", clubId, when: "coming" })).rows).toMatchObject([{ eventId }]);
    pass(UNTIL_START);
    expect((await read(ana, { view: "my_events", when: "coming" })).rows).toEqual([]);
    await send(ana, note(eventId, first, "Plums."));
    expect((await read(ana, { view: "my_events", when: "coming" })).rows).toMatchObject([{ event: { eventId }, seat: "none" }]);
  });

  it("leaves out of every list what the reader can't open", async () => {
    const open = await club(), secret = await club(), hidden = await club(), ids: string[] = [];
    for (const [clubId, change] of [[open, {}], [open, { audience: "club" }], [open, {}], [secret, {}], [hidden, {}]] as const) {
      const eventId = await plan(clubId, change);
      ids.push(eventId);
      await pour(eventId, [red]);
      await come(cy, eventId);
    }
    await sendClub(ana, { kind: "save_club", clubId: secret, expectedVersion: 1, ...words("private") });
    clubs.hideEvent(ids[2]);
    clubs.hide(hidden);
    enter(uuid(30), 30);
    const poured = async (who: string | null) => (await read(who, { view: "wine_events", wine: red.wineId })).rows.map(({ event }) => event.eventId).sort();
    expect([await poured(null), await poured(uuid(30)), await poured(cy)]).toEqual([[ids[0]], [ids[0]], [ids[0], ids[1], ids[3]].sort()]);
    const mine = (await read(cy, { view: "my_events", when: "coming" })).rows.map(({ event }) => event.eventId).sort();
    expect(mine).toEqual([ids[0], ids[1], ids[3]].sort());
    for (const eventId of ids.slice(1)) expect(await send(uuid(30), note(eventId, uuid(999), "Plums."))).toBe("EVENTS_NOT_FOUND");
  });

  it("reads each list in pages, in its own order, and no row twice", async () => {
    const clubId = await club(), eventId = await plan(clubId, { seats: null }), many = 51;
    for (let n = 1; n < many; n += 1) await plan(clubId, { startsLocal: `2026-12-28T${String(n % 24).padStart(2, "0")}:${String(n).padStart(2, "0")}` });
    const all = [...(await read(cy, { view: "club_events", clubId, when: "coming" })).rows, ...(await read(cy, { view: "club_events", clubId, when: "coming", after: (await read(cy, { view: "club_events", clubId, when: "coming" })).next! })).rows].map((row) => row.eventId);
    expect(new Set(all).size).toBe(many);
    pass(HOUR + 1);
    // The wine of each, and a yes to each: one a second.
    for (const [n, id] of all.entries()) {
      if (n === 25) pass(HOUR + 1);
      pass(1000);
      await pour(id, [red]);
      await come(cy, id);
    }
    pass(4 * DAY);
    for (const [n, id] of all.entries()) {
      if (n % 25 === 0) pass(HOUR + 1);
      const [{ pourId }] = (await page(cy, id)).wines;
      pass(1000);
      await send(cy, note(id, pourId, `Note ${n}`));
    }
    const pages = async <Q extends EventsQuery>(query: Q, key: (row: never) => string) => {
      const first = await read(cy, query) as { rows: never[]; next: string | null }, second = await read(cy, { ...query, after: first.next! }) as typeof first;
      expect([first.rows.length, second.rows.length, second.next]).toEqual([50, 1, null]);
      return [...first.rows, ...second.rows].map(key);
    };
    expect(await pages({ view: "club_events", clubId, when: "past" }, ({ eventId: id }) => id)).toEqual([...all].reverse());
    expect(await pages({ view: "my_events", when: "past" }, ({ event }: { event: { eventId: string } }) => event.eventId)).toEqual([...all].reverse());
    // What was shown last, and what was written last, comes first.
    expect(await pages({ view: "wine_events", wine: red.wineId }, ({ event }: { event: { eventId: string } }) => event.eventId)).toEqual([...all].reverse());
    expect(await pages({ view: "my_notes" }, ({ words: said }) => said)).toEqual(all.map((_, n) => `Note ${n}`).reverse());
    expect(eventId).toBe(all[0]);
  });

  it("reads the people of a tasting and the notes on a wine in pages, the oldest first", async () => {
    const clubId = await club(), eventId = await plan(clubId, { seats: null }), [first] = await pour(eventId, [red]), people = Array.from({ length: 51 }, (_, n) => uuid(200 + n));
    for (const [n, who] of people.entries()) {
      clubs.join({ accountId: who, memberId: uuid(400 + n), handle: `guest_${n}`, displayName: `Guest ${n}` });
      await sendClub(who, { kind: "join_club", clubId });
      await come(who, eventId);
    }
    pass(UNTIL_START);
    for (const who of people) await send(who, note(eventId, first, who));
    for (const [query, expected] of [
      [{ view: "guests", eventId, list: "going" }, people.map((_, n) => uuid(400 + n))], [{ view: "notes", eventId, pourId: first }, people],
    ] as const) {
      const one = await read(ana, query), two = await read(ana, { ...query, after: one.next! });
      const rows = [...one.rows, ...two.rows].map((row) => ("words" in row ? row.words : "memberId" in row.person ? row.person.memberId : null));
      expect([rows, two.next]).toEqual([expected, null]);
    }
  });

  it("asks for the age answer first, but never for one's own notes", async () => {
    const eventId = await plan(await club());
    profile(cy).ageConfirmed = false;
    expect(await refusalOf(cy, { view: "event", eventId })).toBe("PEOPLE_AGE_NEEDED");
    expect((await read(cy, { view: "my_notes" })).rows).toEqual([]);
  });

  it("lets somebody who was put out report for 30 days what their place opened", async () => {
    const clubId = await club(), eventId = await plan(clubId, { audience: "club" });
    enter(uuid(30), 30);
    expect([cy, uuid(30)].map((who) => clubs.mayReportEvent(who, eventId))).toEqual([true, false]);
    await sendClub(ana, remove(clubId, cy));
    // An invite that is taken back opened less than the place before, and doesn't cut it short.
    await sendClub(ana, admit(clubId, cy));
    await sendClub(ana, remove(clubId, cy, "invited"));
    await sendClub(ana, admit(clubId, uuid(30)));
    await sendClub(ana, remove(clubId, uuid(30), "invited"));
    expect([cy, uuid(30)].map((who) => [clubs.seesEvent(who, eventId), clubs.mayReportEvent(who, eventId)])).toEqual([[false, true], [false, false]]);
    // Whoever left by themselves can't, and whoever is still in it can when the club is closed.
    await sendClub(di, { kind: "leave_club", clubId });
    await sendClub(ana, { kind: "close_club", clubId });
    expect([di, eve].map((who) => clubs.mayReportEvent(who, eventId))).toEqual([false, true]);
    pass(CLUB_REPORT_DAYS * DAY + 1000);
    expect(clubs.mayReportEvent(cy, eventId)).toBe(false);
  });

  it("takes no report about a tasting or a note that a moderator hid, alone or with its club", async () => {
    const clubId = await club(), eventId = await plan(clubId), [first] = await pour(eventId, [red]);
    for (const who of [cy, di]) await come(who, eventId);
    pass(UNTIL_START);
    const written = await send(ana, note(eventId, first, "Abuse."));
    if (typeof written === "string" || written.kind !== "save_note") throw new Error(String(written));
    await sendClub(ana, remove(clubId, cy));
    const may = () => [cy, di].flatMap((who) => [clubs.mayReportEvent(who, eventId), clubs.mayReportNote(who, written.noteId)]);
    for (const hide of [(yes: boolean) => clubs.hideEvent(eventId, yes), (yes: boolean) => clubs.hide(clubId, yes)]) {
      expect(may()).toEqual([true, true, true, true]);
      hide(true);
      expect(may()).toEqual([false, false, false, false]);
      hide(false);
    }
  });
});
