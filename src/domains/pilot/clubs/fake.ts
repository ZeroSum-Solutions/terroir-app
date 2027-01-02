import type { AttachedPhotos } from "@/domains/pilot/media/port";

import { answer, DAY, FakeBase, pageOf, refuse, type Club, type FakeMember, type Listed, type Row } from "./fake-base";
import {
  canReportClub, canSeeClub, CLUB_ASK_AGAIN_DAYS, CLUB_ORGANISERS_MAX, CLUB_REPORT_DAYS, clubActions, CLUBS_ADDING, CLUBS_HOURLY_ALLOWANCES, clubsQuerySchema,
  clubsRequestSchema, foldClubText, isIn, personActions, standsAbove, type ClubCard, type ClubPlace, type ClubsCommand, type ClubsPort, type ClubsQuery, type ClubsRead,
  type ClubsRefusalCode, type ClubsResult, type ClubsView, type Standing,
} from "./port";

export type { FakeMember } from "./fake-base";

export type FakeNotice = { to: string; by: string | null; kind: "club_invited" | "club_asked" | "club_let_in" | "club_role"; clubId: string };
type Command<K extends ClubsCommand["kind"]> = Extract<ClubsCommand, { kind: K }>;
type PeopleQuery = Extract<ClubsQuery, { view: "people" }>;
type Outcome = "done" | "unchanged";
type Entry = { place: ClubPlace; outcome: Outcome };

const shownPlace = (place: Standing["place"]): ClubPlace => (place === "removed" ? "none" : place);

/**
 * The Clubs port in memory, for screens and tests until its migration lands. It is not a permission boundary and keeps nothing.
 * Accounts stand in for actors. What the People, Safety and Media lanes hold is stood in by `members`, `block`, `hide` and `photos`.
 * It shows a photo also after its owner withdrew consent; `item_photos` does not.
 */
export class FakeClubs extends FakeBase {
  /** What Inbox tells people now. */
  notices: FakeNotice[] = [];
  protected readonly clubs = new Map<string, Club>();

  /** What one signed-in person can do and read; null is a visitor who passed the age screen. */
  as(accountId: string | null): ClubsPort {
    return {
      run: (request) => answer(() => this.run(accountId, request)),
      read: <Q extends ClubsQuery>(query: Q) => answer<ClubsRead<Q["view"]>, ClubsRefusalCode>(() => this.read(accountId, query) as ClubsRead<Q["view"]>),
    };
  }

  /** What Safety's block does to clubs. */
  block(by: string, of: string): void {
    for (const club of this.clubs.values()) {
      const [mine, theirs] = [by, of].map((accountId) => club.rows.find((row) => row.accountId === accountId));
      if (!mine || !theirs || (mine.place !== "organiser" && theirs.place !== "organiser")) continue;
      const stays = standsAbove(mine, theirs) && !(isIn(theirs.place) && this.openProfile(by)?.suspended && this.organisers(club).some((row) => row !== mine));
      this.end(club, stays ? theirs : mine, { shutOut: true });
    }
    this.blocks.add(`${by} ${of}`);
  }
  unblock(by: string, of: string): void { this.blocks.delete(`${by} ${of}`); }

  /** A profile closes, on whatever path. */
  leaveTerroir(accountId: string): void {
    for (const member of this.members.values()) if (member.accountId === accountId) member.closed = true;
    for (const club of this.clubs.values()) {
      const row = club.rows.find((one) => one.accountId === accountId);
      // First, as in `close_club`: an invite that a block with this organiser kept from counting doesn't count at its end either.
      if (row?.place === "organiser" && !club.closed && !club.rows.some((one) => one !== row && one.place === "organiser")) this.shut(club);
      if (row) this.end(club, row);
      for (const one of club.endings) if (one.accountId === accountId) one.shutOut = false;
    }
  }
  /** A moderator hides or restores a club. */
  hide(clubId: string, hidden = true): void { this.clubs.get(clubId)!.hidden = hidden; }

  /** `club_place`. */
  placeOf(accountId: string, clubId: string): { place: Standing["place"]; since: string | null } {
    const club = this.clubs.get(clubId), row = club && this.rowOf(club, accountId), removal = club?.removals.get(accountId);
    return row ? { place: row.place, since: row.since } : removal ? { place: "removed", since: removal.since } : { place: "none", since: null };
  }

  /** `can_see`, for an account or a visitor. */
  sees(accountId: string | null, clubId: string): boolean {
    const club = this.clubs.get(clubId);
    return club !== undefined && canSeeClub(club, this.viewer(accountId), accountId === null ? "none" : this.placeOf(accountId, clubId).place);
  }
  /** Safety's check before it takes a report. */
  mayReport(accountId: string, clubId: string): boolean {
    const club = this.clubs.get(clubId);
    return club !== undefined && canReportClub(club, this.viewer(accountId), this.placeOf(accountId, clubId).place,
      this.daysSince(club, (one) => one.accountId === accountId && one.shutOut && one.place !== "asked"));
  }

  /** Days since a place last ended in such a way. */
  private daysSince(club: Club, such: (ending: Club["endings"][number]) => boolean): number | null {
    const last = club.endings.findLast(such);
    return last ? (this.now() - last.at) / DAY : null;
  }

  protected viewer(accountId: string | null) {
    return accountId === null ? "signed_out" : this.openProfile(accountId)?.ageConfirmed && !this.isOff(accountId) ? "member" : "not_joined";
  }

  /** Longest in the role first, without those whose account is turned off. */
  protected organisers(club: Club): Row[] {
    return club.rows.filter((row) => row.place === "organiser" && !this.isOff(row.accountId)).sort((one, other) => (one.organiserSince! < other.organiserSince! ? -1 : 1));
  }

  /** Whether a block stands between this person and an organiser. For an organiser, only one who took the role earlier counts. */
  private isApart(club: Club, accountId: string): boolean {
    const mine = club.rows.find((row) => row.accountId === accountId)?.organiserSince ?? null;
    return club.rows.some((row) => row.organiserSince !== null && this.blocked(row.accountId, accountId) && (mine === null || row.organiserSince < mine));
  }

  /** The person's place as it counts now. */
  private rowOf(club: Club, accountId: string): Row | null {
    return this.isApart(club, accountId) ? null : club.rows.find((one) => one.accountId === accountId) ?? null;
  }
  /** The row of somebody else, for this caller: a block between the two hides it. `adds`: so does an account that is turned off. */
  private rowFor(me: FakeMember, club: Club, memberId: string, { adds = false } = {}): Row | undefined {
    return club.rows.find((row) => row.memberId === memberId && !this.blocked(row.accountId, me.accountId) && !(adds && this.isOff(row.accountId)));
  }
  private standing(club: Club, accountId: string): Standing {
    return this.rowOf(club, accountId) ?? { place: club.removals.has(accountId) ? "removed" : "none", organiserSince: null, offered: false };
  }

  /** `forget_notice` for what no longer waits for an answer. */
  private forget(club: Club, memberId: string): void {
    this.notices = this.notices.filter(({ kind, clubId, to, by }) => clubId !== club.clubId
      || !(kind === "club_asked" ? by === memberId : kind !== "club_let_in" && to === memberId));
  }

  protected end(club: Club, row: Row, { own = false, shutOut = false } = {}): void {
    const { accountId, memberId, place } = row;
    club.endings.push({ accountId, memberId, place, at: this.now(), own, shutOut: shutOut && !this.isApart(club, accountId) });
    club.rows = club.rows.filter((one) => one !== row);
    this.forget(club, memberId);
  }

  private setPlace(club: Club, { accountId, memberId }: Pick<Row, "accountId" | "memberId">, place: Row["place"]): void {
    const before = club.rows.find((row) => row.accountId === accountId);
    if (before) this.end(club, before);
    if (isIn(place)) {
      club.removals.delete(accountId);
      club.endings = club.endings.filter((one) => one.accountId !== accountId);
    }
    const since = this.stamp();
    club.rows.push({ accountId, memberId, place, since, organiserSince: place === "organiser" ? since : null, offered: false, saidNo: null });
  }

  private endOffer(club: Club, row: Row): void {
    row.offered = false;
    this.forget(club, row.memberId);
  }

  protected shut(club: Club): void {
    for (const row of club.rows) {
      if (isIn(row.place)) this.endOffer(club, row);
      else this.end(club, row, { shutOut: true });
    }
    Object.assign(club, { closed: true, version: club.version + 1 });
  }

  /* ---------------------------------------------------------------- Commands */

  private run(accountId: string | null, input: unknown): ClubsResult {
    if (accountId === null) return refuse("SETUP_AUTH_REQUIRED");
    const parsed = clubsRequestSchema.safeParse(input);
    if (!parsed.success) return refuse("CLUBS_REQUEST_INVALID");
    const { command } = parsed.data;
    const adds = command.kind in CLUBS_ADDING && !(command.kind === "set_role" && command.role === "member");
    const action = adds ? CLUBS_ADDING[command.kind as keyof typeof CLUBS_ADDING] : null;
    const use = action && { action, limit: CLUBS_HOURLY_ALLOWANCES[action], switchedOn: this.switches.club };
    return this.once<ClubsResult>(accountId, parsed.data, use, "CLUBS_KEY_CONFLICT", (me) => ({ kind: command.kind, ...this.act(me, command) }));
  }

  private act(me: FakeMember, command: ClubsCommand) {
    switch (command.kind) {
      case "start_club": return this.start(me, command);
      case "save_club": return this.save(me, command);
      case "close_club": return { clubId: command.clubId, outcome: this.close(me, command.clubId) };
      case "join_club": return { clubId: command.clubId, ...this.enter(me, command.clubId) };
      case "leave_club": return { clubId: command.clubId, ...this.leave(me, command.clubId) };
      default: {
        const { kind, clubId, memberId } = command;
        const outcome = kind === "admit_person" ? this.admit(me, command) : kind === "remove_person" ? this.remove(me, command) : this.setRole(me, command);
        return { clubId, memberId, outcome, place: this.rowFor(me, this.clubs.get(clubId)!, memberId)?.place ?? "none" };
      }
    }
  }

  /** The club, for somebody who runs it. Whoever only takes something back may do so in a club that a moderator hid. `members`: for them too. */
  private runBy(me: FakeMember, clubId: string, { takesBack = false, members = false } = {}): Club {
    const club = this.clubs.get(clubId), place = club && this.rowOf(club, me.accountId)?.place;
    const may = place === "organiser" || (members && place === "member");
    if (!club || !(this.sees(me.accountId, clubId) || (may && takesBack))) return refuse("CLUBS_NOT_FOUND");
    return may ? club : refuse("CLUBS_NOT_ORGANISER");
  }

  private start(me: FakeMember, { name, about, area, access, photos }: Command<"start_club">) {
    const kept = photos ? this.attach(me, [], photos) : [], startedAt = this.stamp();
    const club: Club = {
      clubId: this.newId(), name, about, area, access, photos: kept, version: 1, closed: false, hidden: false, startedAt,
      privateSince: access === "private" ? startedAt : null, rows: [], removals: new Map(), endings: [],
    };
    this.clubs.set(club.clubId, club);
    this.setPlace(club, me, "organiser");
    return { clubId: club.clubId, clubVersion: 1, outcome: "done" as const };
  }

  private save(me: FakeMember, { clubId, expectedVersion, name, about, area, access, photos }: Command<"save_club">) {
    const club = this.runBy(me, clubId), { privateSince } = club, words = { name, about, area, access };
    if (club.version !== expectedVersion) return refuse("CLUBS_STALE");
    const isSame = (Object.keys(words) as (keyof typeof words)[]).every((key) => words[key] === club[key]);
    const listed = (some: AttachedPhotos["photos"]) => JSON.stringify(some.map(({ mediaId, description }) => [mediaId, description]));
    if (isSame && (!photos || listed(photos.photos) === listed(club.photos))) return { clubId, clubVersion: club.version, outcome: "unchanged" as const };
    if (club.closed) return refuse("CLUBS_UNAVAILABLE");
    if (access !== "private" && privateSince !== null && club.rows.some((row) => isIn(row.place) && row.accountId !== me.accountId && (row.organiserSince ?? row.since) > privateSince)) return refuse("CLUBS_STAYS_PRIVATE");
    // Photos come last.
    Object.assign(club, words, { photos: photos ? this.attach(me, club.photos, photos) : club.photos, version: club.version + 1, privateSince: access === "private" ? privateSince ?? this.stamp() : null });
    if (access === "private") for (const row of club.rows) if (row.place === "asked") this.end(club, row);
    return { clubId, clubVersion: club.version, outcome: "done" as const };
  }

  private close(me: FakeMember, clubId: string): Outcome {
    const club = this.runBy(me, clubId, { takesBack: true }), organisers = this.organisers(club);
    if (club.closed) return "unchanged";
    if (organisers[0].accountId !== me.accountId) return refuse("CLUBS_UNAVAILABLE");
    if (me.suspended && organisers.length > 1) return refuse("SAFETY_SUSPENDED");
    this.shut(club);
    return "done";
  }

  private enter(me: FakeMember, clubId: string): Entry {
    const club = this.clubs.get(clubId);
    if (!club || !this.sees(me.accountId, clubId)) return refuse("CLUBS_NOT_FOUND");
    const { place } = this.standing(club, me.accountId), can = this.actionsOf(club, me);
    const next = can.includes("join") ? "member" : can.includes("ask") ? "asked" : null;
    if (next === null) return isIn(place) || place === "asked" ? { place: shownPlace(place), outcome: "unchanged" } : refuse("CLUBS_UNAVAILABLE");
    this.setPlace(club, me, next);
    if (next === "asked") for (const memberId of this.organisers(club).map((one) => one.memberId).sort()) this.notices.push({ to: memberId, by: me.memberId, kind: "club_asked", clubId });
    return { place: next, outcome: "done" };
  }

  private leave(me: FakeMember, clubId: string): Entry {
    const club = this.clubs.get(clubId), row = club && this.rowOf(club, me.accountId);
    if (!club || !row) return { place: "none", outcome: "unchanged" };
    if (row.place === "organiser" && !club.closed && this.organisers(club).length === 1) return refuse("CLUBS_LAST_ORGANISER");
    this.end(club, row, { own: true });
    return { place: "none", outcome: "done" };
  }

  /** Whether this person can open that one's page. `also`: a page on `only_me` too. */
  private opens(me: FakeMember, them: FakeMember, { also = false } = {}): boolean {
    return !them.closed && !them.disabled && them.consent !== "withdrawn" && (also || them.audience !== "only_me") && !this.blocked(me.accountId, them.accountId);
  }

  private admit(me: FakeMember, { clubId, memberId, from }: Command<"admit_person">): Outcome {
    const club = this.runBy(me, clubId), row = this.rowFor(me, club, memberId, { adds: true });
    if (row?.place === "asked") {
      this.setPlace(club, row, "member");
      this.notices.push({ to: memberId, by: null, kind: "club_let_in", clubId });
      return "done";
    }
    if (row) return "unchanged";
    if (club.closed) return refuse("CLUBS_UNAVAILABLE");
    if (from === "asked") return refuse("CLUBS_PERSON_MOVED");
    const them = this.members.get(memberId), removal = them && club.removals.get(them.accountId);
    if (!them || !this.opens(me, them, { also: removal?.memberId === memberId && !removal.late })) return refuse("CLUBS_PERSON_NOT_FOUND");
    this.setPlace(club, them, "invited");
    // While a block with another organiser stands, the invite does nothing and the caller isn't told.
    const saidNo = this.daysSince(club, (one) => one.accountId === them.accountId && one.place === "invited" && one.own);
    if (!this.isApart(club, them.accountId) && (saidNo === null || saidNo >= CLUB_ASK_AGAIN_DAYS)) this.notices.push({ to: memberId, by: me.memberId, kind: "club_invited", clubId });
    return "done";
  }

  private remove(me: FakeMember, { clubId, memberId, from }: Command<"remove_person">): Outcome {
    const club = this.runBy(me, clubId, { takesBack: true }), row = this.rowFor(me, club, memberId);
    if (!row) {
      if (!me.suspended && from !== "invited") this.keepOut(club, memberId);
      return "unchanged";
    }
    if (row.place !== from) return refuse("CLUBS_PERSON_MOVED");
    if (!this.actionsOn(club, me, row).includes("remove")) return refuse("CLUBS_UNAVAILABLE");
    if (me.suspended && isIn(row.place)) return refuse("SAFETY_SUSPENDED");
    this.end(club, row, { shutOut: true });
    if (row.place !== "invited") club.removals.set(row.accountId, { memberId, since: this.stamp(), late: false });
    return "done";
  }

  /** Removes somebody whose place ended just before. Nothing tells the organiser. */
  private keepOut(club: Club, memberId: string): void {
    const left = club.endings.findLast((one) => one.memberId === memberId && one.place !== "invited" && (this.now() - one.at) / DAY < CLUB_REPORT_DAYS);
    if (left && !club.removals.has(left.accountId) && !club.rows.some((row) => row.accountId === left.accountId && row.memberId !== memberId)) club.removals.set(left.accountId, { memberId, since: this.stamp(), late: true });
  }

  private setRole(me: FakeMember, { clubId, memberId, role }: Command<"set_role">): Outcome {
    const isMe = memberId === me.memberId;
    const club = this.runBy(me, clubId, { takesBack: role === "member", members: isMe }), row = this.rowFor(me, club, memberId, { adds: role === "organiser" });
    if (row?.place === role && !row.offered) return "unchanged";
    if (!row || !isIn(row.place) || club.closed) return refuse("CLUBS_UNAVAILABLE");
    if (role === "member") {
      if (row.offered) {
        this.endOffer(club, row);
        if (isMe) row.saidNo = this.now();
      } else if (isMe && this.organisers(club).length === 1) return refuse("CLUBS_LAST_ORGANISER");
      else if (!this.actionsOn(club, me, row).includes("make_member")) return refuse("CLUBS_UNAVAILABLE");
      else if (me.suspended && !isMe) return refuse("SAFETY_SUSPENDED");
      // `since` stays: it says how long they have been in.
      else Object.assign(row, { place: "member", organiserSince: null });
      return "done";
    }
    if (row.offered !== isMe) return isMe ? refuse("CLUBS_UNAVAILABLE") : "unchanged";
    if (club.rows.filter((one) => one.place === "organiser").length >= CLUB_ORGANISERS_MAX) return refuse("CLUBS_ORGANISERS_FULL");
    if (isMe) {
      if (club.rows.some((one) => this.blocked(one.accountId, me.accountId) && !this.isApart(club, one.accountId))) return refuse("CLUBS_UNAVAILABLE");
      this.endOffer(club, row);
      Object.assign(row, { place: "organiser", organiserSince: this.stamp() });
    } else {
      if (this.personOf(memberId).state !== "member") return refuse("CLUBS_UNAVAILABLE");
      row.offered = true;
      if (row.saidNo === null || (this.now() - row.saidNo) / DAY >= CLUB_ASK_AGAIN_DAYS) this.notices.push({ to: memberId, by: me.memberId, kind: "club_role", clubId });
    }
    return "done";
  }

  /* ---------------------------------------------------------------- Reads */

  private actionsOf(club: Club, me: FakeMember) {
    const organisers = this.organisers(club), first = organisers[0]?.accountId === me.accountId;
    return clubActions(club, this.standing(club, me.accountId), { apart: this.isApart(club, me.accountId), onlyOrganiser: first && organisers.length === 1, first });
  }

  private actionsOn(club: Club, me: FakeMember, them: Listed) {
    return personActions(club, this.standing(club, me.accountId), them, { isMe: them.accountId === me.accountId, onlyOrganiser: this.organisers(club).length === 1 });
  }

  private cardOf({ clubId, name, area, access, closed, rows, photos }: Club): ClubCard {
    return { clubId, name, area, access, closed, members: rows.filter((row) => isIn(row.place)).length, photo: photos[0] ?? null };
  }

  private read(accountId: string | null, input: unknown): ClubsRead<ClubsView> {
    const parsed = clubsQuerySchema.safeParse(input);
    if (!parsed.success) return refuse("CLUBS_REQUEST_INVALID");
    const query = parsed.data;
    const isOpen = query.view === "club" || query.view === "clubs";
    if (accountId === null && !isOpen) return refuse("SETUP_AUTH_REQUIRED");
    const me = accountId === null || (isOpen && (this.isOff(accountId) || !this.openProfile(accountId))) ? null : this.joined(accountId);
    if (me && !me.ageConfirmed && query.view !== "mine") return refuse("PEOPLE_AGE_NEEDED");
    switch (query.view) {
      case "club": return this.page(me, query.clubId);
      case "clubs": {
        const text = query.text === undefined ? null : foldClubText(query.text);
        const open = [...this.clubs.values()].filter((club) => !club.hidden && !club.closed && club.access !== "private"
          && (text === null || (text !== "" && [club.name, club.area ?? ""].some((words) => foldClubText(words).includes(text)))));
        return pageOf(open.map((club) => ({ at: club.startedAt, id: club.clubId, row: this.cardOf(club) })), query.after, "newest");
      }
      case "mine":
        return pageOf([...this.clubs.values()].flatMap((club) => {
          const row = this.rowOf(club, me!.accountId);
          if (!row) return [];
          const { place, since } = row, waiting = place !== "organiser" ? null : club.hidden ? 0 : this.listed(club, me!, "asked").length;
          return [{ at: since, id: club.clubId, row: { clubId: club.clubId, club: club.hidden ? null : this.cardOf(club), place, since, can: this.actionsOf(club, me!), waiting } }];
        }), query.after, "newest");
      case "people": return this.people(me!, query);
    }
  }

  private page(me: FakeMember | null, clubId: string): ClubsRead<"club"> {
    const club = this.clubs.get(clubId);
    if (!club || !this.sees(me?.accountId ?? null, clubId)) return refuse("CLUBS_NOT_FOUND");
    const { photo: _photo, ...card } = this.cardOf(club);
    const words = { ...card, about: club.about, photos: club.photos, clubVersion: club.version };
    if (!me) return { ...words, organisers: null, me: null };
    const { place } = this.standing(club, me.accountId), out = place === "removed" || this.isApart(club, me.accountId);
    return {
      ...words, organisers: out ? null : this.organisers(club).map((one) => this.personOf(one.memberId)),
      me: { memberId: me.memberId, place: shownPlace(place), since: this.rowOf(club, me.accountId)?.since ?? null, can: this.actionsOf(club, me) },
    };
  }

  /** The people on one list, as this reader may see it. */
  private listed(club: Club, me: FakeMember, list: PeopleQuery["list"]): Listed[] {
    if (list !== "removed") {
      return club.rows.filter((row) => (list === "members" ? isIn(row.place) : row.place === list) && !this.blocked(row.accountId, me.accountId) && !this.isOff(row.accountId));
    }
    return [...club.removals].filter(([accountId, { memberId, late }]) => !late && !club.rows.some((row) => row.accountId === accountId) && this.opens(me, this.members.get(memberId)!, { also: true }))
      .map(([accountId, { memberId, since }]) => ({ accountId, memberId, since, place: "removed" as const, organiserSince: null, offered: false }));
  }

  private people(me: FakeMember, { clubId, list, memberId, after }: PeopleQuery): ClubsRead<"people"> {
    const club = this.clubs.get(clubId);
    if (!club || !this.sees(me.accountId, clubId)) return refuse("CLUBS_NOT_FOUND");
    const { place } = this.standing(club, me.accountId), runs = place === "organiser";
    if (!isIn(place)) return refuse("CLUBS_NOT_MEMBER");
    if (list !== "members" && !runs) return refuse("CLUBS_NOT_ORGANISER");
    return pageOf(this.listed(club, me, list).filter((one) => memberId === undefined || one.memberId === memberId).map((one) => ({
      at: one.since, id: one.memberId,
      row: {
        person: list === "members" || list === "asked" || this.opens(me, this.members.get(one.memberId)!) ? this.personOf(one.memberId) : { state: "hidden" as const, memberId: one.memberId },
        place: shownPlace(one.place), since: one.since, offered: runs && one.offered, can: this.actionsOn(club, me, one),
      },
    })), after, "oldest");
  }
}
