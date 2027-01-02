import { describe, expect, it } from "vitest";

import type { PickedWine } from "@/domains/pilot/wines/port";

import {
  ana, bo, club, clubs, come, cy, DAY, details, di, enter, eve, HOUR, keepOut, member, note, notesOn, page, pass, plan, pour, profile, read, red,
  refusalOf, remove, role, rose, save, seat, send, sendClub, told, UNTIL_START, uuid, white,
} from "./fake-events-helpers";
import { CLUB_REPORT_DAYS, EVENTS_HOURLY_ALLOWANCES, type EventsCommand } from "./port";

describe("wines", () => {
  it("shows a wine at once, or covers it until an organiser shows it", async () => {
    const eventId = await plan(await club(), { blind: true }), [first, second] = await pour(eventId, [red, white]);
    expect((await page(ana, eventId)).wines).toMatchObject([{ pourId: first, shownAt: null, wine: red }, { pourId: second, shownAt: null, wine: white }]);
    for (const who of [null, cy]) expect((await page(who, eventId)).wines).toEqual([first, second].map((pourId) => ({ pourId, shownAt: null, wine: null })));
    for (const who of [null, ana]) expect((await read(who, { view: "wine_events", wine: red.wineId })).rows).toEqual([]);
    expect(await send(cy, { kind: "show_wines", eventId, pourIds: [first] })).toBe("EVENTS_NOT_ORGANISER");
    expect(await send(ana, { kind: "show_wines", eventId, pourIds: [uuid(999)] })).toBe("EVENTS_STALE");
    expect(await send(ana, { kind: "show_wines", eventId, pourIds: [first] })).toMatchObject({ outcome: "done", eventVersion: 3 });
    expect(await send(ana, { kind: "show_wines", eventId, pourIds: [first] })).toMatchObject({ outcome: "unchanged", eventVersion: 3 });
    expect((await page(null, eventId)).wines).toMatchObject([{ wine: red }, { wine: null }]);
    const about = async (wine: PickedWine) => (await read(null, { view: "wine_events", wine: wine.wineId })).rows;
    const [shown] = await about(red);
    expect(shown).toMatchObject({ event: { eventId }, pourId: first, wine: red });
    expect(await send(ana, { kind: "show_wines", eventId, pourIds: [first, second] })).toMatchObject({ outcome: "done" });
    expect([await about(red), await about(white)]).toMatchObject([[{ pourId: first, shownAt: shown.shownAt }], [{ pourId: second }]]);
    await send(ana, { kind: "cancel_event", eventId });
    expect(await about(red)).toEqual([]);
  });

  it("finds the tastings of one vintage or of all of them, and none for a page that a moderator hid", async () => {
    const vintage = { ...red, editionId: uuid(60) };
    clubs.addWine({ ...vintage, producer: "Quinta de Exemplo", name: "Wine 0", vintage: 2019, style: "red" });
    const [first, second] = await pour(await plan(await club()), [red, vintage]);
    const poured = async (edition?: string) => (await read(null, { view: "wine_events", wine: red.wineId, edition })).rows.map(({ pourId, wine }) => [pourId, wine.vintage]).sort();
    expect([await poured(), await poured(uuid(60)), await poured(uuid(61))]).toEqual([[[first, null], [second, 2019]].sort(), [[second, 2019]], []]);
    clubs.wines.clear();
    expect(await poured()).toEqual([]);
  });

  it("shows what is still covered when a tasting that has started is cancelled or its club closes, because nobody could do it any more", async () => {
    const clubId = await club(), ids = [await plan(clubId, { blind: true }), await plan(clubId, { blind: true }), await plan(clubId, { blind: true, minutes: 60 }), await plan(clubId, { blind: true, startsLocal: "2026-12-29T19:00" })];
    const pours = [];
    for (const eventId of ids) pours.push(...await pour(eventId, [red]));
    for (const eventId of ids.slice(0, 2)) await come(cy, eventId);
    pass(UNTIL_START);
    await send(ana, note(ids[0], pours[0], "It is the red."));
    await send(ana, { kind: "show_wines", eventId: ids[1], pourIds: [pours[1]] });
    const [{ shownAt }] = (await page(cy, ids[1])).wines;
    pass(1.5 * HOUR);
    expect(await notesOn(cy, ids[0], pours[0])).toEqual([]);
    await send(ana, { kind: "cancel_event", eventId: ids[0] });
    // Those who took part go on reading, and nobody writes.
    expect(await notesOn(cy, ids[0], pours[0])).toEqual(["It is the red."]);
    expect(await send(ana, note(ids[0], pours[0], "It is the red."))).toMatchObject({ outcome: "unchanged" });
    expect(await send(cy, note(ids[0], pours[0], "Plums."))).toBe("EVENTS_UNAVAILABLE");
    await sendClub(ana, { kind: "close_club", clubId });
    // The last one hadn't started.
    expect(await Promise.all(ids.map(async (eventId) => (await page(cy, eventId)).wines[0].wine !== null))).toEqual([true, true, true, false]);
    // What was shown before keeps its time.
    expect((await page(cy, ids[1])).wines[0].shownAt).toBe(shownAt);
  });

  it.each([["before the start", 30, false], ["before the end", 32, true], ["after the end", 34, true]])("shows them in one that was cancelled before the start too when the club closes %s", async (_, hours, shown) => {
    const clubId = await club(), eventId = await plan(clubId, { blind: true });
    await pour(eventId, [red]);
    await send(ana, { kind: "cancel_event", eventId });
    pass(hours * HOUR);
    await sendClub(ana, { kind: "close_club", clubId });
    expect((await page(cy, eventId)).wines[0].wine !== null).toBe(shown);
  });

  it("keeps the wines that stay, in the new order, and gives another wine its own pour and time", async () => {
    const eventId = await plan(await club()), [first, second] = await pour(eventId, [red, white]), before = (await page(ana, eventId)).wines;
    expect(before.every(({ shownAt }) => shownAt !== null)).toBe(true);
    const list = (wines: ({ pourId: string } | { wine: PickedWine })[], expectedVersion: number) => send(ana, { kind: "save_wines", eventId, expectedVersion, wines });
    expect(await list([{ pourId: first }, { pourId: second }], 2)).toMatchObject({ outcome: "unchanged" });
    expect(await list([{ pourId: second }, { wine: rose }], 2)).toMatchObject({ outcome: "done", eventVersion: 3 });
    const { wines } = await page(null, eventId);
    expect(wines).toMatchObject([before[1], { wine: rose }]);
    expect(wines[1].pourId).not.toBe(first);
    // A page from before still knows the first pour.
    expect(await send(ana, { kind: "show_wines", eventId, pourIds: [first] })).toBe("EVENTS_STALE");
    expect(wines[1].shownAt! > before[0].shownAt!).toBe(true);
    expect(await list([], 2)).toBe("EVENTS_STALE");
    expect(await list([{ pourId: uuid(999) }], 3)).toBe("EVENTS_REQUEST_INVALID");
    expect(await list([{ pourId: wines[1].pourId }, { pourId: second }], 3)).toMatchObject({ outcome: "done", eventVersion: 4 });
    expect(await list([{ pourId: second }, { pourId: wines[1].pourId }], 4)).toMatchObject({ outcome: "done", eventVersion: 5 });
    for (const wine of [{ wineId: uuid(999), editionId: null }, { ...red, editionId: uuid(60) }]) expect(await list([{ wine }], 5)).toBe("EVENTS_WINE_NOT_FOUND");
    // From now on wines are covered. That covers nothing that is on the list.
    await send(ana, save(eventId, 5, { blind: true }));
    expect(await list([{ pourId: second }, { wine: red }], 6)).toMatchObject({ outcome: "done" });
    expect((await page(null, eventId)).wines).toMatchObject([{ wine: white }, { shownAt: null, wine: null }]);
  });

  it("shows nothing of a page that a moderator hid, and lets the list be saved around it", async () => {
    const eventId = await plan(await club()), [first] = await pour(eventId, [red]);
    clubs.wines.clear();
    clubs.addWine({ ...white, producer: "Quinta de Exemplo", name: "Wine 1", vintage: null, style: null });
    expect((await page(ana, eventId)).wines).toMatchObject([{ pourId: first, wine: null }]);
    expect(await send(ana, { kind: "save_wines", eventId, expectedVersion: 2, wines: [{ pourId: first }, { wine: white }] })).toMatchObject({ outcome: "done" });
  });

  it("changes nothing in a cancelled tasting or a closed club", async () => {
    const clubId = await club(), eventId = await plan(clubId, { blind: true }), [first] = await pour(eventId, [red]);
    pass(UNTIL_START + 2 * HOUR);
    await sendClub(ana, { kind: "close_club", clubId });
    expect((await page(ana, eventId)).state).toBe("planned");
    expect(await send(ana, { kind: "save_wines", eventId, expectedVersion: 2, wines: [] })).toBe("EVENTS_UNAVAILABLE");
    expect(await send(ana, { kind: "save_wines", eventId, expectedVersion: 2, wines: [{ pourId: first }] })).toMatchObject({ outcome: "unchanged" });
    const other = await plan(await club(), { blind: true, startsLocal: "2026-12-30T19:00" }), pours = await pour(other, [red]);
    await send(ana, { kind: "cancel_event", eventId: other });
    expect(await send(ana, { kind: "show_wines", eventId: other, pourIds: pours })).toBe("EVENTS_UNAVAILABLE");
    expect(await send(ana, { kind: "save_wines", eventId: other, expectedVersion: 3, wines: [] })).toBe("EVENTS_UNAVAILABLE");
  });
});

describe("notes", () => {
  async function tasting(blind = false, startsLocal: string = details.startsLocal) {
    const clubId = await club(), eventId = await plan(clubId, { blind, seats: 3, startsLocal }), [first, second] = await pour(eventId, [red, white]);
    for (const who of [cy, di, eve, bo]) await come(who, eventId);
    pass(UNTIL_START);
    return { clubId, eventId, first, second };
  }

  it("are for those who take part, once it has started", async () => {
    const clubId = await club(), eventId = await plan(clubId), [first] = await pour(eventId, [red]);
    await come(cy, eventId);
    expect(await send(cy, note(eventId, first, "Plums."))).toBe("EVENTS_UNAVAILABLE");
    pass(UNTIL_START);
    expect(await send(cy, note(eventId, first, "Plums.", 7))).toMatchObject({ outcome: "done" });
    expect(await send(ana, note(eventId, first, null, 8))).toMatchObject({ outcome: "done" });
    expect(await send(di, note(eventId, first, "Plums."))).toBe("EVENTS_NOT_GUEST");
    expect(await send(cy, note(eventId, uuid(999), "Plums."))).toBe("EVENTS_WINE_NOT_FOUND");
    expect((await read(cy, { view: "notes", eventId, pourId: first })).rows).toMatchObject([
      { words: "Plums.", halfStars: 7, mine: true, person: { memberId: member(cy) } }, { words: null, halfStars: 8, mine: false, person: { memberId: member(ana) } },
    ]);
    expect(await notesOn(di, eventId, first)).toEqual([]);
    pass(3 * DAY);
    for (const [said, stars] of [["Plums and smoke.", 7], ["Plums and smoke.", 9]] as const) expect(await send(cy, note(eventId, first, said, stars))).toMatchObject({ outcome: "done" });
    // It stays where it was on the list.
    expect(await notesOn(cy, eventId, first)).toEqual(["Plums and smoke.", null]);
  });

  it("hold one for each person and wine, and are deleted by the writer alone", async () => {
    const { eventId, first, second } = await tasting(), written = await send(cy, note(eventId, first, "Plums."));
    if (typeof written === "string" || written.kind !== "save_note") throw new Error(String(written));
    await send(cy, note(eventId, second, "Salt."));
    expect(await send(cy, note(eventId, first, "Plums."))).toMatchObject({ outcome: "unchanged", noteId: written.noteId });
    expect(await send(cy, note(eventId, first, "Cherries."))).toMatchObject({ outcome: "done", noteId: written.noteId });
    expect(await notesOn(cy, eventId, first)).toEqual(["Cherries."]);
    expect(await send(ana, { kind: "delete_note", noteId: written.noteId })).toMatchObject({ outcome: "unchanged" });
    expect(await send(cy, { kind: "delete_note", noteId: written.noteId })).toMatchObject({ outcome: "done" });
    expect([await notesOn(cy, eventId, first), await notesOn(cy, eventId, second)]).toEqual([[], ["Salt."]]);
  });

  it("stay with the writer while the wine is covered, for organisers too", async () => {
    const { eventId, first } = await tasting(true);
    for (const [who, said] of [[cy, "Plums."], [ana, "It is the red."]] as const) await send(who, note(eventId, first, said));
    expect([await notesOn(cy, eventId, first), await notesOn(di, eventId, first), await notesOn(ana, eventId, first)]).toEqual([["Plums."], [], ["It is the red."]]);
    expect((await read(cy, { view: "my_notes" })).rows).toMatchObject([{ words: "Plums.", wine: null }]);
    await send(ana, { kind: "show_wines", eventId, pourIds: [first] });
    for (const who of [cy, di, ana]) expect(await notesOn(who, eventId, first)).toEqual(["Plums.", "It is the red."]);
    expect((await read(cy, { view: "my_notes" })).rows).toMatchObject([{ words: "Plums.", wine: red }]);
  });

  it("leave out a blocked person, withdrawn consent and what a moderator hid, but never one's own", async () => {
    const { eventId, first } = await tasting(), ids: string[] = [];
    for (const who of [cy, di, eve]) {
      const written = await send(who, note(eventId, first, who));
      if (typeof written !== "string" && written.kind === "save_note") ids.push(written.noteId);
    }
    clubs.block(cy, di);
    clubs.hideNote(ids[2]);
    expect([await notesOn(cy, eventId, first), await notesOn(di, eventId, first), await notesOn(eve, eventId, first)]).toEqual([[cy], [di], [cy, di, eve]]);
    profile(cy).consent = "withdrawn";
    expect(await notesOn(ana, eventId, first)).toEqual([di]);
    profile(cy).consent = "given";
    // Hiding holds when the words change.
    await send(eve, note(eventId, first, "New words"));
    expect(await notesOn(ana, eventId, first)).toEqual([cy, di]);
  });

  it("leave out whom the reader muted, for that reader alone, and the list of guests doesn't", async () => {
    const { eventId, first } = await tasting();
    await send(cy, note(eventId, first, cy));
    const theirs = await send(di, note(eventId, first, di));
    if (typeof theirs === "string" || theirs.kind !== "save_note") throw new Error(String(theirs));
    const going = async () => (await read(cy, { view: "guests", eventId, list: "going" })).rows.length, before = await going();
    clubs.mutes.add(`${cy} ${di}`);
    expect([await notesOn(cy, eventId, first), await notesOn(di, eventId, first), await notesOn(ana, eventId, first)]).toEqual([[cy], [cy, di], [cy, di]]);
    expect([await going(), clubs.mayReportNote(cy, theirs.noteId)]).toEqual([before, true]);
  });

  it("stay under no name whatever the reader mutes, so that a mute can't tell whose they were", async () => {
    const { eventId, first } = await tasting();
    await send(di, note(eventId, first, "Plums."));
    const found = async () => (await read(cy, { view: "notes", eventId, pourId: first })).rows.map(({ person }) => person.state);
    clubs.mutes.add(`${cy} ${di}`);
    expect(await found()).toEqual([]);
    profile(di).disabled = true;
    expect(await found()).toEqual(["former"]);
    clubs.mutes.clear();
    expect(await found()).toEqual(["former"]);
    profile(di).disabled = false;
    expect(await found()).toEqual(["member"]);
    clubs.leaveTerroir(di);
    clubs.join({ accountId: di, memberId: uuid(900), handle: "di_again", displayName: "Di" });
    expect(await found()).toEqual(["former"]);
    clubs.mutes.add(`${cy} ${di}`);
    expect(await found()).toEqual(["former"]);
  });

  it("can be reported by whoever read them, for 30 days after an organiser kept that person out or ended their place", async () => {
    const { clubId, eventId, first } = await tasting(), about = await send(ana, note(eventId, first, "Abuse."));
    if (typeof about === "string" || about.kind !== "save_note") throw new Error(String(about));
    const may = (who: string) => clubs.mayReportNote(who, about.noteId);
    enter(uuid(30), 30);
    await sendClub(uuid(30), { kind: "join_club", clubId });
    expect([ana, bo, cy, di, uuid(30)].map(may)).toEqual([true, true, true, true, false]);
    await send(ana, keepOut(eventId, cy));
    await sendClub(ana, remove(clubId, di));
    await sendClub(eve, { kind: "leave_club", clubId });
    await sendClub(ana, remove(clubId, uuid(30)));
    expect([cy, di, eve, uuid(30)].map(may)).toEqual([true, true, false, false]);
    pass(CLUB_REPORT_DAYS * DAY - 1000);
    expect([cy, di].map(may)).toEqual([true, true]);
    pass(2000);
    expect([cy, di].map(may)).toEqual([false, false]);
    expect(clubs.mayReportNote(cy, uuid(999))).toBe(false);
    // A covered wine's note was never read by anybody else.
    const covered = await tasting(true, "2027-01-27T19:00"), secret = await send(ana, note(covered.eventId, covered.second, "Abuse."));
    if (typeof secret === "string" || secret.kind !== "save_note") throw new Error(String(secret));
    expect([ana, cy].map((who) => clubs.mayReportNote(who, secret.noteId))).toEqual([true, false]);
  });

  it("can be reported for 30 days from the moment somebody could last read them, and never by who took no part", async () => {
    const { clubId, eventId, first } = await tasting(), about = await send(ana, note(eventId, first, "Abuse."));
    if (typeof about === "string" || about.kind !== "save_note") throw new Error(String(about));
    const later = await plan(clubId, { startsLocal: "2026-12-29T19:00", seats: null }), [wine] = await pour(later, [red]);
    for (const who of [bo, cy, di, eve]) await come(who, later);
    await sendClub(ana, remove(clubId, bo, "organiser"));
    await sendClub(ana, remove(clubId, eve));
    for (const id of [eventId, later]) await send(ana, keepOut(id, cy));
    pass(2 * DAY);
    const other = await send(ana, note(later, wine, "Abuse."));
    if (typeof other === "string" || other.kind !== "save_note") throw new Error(String(other));
    // Bo and Eve were put out before that one began, and Cy was kept out of it.
    expect([bo, cy, di, eve].map((who) => clubs.mayReportNote(who, other.noteId))).toEqual([false, false, true, false]);
    expect([bo, cy, di].map((who) => clubs.mayReportNote(who, about.noteId))).toEqual([true, true, true]);
    // Di says no from an old page after being put out. That changes nothing.
    await sendClub(ana, remove(clubId, di));
    await come(di, eventId, false);
    pass(27 * DAY);
    // Cy, who has read nothing since the start, is put out of the club as well.
    await sendClub(ana, remove(clubId, cy));
    expect([cy, di].map((who) => clubs.mayReportNote(who, about.noteId))).toEqual([true, true]);
    pass(2 * DAY);
    expect([cy, di].map((who) => clubs.mayReportNote(who, about.noteId))).toEqual([false, true]);
    pass(2 * DAY);
    expect([cy, di].map((who) => clubs.mayReportNote(who, about.noteId))).toEqual([false, false]);
  });

  it("can be reported as before by somebody who is let in again after their place in the club ended", async () => {
    const { clubId, eventId, first } = await tasting(), about = await send(ana, note(eventId, first, "Abuse."));
    if (typeof about === "string" || about.kind !== "save_note") throw new Error(String(about));
    await send(ana, keepOut(eventId, cy));
    await sendClub(ana, remove(clubId, cy));
    expect(await send(ana, keepOut(eventId, cy, false))).toMatchObject({ outcome: "done" });
    expect([await notesOn(cy, eventId, first), clubs.mayReportNote(cy, about.noteId)]).toEqual([[], true]);
    // An organiser without a seat who loses the role can still report the tasting.
    expect(clubs.mayReportNote(bo, about.noteId)).toBe(true);
    await sendClub(ana, role(clubId, bo, "member"));
    expect([clubs.mayReportNote(bo, about.noteId), clubs.mayReportEvent(bo, eventId)]).toEqual([false, true]);
  });

  it("can't be reported any more by somebody who closed their profile, or who left by themselves after a slip was put right", async () => {
    const { clubId, eventId, first } = await tasting(), about = await send(ana, note(eventId, first, "Abuse."));
    if (typeof about === "string" || about.kind !== "save_note") throw new Error(String(about));
    await send(ana, keepOut(eventId, cy));
    for (const out of [true, false]) await send(ana, keepOut(eventId, di, out));
    expect([cy, di].map((who) => clubs.mayReportNote(who, about.noteId))).toEqual([true, true]);
    clubs.leaveTerroir(cy);
    clubs.join({ accountId: cy, memberId: uuid(900), handle: "cy_again", displayName: "Cy" });
    await sendClub(di, { kind: "leave_club", clubId });
    expect([cy, di].map((who) => clubs.mayReportNote(who, about.noteId))).toEqual([false, false]);
  });

  it("stay when the writer is put out, turned off or gone, and stay the writer's own", async () => {
    const { clubId, eventId, first } = await tasting();
    for (const who of [cy, di, eve]) await send(who, note(eventId, first, who));
    await sendClub(ana, remove(clubId, cy));
    expect(await notesOn(ana, eventId, first)).toEqual([cy, di, eve]);
    expect([await notesOn(cy, eventId, first), await send(cy, note(eventId, first, "More."))]).toEqual([[cy], "EVENTS_NOT_GUEST"]);
    profile(eve).disabled = true;
    clubs.leaveTerroir(di);
    clubs.join({ accountId: di, memberId: uuid(900), handle: "di_again", displayName: "Di" });
    const people = (await read(ana, { view: "notes", eventId, pourId: first })).rows.map(({ person }) => person.state);
    expect(people).toEqual(["member", "former", "former"]);
    const [own] = (await read(di, { view: "my_notes" })).rows;
    expect(own).toMatchObject({ words: di, title: details.title });
    // The new profile writes its own one beside it.
    await sendClub(di, { kind: "join_club", clubId });
    await sendClub(ana, role(clubId, di, "organiser", 900));
    await sendClub(di, role(clubId, di, "organiser", 900));
    expect(await send(di, note(eventId, first, "Another."))).toMatchObject({ outcome: "done" });
    expect(await notesOn(ana, eventId, first)).toEqual([cy, di, eve, "Another."]);
    expect(await send(di, { kind: "delete_note", noteId: own.noteId })).toMatchObject({ outcome: "done" });
    // A title that a moderator hid shows nowhere.
    for (const hide of [(yes: boolean) => clubs.hideEvent(eventId, yes), (yes: boolean) => clubs.hide(clubId, yes)]) {
      hide(true);
      expect((await read(cy, { view: "my_notes" })).rows).toMatchObject([{ title: null, words: cy, wine: red }]);
      hide(false);
    }
    expect((await read(cy, { view: "my_notes" })).rows).toMatchObject([{ title: details.title }]);
  });

  it("keep their wine on the list", async () => {
    const { eventId, first, second } = await tasting();
    await send(cy, note(eventId, first, "Plums."));
    const list = (wines: ({ pourId: string } | { wine: PickedWine })[], expectedVersion = 2) => send(ana, { kind: "save_wines", eventId, expectedVersion, wines });
    expect(await list([{ pourId: second }])).toBe("EVENTS_WINE_HAS_NOTES");
    expect(await list([{ wine: red }, { pourId: second }])).toBe("EVENTS_WINE_HAS_NOTES");
    expect(await list([{ pourId: first }])).toMatchObject({ outcome: "done" });
  });
});

describe("the end of a tasting", () => {
  it("is cancelled for good, told once, and stays readable", async () => {
    const eventId = await plan(await club());
    for (const who of [cy, di, eve]) await come(who, eventId);
    await send(ana, keepOut(eventId, di));
    await come(ana, eventId);
    clubs.eventNotices = [];
    expect(await send(cy, { kind: "cancel_event", eventId })).toBe("EVENTS_NOT_ORGANISER");
    expect(await send(bo, { kind: "cancel_event", eventId })).toMatchObject({ outcome: "done", eventVersion: 2 });
    expect(await send(bo, { kind: "cancel_event", eventId })).toMatchObject({ outcome: "unchanged", eventVersion: 2 });
    expect(told()).toEqual([ana, cy, eve].map((who) => [member(who), "event_cancelled"]));
    expect(await page(cy, eventId)).toMatchObject({ state: "cancelled", me: { seat: "going", can: ["stay_away"] } });
    expect(await come(bo, eventId)).toBe("EVENTS_UNAVAILABLE");
    expect(await send(ana, save(eventId, 2, { title: "Again" }))).toBe("EVENTS_UNAVAILABLE");
    pass(UNTIL_START + 2 * HOUR);
    const over = await plan((await page(ana, eventId)).clubId, { startsLocal: "2026-12-28T19:00" });
    pass(2 * DAY);
    expect(await send(ana, { kind: "cancel_event", eventId: over })).toBe("EVENTS_UNAVAILABLE");
  });

  it("comes with the end of the club, for every tasting that isn't over", async () => {
    const clubId = await club(), past = await plan(clubId, { startsLocal: "2026-12-26T13:00" }), now = await plan(clubId, { startsLocal: "2026-12-26T15:00" });
    const [coming, off, other] = [await plan(clubId), await plan(clubId), await plan(await club())];
    for (const eventId of [now, coming, off, other]) await come(cy, eventId);
    pass(4 * HOUR);
    await send(ana, { kind: "cancel_event", eventId: off });
    clubs.eventNotices = [];
    await sendClub(ana, { kind: "close_club", clubId });
    const states = await Promise.all([past, now, coming, off, other].map(async (eventId) => (await page(cy, eventId)).state));
    expect(states).toEqual(["planned", "cancelled", "cancelled", "cancelled", "planned"]);
    // Nobody hears twice about the one that was cancelled before.
    expect(clubs.eventNotices).toEqual([now, coming].map((eventId) => ({ to: member(cy), kind: "event_cancelled", eventId })));
    expect(await refusalOf(null, { view: "event", eventId: past })).toBe("EVENTS_NOT_FOUND");
  });
});

describe("who may act", () => {
  it("stops each person who may not act now, and lets everybody say no", async () => {
    const eventId = await plan(await club());
    await pour(eventId, [red]);
    await come(cy, eventId);
    for (const [change, refusal] of [
      [{ ageConfirmed: false }, "PEOPLE_AGE_NEEDED"], [{ consent: "outdated" as const }, "PEOPLE_CONSENT_NEEDED"], [{ suspended: true }, "SAFETY_SUSPENDED"],
    ] as const) {
      const before = { ...profile(di) };
      Object.assign(profile(di), change);
      expect(await come(di, eventId)).toBe(refusal);
      expect(await come(di, eventId, false)).toMatchObject({ outcome: "unchanged" });
      Object.assign(profile(di), before);
    }
    clubs.switches.club_event = false;
    expect(await come(di, eventId)).toBe("SAFETY_NOT_OPEN");
    expect(await come(cy, eventId, false)).toMatchObject({ outcome: "done" });
    const [first] = (await page(ana, eventId)).wines;
    pass(UNTIL_START);
    expect(await send(ana, note(eventId, first.pourId, "Plums."))).toMatchObject({ outcome: "done" });
    Object.assign(clubs.switches, { club_event: true, event_note: false });
    expect(await send(ana, note(eventId, first.pourId, "Salt."))).toBe("SAFETY_NOT_OPEN");
    expect(await clubs.tastingsAs(null).run({ version: 1, accountId: cy, operationKey: uuid(1), command: { kind: "cancel_event", eventId } })).toEqual({ ok: false, refusal: "SETUP_AUTH_REQUIRED" });
  });

  it("lets a suspended organiser take back but do nothing to those who come", async () => {
    const clubId = await club(), eventId = await plan(clubId, { seats: 1 });
    for (const who of [cy, eve]) await come(who, eventId);
    profile(ana).suspended = true;
    for (const who of [cy, eve]) expect(await send(ana, keepOut(eventId, who))).toBe("SAFETY_SUSPENDED");
    expect(await send(ana, { kind: "cancel_event", eventId })).toBe("SAFETY_SUSPENDED");
    expect(await send(ana, keepOut(eventId, di))).toMatchObject({ outcome: "done" });
    expect(await send(ana, keepOut(eventId, di, false))).toMatchObject({ outcome: "done" });
    await sendClub(bo, role(clubId, bo, "member"));
    expect(await send(ana, { kind: "cancel_event", eventId })).toMatchObject({ outcome: "done" });
  });

  it("answers the same key once, and counts planning, answering and notes by themselves", async () => {
    const clubId = await club(), eventId = await plan(clubId, { seats: null }), key = uuid(777), command: EventsCommand = { kind: "answer_event", eventId, coming: true };
    expect(await send(cy, command, key)).toMatchObject({ replayed: false, seat: "going" });
    await come(cy, eventId, false);
    expect(await send(cy, command, key)).toMatchObject({ replayed: true, seat: "going" });
    expect(await seat(cy, eventId)).toBe("none");
    expect(await send(cy, { kind: "cancel_event", eventId }, key)).toBe("EVENTS_KEY_CONFLICT");
    for (let n = 1; n < EVENTS_HOURLY_ALLOWANCES.answer_event; n += 1) await come(cy, eventId);
    expect(await come(cy, eventId)).toBe("SAFETY_SLOW_DOWN");
    expect(await send(cy, { kind: "plan_event", clubId, ...details })).toBe("EVENTS_NOT_ORGANISER");
    pass(HOUR + 1);
    expect(await come(cy, eventId)).toMatchObject({ outcome: "unchanged" });
  });
});
