import { namedWineSchema, type NamedWine, type PickedWine } from "@/domains/pilot/wines/port";

import {
  canKeepOut, canReadAddress, canReadGuests, canReadNote, canReportEvent, canReportNote, canSeeEvent, eventActions, EVENTS_ADDING, EVENTS_HOURLY_ALLOWANCES, eventsQuerySchema,
  eventsRequestSchema, eventTimeOf, seatsToGive, takesPart, type EventAudience, type EventCard, type EventFacts, type EventsCommand, type EventsPort,
  type EventsQuery, type EventsRead, type EventsRefusalCode, type EventsResult, type EventState, type EventsView, type EventTime, type Pour, type Seat, type SeatNow,
} from "./events";
import { FakeClubs } from "./fake";
import { answer, pageOf as page, refuse as refuseWith, type Club, type FakeMember, type Row } from "./fake-base";
import { isIn, type Standing } from "./rules";

/** `went`: kept out after the start, and going until then. */
type SeatRow = { accountId: string; memberId: string; seat: Exclude<SeatNow, "none">; since: string; went?: boolean };
type StoredPour = PickedWine & { pourId: string; shownAt: string | null };
type Note = { noteId: string; pourId: string; accountId: string; memberId: string; words: string | null; halfStars: number | null; writtenAt: string; hidden: boolean };
type Tasting = {
  eventId: string; clubId: string; title: string; about: string | null; audience: EventAudience; blind: boolean; time: EventTime; area: string | null;
  address: string | null; seats: number | null; state: EventState; version: number; hidden: boolean; pours: StoredPour[]; rows: SeatRow[]; notes: Note[];
};
export type FakeEventNotice = { to: string; kind: "event_moved" | "event_cancelled" | "event_seat"; eventId: string };
type Command<K extends EventsCommand["kind"]> = Extract<EventsCommand, { kind: K }>;
type Outcome = "done" | "unchanged";

const refuse = (code: EventsRefusalCode): never => refuseWith(code);
const told = (seat: SeatNow): Seat => (seat === "kept_out" ? "none" : seat);
const pageOf = <T>(rows: Parameters<typeof page<T>>[0], after: string | undefined, order: "oldest" | "newest") => page(rows, after, order, "EVENTS_REQUEST_INVALID");
const wineKey = ({ wineId, editionId }: PickedWine) => `${wineId} ${editionId ?? ""}`;

/** Tastings in memory, on top of the clubs. As in `./fake`: no permission boundary, and it keeps nothing. */
export class FakeTastings extends FakeClubs {
  /** What the Wines lane knows: a page, or one vintage of it. A page that isn't here can't be found, or a moderator hid it. */
  readonly wines = new Map<string, NamedWine>();
  /** What Inbox tells people. */
  eventNotices: FakeEventNotice[] = [];
  private readonly tastings = new Map<string, Tasting>();
  addWine(wine: NamedWine): void { this.wines.set(wineKey(wine), namedWineSchema.parse(wine)); }

  /** What one signed-in person can do and read; null is a visitor who passed the age screen. */
  tastingsAs(accountId: string | null): EventsPort {
    return {
      run: (request) => answer<EventsResult, EventsRefusalCode>(() => this.runEvent(accountId, request)),
      read: <Q extends EventsQuery>(query: Q) => answer<EventsRead<Q["view"]>, EventsRefusalCode>(() => this.readEvents(accountId, query) as EventsRead<Q["view"]>),
    };
  }

  /** `can_see` for a tasting, for an account or a visitor. */
  seesEvent(accountId: string | null, eventId: string): boolean {
    const tasting = this.tastings.get(eventId);
    return tasting !== undefined && this.opensTasting(accountId, tasting);
  }
  /** Safety's check before it takes a report. Every place that somebody else ended in those days counts, not only the last one. */
  mayReportEvent(accountId: string, eventId: string): boolean {
    const tasting = this.tastings.get(eventId), club = tasting && this.clubs.get(tasting.clubId);
    if (!tasting || !club) return false;
    const facts = this.facts(tasting), viewer = this.viewer(accountId), { place } = this.placeOf(accountId, club.clubId);
    return [null, ...this.endedBy(club, accountId)].some((shutOut) => canReportEvent(club, facts, viewer, place, shutOut));
  }
  mayReportNote(accountId: string, noteId: string): boolean {
    const tasting = [...this.tastings.values()].find(({ notes }) => notes.some((one) => one.noteId === noteId));
    if (!tasting) return false;
    const note = tasting.notes.find((one) => one.noteId === noteId)!, row = tasting.rows.find((one) => one.accountId === accountId);
    const facts = { mine: note.accountId === accountId, shown: tasting.pours.find(({ pourId }) => pourId === note.pourId)!.shownAt !== null };
    const club = this.clubs.get(tasting.clubId)!, seat: SeatNow = row?.seat ?? "none";
    const shutOuts = [...this.endedBy(club, accountId, Date.parse(tasting.time.startsAt) * 1000).map((one) => ({ ...one, seat })),
      ...(row?.went ? [{ place: "member" as const, seat: "going" as const, days: this.days(row.since) }] : [])];
    return [null, ...shutOuts].some((shutOut) => canReportNote(facts, this.facts(tasting), this.viewer(accountId), this.placeOf(accountId, club.clubId).place,
      this.seatOf(tasting, accountId), shutOut));
  }
  /** A moderator hides or restores a tasting. */
  hideEvent(eventId: string, hidden = true): void { this.tastings.get(eventId)!.hidden = hidden; }
  hideNote(noteId: string, hidden = true): void {
    for (const { notes } of this.tastings.values()) for (const note of notes) if (note.noteId === noteId) note.hidden = hidden;
  }

  /** The seats go with the profile. A row that keeps somebody out holds for the account, and notes stay. */
  override leaveTerroir(accountId: string): void {
    super.leaveTerroir(accountId);
    for (const tasting of this.tastings.values()) {
      tasting.rows = tasting.rows.filter((one) => one.accountId !== accountId || one.seat === "kept_out");
      for (const row of tasting.rows) if (row.accountId === accountId) row.went = false;
    }
  }

  /* Whatever ends a place ends the seats that are still to come. A row that keeps somebody out stays. */
  protected override end(club: Club, row: Row, how?: { own?: boolean; shutOut?: boolean }): void {
    super.end(club, row, how);
    for (const tasting of this.tastings.values()) {
      if (tasting.clubId !== club.clubId || this.facts(tasting).started) continue;
      const before = tasting.rows.length;
      tasting.rows = tasting.rows.filter((one) => one.accountId !== row.accountId || one.seat === "kept_out");
      if (tasting.rows.length < before) this.fill(tasting);
    }
  }
  protected override shut(club: Club): void {
    super.shut(club);
    for (const tasting of this.tastings.values()) {
      if (tasting.clubId !== club.clubId) continue;
      this.uncover(tasting);
      if (!this.facts(tasting).ended) this.callOff(tasting);
    }
  }

  private facts({ clubId, audience, state, hidden, time }: Tasting): EventFacts {
    const now = this.now() / 1000;
    return { audience, cancelled: state === "cancelled", hidden: hidden || this.clubs.get(clubId)!.hidden, started: Date.parse(time.startsAt) <= now, ended: Date.parse(time.endsAt) <= now };
  }
  private opensTasting(accountId: string | null, tasting: Tasting): boolean {
    const club = this.clubs.get(tasting.clubId)!;
    return canSeeEvent(club, this.facts(tasting), this.viewer(accountId), accountId === null ? "none" : this.placeOf(accountId, club.clubId).place);
  }
  /** The person's seat, as it counts now: only while they are in the club, and nobody keeps out an organiser. */
  private seatOf(tasting: Tasting, accountId: string): SeatNow {
    const row = tasting.rows.find((one) => one.accountId === accountId), { place } = this.placeOf(accountId, tasting.clubId);
    return row && isIn(place) && !(row.seat === "kept_out" && place === "organiser") ? row.seat : "none";
  }

  private tell(tasting: Tasting, rows: SeatRow[], kind: FakeEventNotice["kind"]): void {
    const here = rows.filter(({ accountId }) => !this.isOff(accountId) && this.openProfile(accountId) !== null && isIn(this.placeOf(accountId, tasting.clubId).place)).sort((one, other) => (one.memberId < other.memberId ? -1 : 1));
    for (const { memberId } of here) this.eventNotices.push({ to: memberId, kind, eventId: tasting.eventId });
  }
  /** Gives free seats to those who have waited longest. `asked`: the person whose yes this is. */
  private fill(tasting: Tasting, asked?: SeatRow): void {
    const waiting = tasting.rows.filter(({ seat, accountId }) => seat === "waiting" && !this.isOff(accountId)).sort((one, other) => (one.since < other.since ? -1 : 1));
    const going = tasting.rows.filter(({ seat }) => seat === "going").length;
    const lucky = waiting.slice(0, seatsToGive(this.facts(tasting), { seats: tasting.seats, going, waiting: waiting.length }));
    for (const row of lucky) Object.assign(row, { seat: "going", since: this.stamp() });
    this.tell(tasting, lucky.filter((row) => row !== asked), "event_seat");
  }
  private callOff(tasting: Tasting): void {
    if (tasting.state === "cancelled") return;
    Object.assign(tasting, { state: "cancelled", version: tasting.version + 1 });
    this.uncover(tasting);
    this.tell(tasting, tasting.rows.filter(({ seat }) => seat !== "kept_out"), "event_cancelled");
  }

  /** Shows the covered wines of a tasting that has started, once no organiser can. */
  private uncover(tasting: Tasting): void {
    const now = this.stamp();
    if (this.facts(tasting).started) for (const pour of tasting.pours) pour.shownAt ??= now;
  }

  /* ---------------------------------------------------------------- Commands */

  private runEvent(accountId: string | null, input: unknown): EventsResult {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const parsed = eventsRequestSchema.safeParse(input);
    if (!parsed.success) return refuse("EVENTS_REQUEST_INVALID");
    const { command } = parsed.data;
    const adds = command.kind in EVENTS_ADDING && !(command.kind === "answer_event" && !command.coming);
    const [kind, action] = adds ? EVENTS_ADDING[command.kind as keyof typeof EVENTS_ADDING] : [null, null];
    const use = action === null ? null : { action, limit: EVENTS_HOURLY_ALLOWANCES[action], switchedOn: this.switches[kind] };
    return this.once<EventsResult>(accountId, parsed.data, use, "EVENTS_KEY_CONFLICT", (me) => ({ kind: command.kind, ...this.actOn(me, command) }));
  }

  private actOn(me: FakeMember, command: EventsCommand) {
    switch (command.kind) {
      case "plan_event": return this.plan(me, command);
      case "delete_note": return { noteId: command.noteId, outcome: this.deleteNote(me, command.noteId) };
      case "answer_event": return { eventId: command.eventId, ...(command.coming ? this.come(me, command.eventId) : this.stayAway(me, command.eventId)) };
      case "save_note": return { eventId: command.eventId, pourId: command.pourId, ...this.saveNote(me, command) };
      case "keep_out": return { eventId: command.eventId, memberId: command.memberId, out: command.out, outcome: this.keepFrom(me, command) };
      default: {
        const tasting = this.runs(me, command.eventId, { takesBack: command.kind === "cancel_event" });
        const outcome = command.kind === "save_event" ? this.saveEvent(tasting, command) : command.kind === "cancel_event" ? this.cancel(me, tasting)
          : command.kind === "save_wines" ? this.saveWines(tasting, command) : this.showWines(tasting, command);
        return { eventId: tasting.eventId, eventVersion: tasting.version, outcome };
      }
    }
  }

  /** The tasting, for somebody who runs its club. As in `./fake`, whoever takes something back may do so when a moderator hid it. */
  private runs(me: FakeMember, eventId: string, { takesBack = false } = {}): Tasting {
    const tasting = this.tastings.get(eventId), runs = tasting !== undefined && this.placeOf(me.accountId, tasting.clubId).place === "organiser";
    if (!tasting || !(this.opensTasting(me.accountId, tasting) || (runs && takesBack))) return refuse("EVENTS_NOT_FOUND");
    return runs ? tasting : refuse("EVENTS_NOT_ORGANISER");
  }

  private toCome(time: ReturnType<typeof eventTimeOf>): EventTime {
    if (time === "unknown") return refuse("EVENTS_REQUEST_INVALID");
    if (time === "unclear") return refuse("EVENTS_TIME_UNCLEAR");
    return Date.parse(time.startsAt) <= this.now() / 1000 ? refuse("EVENTS_TIME_PAST") : time;
  }

  private plan(me: FakeMember, { clubId, title, about, audience, blind, area, address, seats, ...when }: Command<"plan_event">) {
    if (!this.sees(me.accountId, clubId)) return refuse("CLUBS_NOT_FOUND");
    if (this.placeOf(me.accountId, clubId).place !== "organiser") return refuse("EVENTS_NOT_ORGANISER");
    if (this.clubs.get(clubId)!.closed) return refuse("EVENTS_UNAVAILABLE");
    const time = this.toCome(eventTimeOf(when)), eventId = this.newId();
    this.tastings.set(eventId, { eventId, clubId, title, about, audience, blind, time, area, address, seats, state: "planned", version: 1, hidden: false, pours: [], rows: [], notes: [] });
    return { eventId, eventVersion: 1, outcome: "done" as const };
  }

  private saveEvent(tasting: Tasting, { expectedVersion, title, about, audience, blind, area, address, seats, startsLocal, timeZone, minutes }: Command<"save_event">): Outcome {
    if (tasting.version !== expectedVersion) return refuse("EVENTS_STALE");
    const facts = this.facts(tasting), wanted = { title, about, audience, blind, time: eventTimeOf({ startsLocal, timeZone, minutes }), area, address, seats };
    const changed = (Object.keys(wanted) as (keyof typeof wanted)[]).filter((key) => JSON.stringify(wanted[key]) !== JSON.stringify(tasting[key]));
    if (changed.length === 0) return "unchanged";
    if (facts.cancelled || facts.started) return refuse("EVENTS_UNAVAILABLE");
    this.toCome(wanted.time);
    if (seats !== null && seats < tasting.rows.filter(({ seat }) => seat === "going").length) return refuse("EVENTS_SEATS_TAKEN");
    Object.assign(tasting, wanted, { version: tasting.version + 1 });
    if (changed.some((key) => key === "time" || key === "area" || key === "address")) this.tell(tasting, tasting.rows.filter(({ seat }) => seat !== "kept_out"), "event_moved");
    this.fill(tasting);
    return "done";
  }

  private cancel(me: FakeMember, tasting: Tasting): Outcome {
    if (tasting.state === "cancelled") return "unchanged";
    if (this.facts(tasting).ended) return refuse("EVENTS_UNAVAILABLE");
    if (me.suspended && this.organisers(this.clubs.get(tasting.clubId)!).length > 1) return refuse("SAFETY_SUSPENDED");
    this.callOff(tasting);
    return "done";
  }

  private come(me: FakeMember, eventId: string): { seat: Seat; outcome: Outcome } {
    const tasting = this.tastings.get(eventId);
    if (!tasting || !this.opensTasting(me.accountId, tasting)) return refuse("EVENTS_NOT_FOUND");
    const { place } = this.placeOf(me.accountId, tasting.clubId), seat = this.seatOf(tasting, me.accountId);
    if (!isIn(place)) return refuse("EVENTS_NOT_MEMBER");
    const before = tasting.rows.find((one) => one.accountId === me.accountId);
    // A seat may have been free since their account was turned off.
    if (seat === "waiting") this.fill(tasting, before);
    if (seat === "going" || seat === "waiting") return { seat: told(before!.seat), outcome: before!.seat === seat ? "unchanged" : "done" };
    if (!eventActions(this.clubs.get(tasting.clubId)!, this.facts(tasting), place, seat).includes("come")) return refuse("EVENTS_UNAVAILABLE");
    const row: SeatRow = { accountId: me.accountId, memberId: me.memberId, seat: "waiting", since: this.stamp() };
    // An organiser who was kept out before they became one has a row.
    tasting.rows = [...tasting.rows.filter((one) => one !== before), row];
    this.fill(tasting, row);
    return { seat: told(row.seat), outcome: "done" };
  }

  private stayAway(me: FakeMember, eventId: string): { seat: Seat; outcome: Outcome } {
    const tasting = this.tastings.get(eventId), row = tasting?.rows.find((one) => one.accountId === me.accountId && one.seat !== "kept_out");
    // The row of somebody who isn't in the club any more says who took part.
    if (!tasting || !row || !isIn(this.placeOf(me.accountId, tasting.clubId).place)) return { seat: "none", outcome: "unchanged" };
    tasting.rows = tasting.rows.filter((one) => one !== row);
    this.fill(tasting);
    return { seat: "none", outcome: "done" };
  }

  private keepFrom(me: FakeMember, { eventId, memberId, out }: Command<"keep_out">): Outcome {
    const tasting = this.runs(me, eventId, { takesBack: out }), club = this.clubs.get(tasting.clubId)!;
    const them = club.rows.find((one) => one.memberId === memberId), accountId = this.members.get(memberId)?.accountId;
    const row = tasting.rows.find((one) => one.accountId === accountId), isOut = row?.seat === "kept_out", rest = tasting.rows.filter((one) => one !== row);
    // The same whoever came back since: the id of a closed profile tells nothing of a new one, and changes nothing for it.
    if (this.members.get(memberId)?.closed) return out ? refuse("EVENTS_UNAVAILABLE") : "unchanged";
    // Under an earlier profile. Nobody learns that it is the same person.
    const isEarlier = isOut && row.memberId !== memberId;
    if (out ? isOut && !isEarlier && them?.place !== "organiser" : !isOut) return "unchanged";
    if (!out && isEarlier) {
      tasting.rows = rest;
      return "unchanged";
    }
    if (club.closed || (out && them?.place !== "member")) return refuse("EVENTS_UNAVAILABLE");
    if (out && row && !isOut && me.suspended) return refuse("SAFETY_SUSPENDED");
    const since = this.stamp();
    tasting.rows = out ? [...rest, { accountId: them!.accountId, memberId, seat: "kept_out", since, went: row?.seat === "going" && this.facts(tasting).started }]
      : row!.went ? [...rest, { ...row!, seat: "going", since, went: false }] : rest;
    this.fill(tasting);
    return "done";
  }

  private saveWines(tasting: Tasting, { expectedVersion, wines }: Command<"save_wines">): Outcome {
    if (tasting.version !== expectedVersion) return refuse("EVENTS_STALE");
    const kept = wines.flatMap((one) => ("pourId" in one ? [tasting.pours.find(({ pourId }) => pourId === one.pourId) ?? refuse("EVENTS_REQUEST_INVALID")] : []));
    if (wines.length === kept.length && kept.length === tasting.pours.length && kept.every((one, n) => one === tasting.pours[n])) return "unchanged";
    if (tasting.state === "cancelled" || this.clubs.get(tasting.clubId)!.closed) return refuse("EVENTS_UNAVAILABLE");
    if (tasting.notes.some((note) => !kept.some(({ pourId }) => pourId === note.pourId))) return refuse("EVENTS_WINE_HAS_NOTES");
    const now = this.stamp();
    const pours = wines.map((one): StoredPour => {
      if ("pourId" in one) return kept.shift()!;
      return this.wines.has(wineKey(one.wine)) ? { ...one.wine, pourId: this.newId(), shownAt: tasting.blind ? null : now } : refuse("EVENTS_WINE_NOT_FOUND");
    });
    Object.assign(tasting, { pours, version: tasting.version + 1 });
    return "done";
  }

  private showWines(tasting: Tasting, { pourIds }: Command<"show_wines">): Outcome {
    const pours = pourIds.map((pourId) => tasting.pours.find((one) => one.pourId === pourId) ?? refuse("EVENTS_STALE"));
    if (pours.every(({ shownAt }) => shownAt !== null)) return "unchanged";
    if (tasting.state === "cancelled" || this.clubs.get(tasting.clubId)!.closed) return refuse("EVENTS_UNAVAILABLE");
    const now = this.stamp();
    for (const pour of pours) pour.shownAt ??= now;
    tasting.version += 1;
    return "done";
  }

  private saveNote(me: FakeMember, { eventId, pourId, words, halfStars }: Command<"save_note">) {
    const tasting = this.tastings.get(eventId);
    if (!tasting || !this.opensTasting(me.accountId, tasting)) return refuse("EVENTS_NOT_FOUND");
    const { place } = this.placeOf(me.accountId, tasting.clubId), seat = this.seatOf(tasting, me.accountId);
    if (place !== "organiser" && seat !== "going") return refuse("EVENTS_NOT_GUEST");
    const before = tasting.notes.find((one) => one.pourId === pourId && one.memberId === me.memberId);
    if (before && before.words === words && before.halfStars === halfStars) return { noteId: before.noteId, outcome: "unchanged" as const };
    if (tasting.state === "cancelled" || !takesPart(this.facts(tasting), place, seat)) return refuse("EVENTS_UNAVAILABLE");
    if (!tasting.pours.some((one) => one.pourId === pourId)) return refuse("EVENTS_WINE_NOT_FOUND");
    const note: Note = { noteId: before?.noteId ?? this.newId(), pourId, accountId: me.accountId, memberId: me.memberId, words, halfStars, writtenAt: before?.writtenAt ?? this.stamp(), hidden: before?.hidden ?? false };
    tasting.notes = [...tasting.notes.filter((one) => one !== before), note];
    return { noteId: note.noteId, outcome: "done" as const };
  }

  private deleteNote(me: FakeMember, noteId: string): Outcome {
    for (const tasting of this.tastings.values()) {
      const rest = tasting.notes.filter((one) => one.noteId !== noteId || one.accountId !== me.accountId);
      if (rest.length === tasting.notes.length) continue;
      tasting.notes = rest;
      return "done";
    }
    return "unchanged";
  }

  /* ---------------------------------------------------------------- Reads */

  private eventCard(tasting: Tasting): EventCard {
    const { eventId, clubId, title, state, time, audience, area, seats, rows } = tasting, count = (seat: SeatNow) => rows.filter(({ accountId }) => this.seatOf(tasting, accountId) === seat).length;
    return { eventId, clubId, clubName: this.clubs.get(clubId)!.name, title, state, time, audience, area, seats, going: count("going"), waiting: count("waiting") };
  }

  /** The wines in the order of the list. A covered one is told to organisers only. */
  private poursFor(tasting: Tasting, place: Standing["place"]): Pour[] {
    return tasting.pours.map((pour) => ({
      pourId: pour.pourId, shownAt: pour.shownAt, wine: pour.shownAt !== null || place === "organiser" ? this.wines.get(wineKey(pour)) ?? null : null,
    }));
  }

  private readEvents(accountId: string | null, input: unknown): EventsRead<EventsView> {
    const parsed = eventsQuerySchema.safeParse(input);
    if (!parsed.success) return refuse("EVENTS_REQUEST_INVALID");
    const query = parsed.data;
    const isOpen = query.view === "event" || query.view === "club_events" || query.view === "wine_events";
    if (accountId === null && !isOpen) return refuse("SETUP_AUTH_REQUIRED");
    const me = accountId === null || (isOpen && (this.isOff(accountId) || !this.openProfile(accountId))) ? null : this.joined(accountId), reader = me?.accountId ?? null;
    if (me && !me.ageConfirmed && query.view !== "my_notes") return refuse("PEOPLE_AGE_NEEDED");
    const seen = () => [...this.tastings.values()].filter((tasting) => this.opensTasting(reader, tasting));
    const listed = (when: "coming" | "past") => (tasting: Tasting) => this.facts(tasting).ended === (when === "past");
    const order = (when: "coming" | "past") => (when === "past" ? "newest" : "oldest");
    switch (query.view) {
      case "event": return this.eventPage(me, query.eventId);
      case "guests": return this.guests(me!, query);
      case "notes": return this.notes(me!, query);
      case "club_events":
        if (!this.sees(reader, query.clubId)) return refuse("CLUBS_NOT_FOUND");
        return pageOf(seen().filter((tasting) => tasting.clubId === query.clubId).filter(listed(query.when))
          .map((tasting) => ({ at: tasting.time.startsAt, id: tasting.eventId, row: this.eventCard(tasting) })), query.after, order(query.when));
      case "my_events":
        return pageOf(seen().filter(listed(query.when)).flatMap((tasting) => {
          const seat = told(this.seatOf(tasting, me!.accountId));
          return seat === "none" && !tasting.notes.some((one) => one.accountId === me!.accountId) ? []
            : [{ at: tasting.time.startsAt, id: tasting.eventId, row: { event: this.eventCard(tasting), seat } }];
        }), query.after, order(query.when));
      case "wine_events":
        return pageOf(seen().filter(({ state }) => state === "planned").flatMap((tasting) => tasting.pours.flatMap((pour) => {
          const { pourId, shownAt } = pour, wine = this.wines.get(wineKey(pour));
          if (shownAt === null || !wine || pour.wineId !== query.wine || (query.edition !== undefined && pour.editionId !== query.edition)) return [];
          return [{ at: shownAt, id: pourId, row: { event: this.eventCard(tasting), pourId, shownAt, wine } }];
        })), query.after, "newest");
      case "my_notes":
        return pageOf([...this.tastings.values()].flatMap((tasting) => tasting.notes.filter((one) => one.accountId === me!.accountId).map(({ noteId, pourId, words, halfStars, writtenAt }) => {
          const pour = tasting.pours.find((one) => one.pourId === pourId)!;
          return { at: writtenAt, id: noteId, row: { noteId, words, halfStars, writtenAt, eventId: tasting.eventId, title: this.facts(tasting).hidden ? null : tasting.title, time: tasting.time, pourId, wine: pour.shownAt === null ? null : this.wines.get(wineKey(pour)) ?? null } };
        })), query.after, "newest");
    }
  }

  private open(me: FakeMember | null, eventId: string): Tasting {
    const tasting = this.tastings.get(eventId);
    return tasting && this.opensTasting(me?.accountId ?? null, tasting) ? tasting : refuse("EVENTS_NOT_FOUND");
  }

  private eventPage(me: FakeMember | null, eventId: string): EventsRead<"event"> {
    const tasting = this.open(me, eventId), { about, blind, version } = tasting, facts = this.facts(tasting), card = this.eventCard(tasting);
    const place = me ? this.placeOf(me.accountId, tasting.clubId).place : "none", seat = me ? this.seatOf(tasting, me.accountId) : "none";
    const since = told(seat) === "none" ? null : tasting.rows.find((one) => one.accountId === me!.accountId)!.since;
    const can = eventActions(this.clubs.get(tasting.clubId)!, facts, place, seat, seatsToGive(facts, { ...card, waiting: 1 }) > 0);
    return {
      ...card, about, blind, eventVersion: version, address: canReadAddress(facts, place, seat) ? tasting.address : null, wines: this.poursFor(tasting, place),
      me: me && { memberId: me.memberId, place: place === "removed" ? "none" : place, seat: told(seat), since, can },
    };
  }

  private guests(me: FakeMember, { eventId, list, after }: Extract<EventsQuery, { view: "guests" }>): EventsRead<"guests"> {
    const tasting = this.open(me, eventId), { place } = this.placeOf(me.accountId, tasting.clubId), seat = this.seatOf(tasting, me.accountId);
    if (!canReadGuests(this.facts(tasting), place, seat, list)) return refuse(list === "going" ? "EVENTS_NOT_GUEST" : "EVENTS_NOT_ORGANISER");
    const rows = tasting.rows.filter(({ accountId, memberId }) => this.seatOf(tasting, accountId) === list
      && !this.blocked(accountId, me.accountId) && !this.isOff(accountId) && !this.members.get(memberId)!.closed);
    const canChange = (accountId: string) => canKeepOut(this.clubs.get(tasting.clubId)!, place, this.placeOf(accountId, tasting.clubId).place);
    return pageOf(rows.map(({ accountId, memberId, since }) => ({ at: since, id: memberId, row: { person: this.personOf(memberId), since, canChange: canChange(accountId) } })), after, "oldest");
  }

  private notes(me: FakeMember, { eventId, pourId, after }: Extract<EventsQuery, { view: "notes" }>): EventsRead<"notes"> {
    const tasting = this.open(me, eventId), pour = tasting.pours.find((one) => one.pourId === pourId) ?? refuse("EVENTS_WINE_NOT_FOUND");
    const { place } = this.placeOf(me.accountId, tasting.clubId), seat = this.seatOf(tasting, me.accountId);
    return pageOf(tasting.notes.filter((note) => {
      const mine = note.accountId === me.accountId, writer = this.members.get(note.memberId)!;
      return note.pourId === pourId && canReadNote({ mine, shown: pour.shownAt !== null }, this.facts(tasting), place, seat)
        && (mine || (!note.hidden && writer.consent !== "withdrawn" && !this.blocked(note.accountId, me.accountId) && !this.muted(me.accountId, writer)));
    }).map(({ accountId, memberId, noteId, words, halfStars, writtenAt }) => ({ at: writtenAt, id: noteId, row: { noteId, words, halfStars, writtenAt, person: this.personOf(memberId), mine: accountId === me.accountId } })), after, "oldest");
  }
}
